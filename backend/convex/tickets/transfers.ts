import {v} from 'convex/values';
import {internal} from '../_generated/api';
import type {Doc, Id} from '../_generated/dataModel';
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from '../_generated/server';
import {lookupUserByNormalizedEmail, requireUser} from '../lib/auth_identity';
import {canPurchaseEventForUser, loadEventOrThrow} from '../lib/access';
import {hasEventEnded} from '../lib/timezone';
import {rateLimiter} from '../lib/rate_limits';
import {normalizeEmail, validateEmail} from '../lib/validation';
import {logger} from '../lib/logger';
import {throwConflict, throwForbidden, throwNotFound} from '../lib/errors';
import {buildTicketRosterProjection} from '../lib/ticket_roster_projection';
import {generateTicketScanCode} from '../lib/ticket_scan_codes';
import {findActiveListingForTicket} from '../lib/resale/read_models';
import {batchGetDocuments, batchGetUsers} from '../lib/batch_utils';
import {scheduleBroadcastCatchup} from '../lib/broadcast_catchup';
import {enqueueEmailDelivery} from '../lib/email_delivery_wrapper';
import {isUnitTestRuntime} from '../lib/environment';
import {ticketTransferReceiptTemplate} from '../email/templates';
import {
  assertValidTransferTransition,
  buildNewTransferStatusFields,
  buildTransferCompletionPatch,
  buildTransferReversalPatch,
  isPendingTicketTransferStatus,
  TICKET_TRANSFER_UNDO_WINDOW_MS,
} from '../lib/ticket_transfer_transitions';
import {isValidTicketStatus} from '../lib/validators/ticketing';

const DUE_TRANSFERS_BATCH_SIZE = 50;

const PENDING_TRANSFERS_READ_LIMIT = 100;

/**
 * One message for every reason a recipient can be rejected. Separate answers
 * would let the transfer form probe which addresses have accounts.
 */
const RECIPIENT_REJECTED =
  'Transfer failed. The recipient needs a Braket account that can access this event.';

const pendingTransferListValidator = v.array(
  v.object({
    transferId: v.id('ticket_transfers'),
    ticketId: v.id('tickets'),
    eventId: v.id('events'),
    eventTitle: v.string(),
    recipientEmail: v.string(),
    activateAt: v.number(),
  }),
);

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
  senderName: v.string(),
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
  if (ticket.pendingTransferId) {
    throwConflict('This ticket is already being transferred');
  }
  return ticket;
}

/**
 * Start a transfer of one of the caller's tickets to another registered user.
 *
 * Eligibility mirrors purchase access through `canPurchaseEventForUser`, so a
 * vetted event stays vetted and an open-access event does not dead-end the
 * recipient. One consequence of reusing that function: it grants the platform
 * admin's global `event:purchase` right, so a root admin can receive a transfer
 * on a gated event without membership, and the row records that as
 * `trustSource: 'direct'`.
 *
 * The ticket does not move here. It stays with the sender until `activateAt`, so
 * undo is one field clear and a typo'd address costs ten minutes instead of a
 * ticket.
 *
 * @param ticketId - The sender's ticket.
 * @param recipientEmail - The recipient's account email.
 */
export const initiateTransfer = mutation({
  args: {
    ticketId: v.id('tickets'),
    recipientEmail: v.string(),
  },
  returns: v.id('ticket_transfers'),
  handler: async (ctx, args) => {
    const sender = await requireUser(ctx);
    const senderId = sender._id;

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
    const transferId = await ctx.db.insert('ticket_transfers', {
      ticketId: ticket._id,
      eventId: event._id,
      senderId,
      recipientId: recipient._id,
      createdAt: now,
      activateAt: now + TICKET_TRANSFER_UNDO_WINDOW_MS,
      trustSource: access.source,
      ...(access.source === 'shared'
        ? {trustViaOrganizerId: access.viaOrganizerId}
        : {}),
      ...buildNewTransferStatusFields(),
    });

    await ctx.db.patch('tickets', ticket._id, {pendingTransferId: transferId});

    // The primary activation path. `processDueTransfers` is the safety net.
    await ctx.scheduler.runAfter(
      TICKET_TRANSFER_UNDO_WINDOW_MS,
      internal.tickets.transfers.activateTransfer,
      {transferId},
    );

    // Enqueued in the same transaction as the insert, so a compromised account
    // cannot start moving tickets without the holder getting a notice.
    if (sender.email) {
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
          activateAt: now + TICKET_TRANSFER_UNDO_WINDOW_MS,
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

    return transferId;
  },
});

/**
 * Undo a transfer inside its window.
 *
 * The ticket never left the sender, so this clears the marker and reverses the
 * transfer row. Nothing else needs restoring: no second roster patch and no
 * order re-attachment. The scheduled activation still fires; it sees a terminal
 * status and does nothing.
 */
export const undoTransfer = mutation({
  args: {transferId: v.id('ticket_transfers')},
  returns: v.null(),
  handler: async (ctx, args) => {
    const {_id: senderId} = await requireUser(ctx);

    const transfer = await ctx.db.get('ticket_transfers', args.transferId);
    if (!transfer) throwNotFound('Transfer');
    if (transfer.senderId !== senderId) {
      throwForbidden('You can only undo your own transfers');
    }
    if (!isPendingTicketTransferStatus(transfer.status)) {
      throwConflict('This transfer is no longer pending');
    }

    const now = Date.now();
    if (now >= transfer.activateAt) {
      throwConflict('The undo window for this transfer has closed');
    }

    assertValidTransferTransition(transfer.status, 'reversed');
    await ctx.db.patch(
      'ticket_transfers',
      transfer._id,
      buildTransferReversalPatch({now}),
    );

    const ticket = await ctx.db.get('tickets', transfer.ticketId);
    if (ticket?.pendingTransferId === transfer._id) {
      await ctx.db.patch('tickets', ticket._id, {pendingTransferId: undefined});
    }
    return null;
  },
});

/**
 * The caller's transfers that are still inside their undo window.
 *
 * Drives the "undo available until <time>" banner on the sender's ticket card.
 * Note that a transfer stays readable until it activates, which the scheduled job
 * can do a moment after `activateAt`, so a client that shows a countdown should
 * stop offering undo at the deadline itself rather than at the row's removal.
 */
export const getMyPendingTransfers = query({
  args: {},
  returns: pendingTransferListValidator,
  handler: async (ctx) => {
    const {_id: senderId} = await requireUser(ctx);

    const transfers = await ctx.db
      .query('ticket_transfers')
      .withIndex('by_sender_and_status', (q) =>
        q.eq('senderId', senderId).eq('status', 'pending'),
      )
      .take(PENDING_TRANSFERS_READ_LIMIT);
    if (transfers.length === 0) return [];

    const tickets = await batchGetDocuments(
      ctx,
      'tickets',
      transfers.map((transfer) => transfer.ticketId),
    );
    const [recipients, events] = await Promise.all([
      batchGetUsers(
        ctx,
        transfers.map((transfer) => transfer.recipientId),
      ),
      batchGetDocuments(
        ctx,
        'events',
        [...tickets.values()].map((ticket) => ticket.eventId),
      ),
    ]);

    return transfers.flatMap((transfer) => {
      const ticket = tickets.get(transfer.ticketId);
      const event = ticket ? events.get(ticket.eventId) : undefined;
      const recipientEmail = recipients.get(transfer.recipientId)?.email;
      if (!ticket || !event || !recipientEmail) return [];
      return [
        {
          transferId: transfer._id,
          ticketId: transfer.ticketId,
          eventId: event._id,
          eventTitle: event.title,
          recipientEmail,
          activateAt: transfer.activateAt,
        },
      ];
    });
  },
});

/**
 * Move a transferred ticket to its recipient.
 *
 * Idempotent, because two things call it: the timer set by `initiateTransfer` and
 * the safety-net cron. Whichever arrives second sees a terminal status and stops.
 *
 * A ticket that is no longer `valid` means the refund path took it during the
 * window. The transfer reverses and the ticket keeps its refunded state, which is
 * why a refund during the window needs no transfer-specific handling.
 *
 * A ticket that carries `refundInProgressAt` has a refund committed to Stripe
 * but not yet applied. Activation skips it (returns `skipped`), so the money
 * cannot go out while the ticket moves; the refund applies, the ticket turns
 * `refunded`, and a later activation reverses the transfer through the branch
 * above.
 *
 * The QR token is rotated on the way in, so the sender's downloaded PDF stops
 * resolving at the door. `orderId` is cleared, so the recipient's ticket has no
 * purchase behind it and cannot be listed for resale on the platform; the
 * platform does not handle money between users. `guestSessionId` is cleared
 * because the recipient is a registered user, not the sender's guest session.
 *
 * @internal
 */
export const activateTransfer = internalMutation({
  args: {transferId: v.id('ticket_transfers')},
  returns: v.object({
    outcome: v.union(
      v.literal('completed'),
      v.literal('reversed'),
      v.literal('skipped'),
    ),
  }),
  handler: async (ctx, args) => {
    const transfer = await ctx.db.get('ticket_transfers', args.transferId);
    if (!transfer || !isPendingTicketTransferStatus(transfer.status)) {
      return {outcome: 'skipped' as const};
    }

    const now = Date.now();
    if (now < transfer.activateAt) return {outcome: 'skipped' as const};

    const ticket = await ctx.db.get('tickets', transfer.ticketId);
    if (!ticket || ticket.pendingTransferId !== transfer._id) {
      return {outcome: 'skipped' as const};
    }

    // A ticket the refund path already took (refunded/used/expired) reverses
    // the transfer before the claim marker is consulted, so no stale marker can
    // keep it pending forever.
    if (!isValidTicketStatus(ticket.status)) {
      assertValidTransferTransition(transfer.status, 'reversed');
      await ctx.db.patch(
        'ticket_transfers',
        transfer._id,
        buildTransferReversalPatch({now}),
      );
      await ctx.db.patch('tickets', ticket._id, {pendingTransferId: undefined});
      return {outcome: 'reversed' as const};
    }

    // Checked after the status: a refunded/used/expired ticket reverses even
    // while its claim marker is still set (e.g. a webhook refund the claim did
    // not clear), so a stale marker cannot keep the transfer pending forever.
    if (ticket.refundInProgressAt !== undefined) {
      return {outcome: 'skipped' as const};
    }

    const [recipient, event] = await Promise.all([
      ctx.db.get('users', transfer.recipientId),
      ctx.db.get('events', transfer.eventId),
    ]);

    const rotatedQrCode = generateTicketScanCode();
    await ctx.db.patch('tickets', ticket._id, {
      userId: transfer.recipientId,
      orderId: undefined,
      qrCode: rotatedQrCode,
      guestSessionId: undefined,
      pendingTransferId: undefined,
      ...buildTicketRosterProjection({
        ticketId: ticket._id,
        status: 'valid',
        attendeeName: recipient?.name ?? null,
        email: recipient?.email ?? null,
        checkedInByName: null,
      }),
    });

    assertValidTransferTransition(transfer.status, 'completed');
    await ctx.db.patch(
      'ticket_transfers',
      transfer._id,
      buildTransferCompletionPatch({now}),
    );

    if (event) {
      await scheduleBroadcastCatchup(ctx, {
        eventId: event._id,
        email: recipient?.email,
        userId: transfer.recipientId,
      });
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
        {transferId: transfer._id, ticketQrCode: rotatedQrCode},
      );
    }

    return {outcome: 'completed' as const};
  },
});

/**
 * Everything the recipient's ticket email needs, read after activation so the PDF
 * carries the rotated QR token.
 *
 * @internal
 */
export const getTransferEmailContext = internalQuery({
  args: {transferId: v.id('ticket_transfers')},
  returns: v.union(transferEmailContextValidator, v.null()),
  handler: async (ctx, args) => {
    const transfer = await ctx.db.get('ticket_transfers', args.transferId);
    if (!transfer) return null;

    const [ticket, event, sender, recipient] = await Promise.all([
      ctx.db.get('tickets', transfer.ticketId),
      ctx.db.get('events', transfer.eventId),
      ctx.db.get('users', transfer.senderId),
      ctx.db.get('users', transfer.recipientId),
    ]);
    if (!ticket || !event || !sender || !recipient?.email) return null;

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
      senderName: sender.name ?? 'A Braket member',
      ...(ticket.qrCode !== undefined ? {ticketQrCode: ticket.qrCode} : {}),
    };
  },
});

export const listDueTransfersInternal = internalQuery({
  args: {now: v.number(), limit: v.number()},
  returns: v.array(v.id('ticket_transfers')),
  handler: async (ctx, args) => {
    const transfers = await ctx.db
      .query('ticket_transfers')
      .withIndex('by_status_and_activateAt', (q) =>
        q.eq('status', 'pending').lte('activateAt', args.now),
      )
      .take(args.limit);
    return transfers.map((transfer) => transfer._id);
  },
});

/**
 * Safety net for the scheduled activation.
 *
 * A scheduler job that dies leaves a `pending` transfer with the ticket still on
 * the sender, which is the failure finding #5 asked for an escape hatch on. This
 * runs every five minutes and finishes any row past `activateAt`. Each activation
 * is its own transaction, so one bad row cannot block the batch.
 *
 * @internal - Called by the ticket transfer cron
 */
export const processDueTransfers = internalAction({
  args: {},
  returns: v.object({
    completed: v.number(),
    reversed: v.number(),
    skipped: v.number(),
    failed: v.number(),
  }),
  handler: async (ctx) => {
    const due = await ctx.runQuery(
      internal.tickets.transfers.listDueTransfersInternal,
      {now: Date.now(), limit: DUE_TRANSFERS_BATCH_SIZE},
    );

    const tally = {completed: 0, reversed: 0, skipped: 0, failed: 0};
    for (const transferId of due) {
      try {
        const {outcome} = await ctx.runMutation(
          internal.tickets.transfers.activateTransfer,
          {transferId},
        );
        tally[outcome] += 1;
      } catch (error) {
        tally.failed += 1;
        logger.error(
          'ticket_transfer',
          `Safety-net activation failed for transfer ${transferId}`,
          error,
        );
      }
    }

    return tally;
  },
});
