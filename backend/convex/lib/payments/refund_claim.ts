import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {ErrorMessages, throwInvalidState} from '../errors';
import {batchGetDocuments} from '../batch_utils';
import {logger} from '../logger';
import {loadOrderFinancial} from '../orders/financial_reporting';
import {isTicketHeldByOrderOwner} from '../orders/access';
import {findActiveListingForTicket} from '../resale/read_models';
import {
  isActiveTicketStatus,
  isValidTicketStatus,
} from '../validators/ticketing';

/**
 * Which ticket states a refund path may claim.
 *
 * - `valid`: `refund` and `refundTicket` only ever refund unused tickets.
 * - `active`: `forceRefundAll` also refunds checked-in tickets.
 */
export type RefundTicketEligibility = 'valid' | 'active';

type RefundClaimCtx = Pick<MutationCtx, 'db'>;

/**
 * True when a ticket carries either half of a refund claim.
 *
 * The claim is two fields: `refundInProgressAt` for "money may be in flight"
 * and `refundClaimKey` for "which attempt owns it". They are written together,
 * but a stale or partially cleared row can carry one without the other, so
 * every path that must not touch a ticket mid-refund tests both.
 */
export function hasRefundClaim(
  ticket: Pick<Doc<'tickets'>, 'refundInProgressAt' | 'refundClaimKey'>,
): boolean {
  return (
    ticket.refundInProgressAt !== undefined ||
    ticket.refundClaimKey !== undefined
  );
}

/**
 * Commit a refund to the requested tickets before Stripe is called.
 *
 * The refund actions read their amount and owner-held ticket set in action
 * queries, then call Stripe, then `applyExternalRefund` re-reads the order. A
 * transfer activating in that gap would move the ticket out of the order while
 * the buyer's refund is already in flight. This mutation closes the gap: it
 * re-reads every requested ticket under a single transaction and stamps
 * `refundInProgressAt` plus `refundClaimKey`, which `activateTransfer` treats
 * as "do not move this ticket".
 *
 * Every reason a refund can no longer proceed fails here, before any money
 * moves. A concurrent activation that commits first makes the ticket no longer
 * owner-held, so the claim throws and Stripe is never called.
 *
 * The claim key is the Stripe idempotency key of this attempt. A retry with the
 * same key is idempotent; a second attempt with a different key fails closed,
 * so two overlapping refunds cannot both hold the same ticket.
 *
 * @param expectedRefundedAmountCents The order's refunded amount read during
 *   preflight. A change means another refund landed in between, so the amount
 *   computed earlier is stale and the claim fails closed.
 * @param refundClaimKey The Stripe idempotency key owning this claim.
 */
export async function claimTicketsForRefund(
  ctx: RefundClaimCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    ticketIds: Id<'tickets'>[];
    expectedRefundedAmountCents: number;
    eligibility: RefundTicketEligibility;
    refundClaimKey: string;
  },
): Promise<null> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order || order.state !== 'completed') {
    throwInvalidState(ErrorMessages.INVALID_STATE('order cannot be refunded'));
  }

  const financial = await loadOrderFinancial(ctx.db, order._id);
  const currentRefundedAmount = financial?.refundedAmountCents ?? 0;
  if (currentRefundedAmount !== args.expectedRefundedAmountCents) {
    throwInvalidState(
      ErrorMessages.INVALID_STATE(
        'order refund state changed, retry the refund',
      ),
    );
  }

  const markedAt = Date.now();
  const requestedTicketIds = [...new Set(args.ticketIds)];
  const tickets = await batchGetDocuments(ctx, 'tickets', requestedTicketIds);
  for (const ticketId of requestedTicketIds) {
    const ticket = tickets.get(ticketId);
    if (!ticket || ticket.orderId !== order._id) {
      throwInvalidState(
        ErrorMessages.INVALID_STATE(
          'ticket is no longer part of this order and cannot be refunded',
        ),
      );
    }
    if (!isActiveTicketStatus(ticket.status)) {
      throwInvalidState(
        ErrorMessages.INVALID_STATE(
          `ticket is ${ticket.status} and cannot be refunded`,
        ),
      );
    }
    if (args.eligibility === 'valid' && !isValidTicketStatus(ticket.status)) {
      throwInvalidState(
        ErrorMessages.INVALID_STATE(
          'ticket is checked in and cannot be refunded here',
        ),
      );
    }
    if (!isTicketHeldByOrderOwner(ticket, order)) {
      throwInvalidState(
        ErrorMessages.INVALID_STATE('ticket was transferred to another user'),
      );
    }

    // A ticket with an active resale listing has already been promised to a
    // buyer, or is inside a buyer's checkout. Claiming it for an admin refund
    // would let Stripe pay the seller back for a seat resale is about to hand
    // to someone else, and finalization would then refund an already-refunded
    // ticket. Fail closed until the listing is cancelled or completes.
    const listing = await findActiveListingForTicket(ctx.db, ticketId);
    if (listing) {
      throwInvalidState(
        ErrorMessages.INVALID_STATE(
          'ticket is listed for resale and cannot be refunded',
        ),
      );
    }

    const existingKey = ticket.refundClaimKey;
    if (existingKey !== undefined && existingKey !== args.refundClaimKey) {
      // Stuck state: a different refund attempt holds this ticket. Fail closed
      // and log loudly; the operator has to resolve it by hand (see the refund
      // runbook) rather than let two refunds share a seat.
      logger.error(
        'payments',
        `claimTicketsForRefund: ticket ${ticketId} is claimed by a different refund attempt; refusing to claim it for ${args.refundClaimKey}`,
        {
          ticketId,
          orderId: order._id,
          existingKey,
          requestedKey: args.refundClaimKey,
        },
      );
      throwInvalidState(
        ErrorMessages.INVALID_STATE(
          'another refund is already in progress for this ticket',
        ),
      );
    }

    if (ticket.refundInProgressAt === undefined || existingKey === undefined) {
      await ctx.db.patch('tickets', ticketId, {
        refundInProgressAt: markedAt,
        refundClaimKey: args.refundClaimKey,
      });
    }
  }

  return null;
}

/**
 * Clear the pre-Stripe marker owned by `refundClaimKey`.
 *
 * Used to recover a ticket whose refund never committed to Stripe (a definite
 * rejection, or an operator clearing after checking Stripe by hand). It only
 * clears the claim when the key matches, so an overlapping refund cannot lift
 * another attempt's marker.
 */
export async function releaseRefundClaim(
  ctx: RefundClaimCtx,
  args: {ticketIds: Id<'tickets'>[]; refundClaimKey: string},
): Promise<null> {
  const requestedTicketIds = [...new Set(args.ticketIds)];
  const tickets = await batchGetDocuments(ctx, 'tickets', requestedTicketIds);
  for (const ticketId of requestedTicketIds) {
    const ticket = tickets.get(ticketId);
    if (ticket?.refundInProgressAt === undefined) continue;

    if (ticket.refundClaimKey !== args.refundClaimKey) {
      // Stuck state: this attempt cannot clear another attempt's claim.
      logger.error(
        'payments',
        `releaseRefundClaim: ticket ${ticketId} is claimed by a different refund attempt; leaving the marker in place`,
        {
          ticketId,
          existingKey: ticket.refundClaimKey,
          requestedKey: args.refundClaimKey,
        },
      );
      continue;
    }

    await ctx.db.patch('tickets', ticketId, {
      refundInProgressAt: undefined,
      refundClaimKey: undefined,
    });
  }
  return null;
}
