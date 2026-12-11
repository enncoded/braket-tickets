import type {Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {ErrorMessages, throwInvalidState} from '../errors';
import {batchGetDocuments} from '../batch_utils';
import {loadOrderFinancial} from '../orders/financial_reporting';
import {isTicketHeldByOrderOwner} from '../orders/access';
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
 * Commit a refund to the requested tickets before Stripe is called.
 *
 * The refund actions read their amount and owner-held ticket set in action
 * queries, then call Stripe, then `applyExternalRefund` re-reads the order. A
 * transfer activating in that gap would move the ticket out of the order while
 * the buyer's refund is already in flight. This mutation closes the gap: it
 * re-reads every requested ticket under a single transaction and stamps
 * `refundInProgressAt`, which `activateTransfer` treats as "do not move this
 * ticket".
 *
 * Every reason a refund can no longer proceed fails here, before any money
 * moves. A concurrent activation that commits first makes the ticket no longer
 * owner-held, so the claim throws and Stripe is never called.
 *
 * Idempotent: a ticket that already carries the marker keeps it, so retrying an
 * action whose `applyExternalRefund` failed does not start a second refund.
 *
 * @param expectedRefundedAmountCents The order's refunded amount read during
 *   preflight. A change means another refund landed in between, so the amount
 *   computed earlier is stale and the claim fails closed.
 */
export async function claimTicketsForRefund(
  ctx: RefundClaimCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    ticketIds: Id<'tickets'>[];
    expectedRefundedAmountCents: number;
    eligibility: RefundTicketEligibility;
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
    if (ticket.refundInProgressAt === undefined) {
      await ctx.db.patch('tickets', ticketId, {refundInProgressAt: markedAt});
    }
  }

  return null;
}

/**
 * Clear the pre-Stripe marker after Stripe rejected the refund, so a later
 * transfer activation can proceed normally. Best effort: the caller is already
 * handling a failure, and a marker without money behind it is a stuck ticket,
 * not a lost refund.
 */
export async function releaseRefundClaim(
  ctx: RefundClaimCtx,
  args: {ticketIds: Id<'tickets'>[]},
): Promise<null> {
  const requestedTicketIds = [...new Set(args.ticketIds)];
  const tickets = await batchGetDocuments(ctx, 'tickets', requestedTicketIds);
  for (const ticketId of requestedTicketIds) {
    const ticket = tickets.get(ticketId);
    if (ticket?.refundInProgressAt !== undefined) {
      await ctx.db.patch('tickets', ticketId, {
        refundInProgressAt: undefined,
      });
    }
  }
  return null;
}
