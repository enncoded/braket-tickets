import {v} from 'convex/values';
import {internal} from '../_generated/api';
import type {Doc, Id} from '../_generated/dataModel';
import {
  internalQuery,
  mutation,
  type MutationCtx,
} from '../_generated/server';
import {lookupUserByNormalizedEmail, requireUser} from '../lib/auth_identity';
import {canPurchaseEventForUser, loadEventOrThrow} from '../lib/access';
import {hasEventEnded} from '../lib/timezone';
import {rateLimiter} from '../lib/rate_limits';
import {normalizeEmail, validateEmail} from '../lib/validation';
import {throwConflict, throwForbidden, throwNotFound} from '../lib/errors';
import {buildTicketRosterProjection} from '../lib/ticket_roster_projection';
import {generateTicketScanCode} from '../lib/ticket_scan_codes';
import {findActiveListingForTicket} from '../lib/resale/read_models';
import {scheduleBroadcastCatchup} from '../lib/broadcast_catchup';
import {enqueueEmailDelivery} from '../lib/email_delivery_wrapper';
import {isUnitTestRuntime} from '../lib/environment';
import {ticketTransferReceiptTemplate} from '../email/templates';
import {buildCompletedTransferFields} from '../lib/ticket_transfer_transitions';
import {isValidTicketStatus} from '../lib/validators/ticketing';

/**
 * One message for every reason a recipient can be rejected. Separate answers
 * would let the transfer form probe which addresses have accounts.
 */
const RECIPIENT_REJECTED =
  'Transfer failed. The recipient needs a Braket account that can access this event.';

/**
 * The ticket, event and both parties a transfer email needs, resolved in one
 * read so the action does not re-derive ownership.
 */
const transferEmailContextValidator = v.object({
  ticketId: v.id('tickets'),
  eventTitle: v.string(),
  eventDate: v.string(),
  eventEndDate: v.optional(v.string()),
  eventLocation: v.optional(v.string()),
  organizerName: v.string(),
  organizerSlug: v.optional(v.string()),
  organizerHasCodeOfConduct: v.boolean(),
  recipientEmail: v.string(),
  recipientName: v.string(),
  ticketQrCode: v.optional(v.string()),
});

async function loadTransferableTicketOrThrow(
  ctx: MutationCtx,
  ticketId: Id<'tickets'>,
  senderId: Id<'users'>,
): Promise<Doc<'tickets'>> {
  const ticket = await ctx.db.get('tickets', ticketId);
  if (!ticket) throwNotFound('Ticket');
  if (ticket.userId !== senderId) {
    throwForbidden('You can only transfer your own tickets');
  }
  if (!isValidTicketStatus(ticket.status)) {
    throwConflict('Only a valid ticket can be transferred');
  }
  return ticket;
}

/**
 * Transfer one of the caller's tickets to another registered user, immediately
 * and irreversibly.
 *
 * Everything happens in this one transaction: validation, the ownership patch,
 * QR token rotation, order detachment, the completed history row and the
 * recipient email scheduling. There is no pending state, no scheduled
 * activation and no undo, so two callers cannot interleave a transfer with a
 * check-in or a refund claim. A ticket whose refund is already claimed is
 * refused here; a transfer that commits first makes the refund claim fail
 * because the ticket leaves its order.
 *
 * Eligibility mirrors purchase access through `canPurchaseEventForUser`, so a
 * vetted event stays vetted and an open-access event does not dead-end the
 * recipient. One consequence of reusing that function: it grants the platform
 * admin's global `event:purchase` right, so a root admin can receive a transfer
 * on a gated event without membership, and the row records that as
 * `trustSource: 'direct'`.
 *
 * The QR token rotates on the way in, so the sender's downloaded PDF stops
 * resolving at the door. `orderId` is cleared, so the recipient's ticket has no
 * purchase behind it and cannot be listed for resale on the platform.
 * `guestSessionId` is cleared because the recipient is a registered user, not
 * the sender's guest session.
 *
 * @param ticketId - The sender's ticket.
 * @param recipientEmail - The recipient's account email.
 * @returns The completed transfer-history row.
 */
export const confirmTransfer = mutation({
  args: {
    ticketId: v.id('tickets'),
    recipientEmail: v.string(),
  },
  returns: v.id('ticket_transfers'),
  handler: async (ctx, args) => {
    const {_id: senderId} = await requireUser(ctx);

    await rateLimiter.limit(ctx, 'initiateTicketTransfer', {
      key: senderId,
      throws: true,
    });

    const recipientEmail = normalizeEmail(args.recipientEmail);
    validateEmail(recipientEmail, 'Recipient email');

    const ticket = await loadTransferableTicketOrThrow(
      ctx,
      args.ticketId,
      senderId,
    );
    const event = await loadEventOrThrow(ctx, ticket.eventId);
    if (hasEventEnded(event)) {
      throwConflict('This event has already ended');
    }

    // Resale and transfer are two ways to hand the same ticket over. Letting the
    // two settlement paths interleave is how two people end up holding the same
    // seat.
    const activeListing = await findActiveListingForTicket(ctx.db, ticket._id);
    if (activeListing) {
      throwConflict('This ticket is listed for resale');
    }

    // A refund committed to Stripe but not yet applied owns this ticket. The
    // transfer refuses rather than moving a seat whose money is in flight.
    if (ticket.refundInProgressAt !== undefined) {
      throwConflict('This ticket is being refunded');
    }

    const {user: recipient, collision} = await lookupUserByNormalizedEmail(
      ctx,
      recipientEmail,
    );
    if (!recipient || collision || recipient._id === senderId) {
      throwForbidden(RECIPIENT_REJECTED);
    }

    const access = await canPurchaseEventForUser(ctx, recipient._id, event);
    if (!access.allowed) {
      throwForbidden(RECIPIENT_REJECTED);
    }

    const now = Date.now();
    const rotatedQrCode = generateTicketScanCode();

    await ctx.db.patch('tickets', ticket._id, {
      userId: recipient._id,
      orderId: undefined,
      qrCode: rotatedQrCode,
      guestSessionId: undefined,
      pendingTransferId: undefined,
      ...buildTicketRosterProjection({
        ticketId: ticket._id,
        status: 'valid',
        attendeeName: recipient.name ?? null,
        email: recipient.email ?? null,
        checkedInByName: null,
      }),
    });

    const transferId = await ctx.db.insert('ticket_transfers', {
      ticketId: ticket._id,
      eventId: event._id,
      senderId,
      recipientId: recipient._id,
      createdAt: now,
      trustSource: access.source,
      ...(access.source === 'shared'
        ? {trustViaOrganizerId: access.viaOrganizerId}
        : {}),
      ...buildCompletedTransferFields(now),
    });

    await scheduleBroadcastCatchup(ctx, {
      eventId: event._id,
      email: recipient.email,
      userId: recipient._id,
    });

    // Enqueued in the same transaction as the ownership patch, so the holder
    // always hears that the ticket left their account.
    const sender = await ctx.db.get('users', senderId);
    if (sender?.email) {
      const receipt = ticketTransferReceiptTemplate(
        {
          title: event.title,
          date: event.date,
          endDate: event.endDate,
          location: event.location,
        },
        {
          senderName: sender.name ?? 'there',
          recipientEmail,
        },
      );
      await enqueueEmailDelivery(
        ctx,
        {to: sender.email, subject: receipt.subject, html: receipt.html},
        {
          source: 'ticket_transfer',
          sourceId: transferId as string,
          recipient: sender.email,
        },
      );
    }

    // Unit tests cannot run the Node action that renders the PDF. The E2E
    // deployment can, and captures the message to `testEmails`.
    if (!isUnitTestRuntime()) {
      await ctx.scheduler.runAfter(
        0,
        internal.tickets.actions.sendTransferredTicketAction,
        // The token is captured here, not re-read by the action: an onward
        // transfer in the same few seconds would otherwise email the previous
        // recipient the next holder's token.
        {transferId, ticketQrCode: rotatedQrCode},
      );
    }

    return transferId;
  },
});

/**
 * Everything the recipient's ticket email needs, read after the transfer so the
 * PDF carries the rotated QR token.
 *
 * @internal
 */
export const getTransferEmailContext = internalQuery({
  args: {transferId: v.id('ticket_transfers')},
  returns: v.union(transferEmailContextValidator, v.null()),
  handler: async (ctx, args) => {
    const transfer = await ctx.db.get('ticket_transfers', args.transferId);
    if (!transfer) return null;

    const [ticket, event, recipient] = await Promise.all([
      ctx.db.get('tickets', transfer.ticketId),
      ctx.db.get('events', transfer.eventId),
      ctx.db.get('users', transfer.recipientId),
    ]);
    if (!ticket || !event || !recipient?.email) return null;

    const organizer = await ctx.db.get('organizers', event.organizerId);

    return {
      ticketId: ticket._id,
      eventTitle: event.title,
      eventDate: event.date,
      ...(event.endDate !== undefined ? {eventEndDate: event.endDate} : {}),
      ...(event.location !== undefined ? {eventLocation: event.location} : {}),
      organizerName: organizer?.name ?? 'BRAKET',
      ...(organizer?.slug !== undefined ? {organizerSlug: organizer.slug} : {}),
      organizerHasCodeOfConduct: Boolean(organizer?.codeOfConduct),
      recipientEmail: recipient.email,
      recipientName: recipient.name ?? recipient.email,
      ...(ticket.qrCode !== undefined ? {ticketQrCode: ticket.qrCode} : {}),
    };
  },
});
