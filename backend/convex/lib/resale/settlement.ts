import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {isTestEnvironment, isUnitTestRuntime} from '../../lib/environment';
import {
  ErrorMessages,
  throwInvalidState,
  throwNotFound,
} from '../../lib/errors';
import {logger} from '../../lib/logger';
import {scheduleBroadcastCatchup} from '../../lib/broadcast_catchup';
import {enqueueTicketEmailDelivery} from '../../lib/email_delivery_wrapper';
import {buildTicketRosterProjection} from '../../lib/ticket_roster_projection';
import {generateTicketScanCode} from '../../lib/ticket_scan_codes';
import {loadOrderFinancial} from '../orders/financial_reporting';
import {calculateResaleSellerSettlement} from './helpers';
import {removeBuyerResaleNotificationSubscription} from './notifications';
import {
  assertValidListingTransition,
  isPendingResaleListingStatus,
  buildCompletionPatch,
  buildSellerRefundResolvedPatch,
} from '../../lib/resale_listing_transitions';

type ResaleSettlementMutationCtx = Pick<
  MutationCtx,
  'db' | 'runMutation' | 'runQuery' | 'scheduler'
>;

type FinalizeResaleArgs = {
  orderId: Id<'ticket_orders'>;
  /** Injectable wall-clock for deterministic tests / aligned caller timestamps. */
  now?: number;
};

async function enqueueTicketDeliveryEmail(
  ctx: ResaleSettlementMutationCtx,
  order: Doc<'ticket_orders'>,
): Promise<void> {
  let recipientEmail = '';
  if (order.userId) {
    const owner = await ctx.db.get('users', order.userId);
    recipientEmail = owner?.email ?? '';
  } else if (order.guestSessionId) {
    const guest = await ctx.db.get('guest_sessions', order.guestSessionId);
    recipientEmail = guest?.email ?? '';
  }

  if (!recipientEmail) {
    // Enqueuing with an empty `recipient` hides the problem inside the
    // email action — the delivery later fails with a confusing error and no
    // audit trail. The preflight already guarantees `order.userId ||
    // order.guestSessionId`, so an empty email here means the user/guest
    // row exists without an address (legacy rows, race with account
    // deletion). Skip the enqueue and warn so ops can investigate.
    logger.warn(
      'resale',
      `resale ticket delivery: no recipient email for order ${order._id}`,
    );
    return;
  }

  await enqueueTicketEmailDelivery(ctx, {orderId: order._id});
}

export type PreflightedResale = {
  order: Doc<'ticket_orders'>;
  listing: Doc<'resale_listings'>;
  sellerTicket: Doc<'tickets'>;
  event: Doc<'events'>;
  sellerOrder: Doc<'ticket_orders'> | null;
  sellerFinancial: Awaited<ReturnType<typeof loadOrderFinancial>>;
};

/**
 * Narrowed view of `PreflightedResale` containing only the fields
 * `deriveResaleSettlement` actually reads. A full `PreflightedResale` is
 * structurally assignable to this, so production callers pass the entire
 * preflight bundle while tests build a minimal fixture.
 *
 * Spelling out the picked fields here (instead of reusing the wider
 * `PreflightedResale`) means a future derive reaching for a new field
 * fails to compile until this type and its test fixtures are updated —
 * which is the regression net this narrow buys.
 */
export type DeriveSettlementInput = {
  sellerTicket: Pick<Doc<'tickets'>, 'orderId'>;
  event: Pick<Doc<'events'>, 'resaleFeePct'>;
  sellerOrder: Pick<
    Doc<'ticket_orders'>,
    '_id' | 'amountCents' | 'quantity' | 'stripePaymentIntentId'
  > | null;
  sellerFinancial: Awaited<ReturnType<typeof loadOrderFinancial>>;
};

export type ResaleSettlement = {
  resaleFeeCents: number;
  sellerRefundAmount: number;
  lostProcessingFeeCents: number;
};

/**
 * Read-only validation phase.
 *
 * Loads every record finalization depends on and throws on any invariant
 * violation before the first write. Returning `null` sellerOrder /
 * sellerFinancial is legal (complimentary / imported tickets); the derive
 * step decides whether a refund is required.
 */
async function preflightResaleFinalization(
  ctx: ResaleSettlementMutationCtx,
  args: FinalizeResaleArgs,
): Promise<PreflightedResale> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order || order.kind !== 'resale' || !order.resaleListingId) {
    logger.error(
      'resale',
      `finalizeResale: order ${args.orderId} is not a resale order`,
    );
    throwInvalidState(ErrorMessages.INVALID_STATE('not a resale order'));
  }

  const listing = await ctx.db.get('resale_listings', order.resaleListingId);
  if (!listing || !isPendingResaleListingStatus(listing.status)) {
    logger.error(
      'resale',
      `finalizeResale: listing for order ${args.orderId} has unexpected status: ${listing?.status ?? 'not found'}`,
    );
    throwInvalidState(
      ErrorMessages.INVALID_STATE('listing is not in the expected state'),
    );
  }
  if (listing.pendingOrderId !== args.orderId) {
    logger.error(
      'resale',
      `finalizeResale: listing ${listing._id} is pending for order ${listing.pendingOrderId ?? 'none'}, not ${args.orderId}`,
    );
    throwInvalidState(
      ErrorMessages.INVALID_STATE('listing is not held by this order'),
    );
  }

  const sellerTicket = await ctx.db.get('tickets', listing.ticketId);
  if (!sellerTicket) throwNotFound('Ticket');
  if (sellerTicket.userId !== listing.sellerId) {
    throwInvalidState(
      ErrorMessages.INVALID_STATE(
        'listing seller does not own the listed ticket',
      ),
    );
  }
  if (sellerTicket.status !== 'valid') {
    throwInvalidState(
      ErrorMessages.INVALID_STATE('seller ticket is not transferable'),
    );
  }
  if (order.tier !== sellerTicket.tier) {
    logger.error(
      'resale',
      `finalizeResale: order ${order._id} tier ${order.tier} does not match seller ticket tier ${sellerTicket.tier}`,
    );
    throwInvalidState(ErrorMessages.INVALID_STATE('resale tier mismatch'));
  }

  const event = await ctx.db.get('events', order.eventId);
  if (!event) throwNotFound('Event');

  if (!order.userId && !order.guestSessionId) {
    logger.error(
      'resale',
      `finalizeResale: order ${order._id} has no owner (userId and guestSessionId both absent)`,
    );
    throwInvalidState(ErrorMessages.INVALID_STATE('order has no owner'));
  }
  if (order.userId && order.userId === listing.sellerId) {
    throwInvalidState(
      ErrorMessages.INVALID_STATE('seller cannot buy their own resale listing'),
    );
  }

  const sellerOrder = sellerTicket.orderId
    ? await ctx.db.get('ticket_orders', sellerTicket.orderId)
    : null;
  const sellerFinancial = sellerOrder
    ? await loadOrderFinancial(ctx.db, sellerOrder._id)
    : null;

  return {order, listing, sellerTicket, event, sellerOrder, sellerFinancial};
}

/**
 * Derives settlement fee math. The app no longer moves money for a resale
 * settlement: any amount owed to the seller is paid outside the platform by
 * the organizer, so this is bookkeeping for reporting only.
 *
 * @internal Exported for unit tests only. Production callers should go
 * through `finalizeResaleState`.
 */
export function deriveResaleSettlement(
  pre: DeriveSettlementInput,
): ResaleSettlement {
  const {sellerOrder, sellerFinancial, event} = pre;
  const {resaleFeeCents, sellerRefundAmount, lostProcessingFeeCents} =
    calculateResaleSellerSettlement(
      sellerOrder,
      sellerFinancial?.originalProcessorFeeCents,
      event.resaleFeePct,
    );

  return {resaleFeeCents, sellerRefundAmount, lostProcessingFeeCents};
}

/**
 * Moves the listed ticket from seller to buyer.
 *
 * Net sold count is unchanged — primary inventory already accounted for the
 * seat at the original sale. Two-write pattern on buyer ticket is required
 * by `buildTicketRosterProjection` (needs real ticket id).
 *
 * Refunding the seller ticket clears any legacy refund-claim marker in the
 * same write; no code writes those markers any more, but old rows may still
 * carry one.
 *
 * @internal Exported for unit tests only. Production callers go through
 * `finalizeResaleState`.
 */
export async function applyResaleTicketTransfer(
  ctx: ResaleSettlementMutationCtx,
  order: Doc<'ticket_orders'>,
  sellerTicket: Doc<'tickets'>,
): Promise<void> {
  const resaleOwnerFields = {
    ...(order.userId ? {userId: order.userId} : {}),
    ...(order.guestSessionId ? {guestSessionId: order.guestSessionId} : {}),
  };

  const [buyerUser, buyerGuestSession] = await Promise.all([
    order.userId ? ctx.db.get('users', order.userId) : Promise.resolve(null),
    order.guestSessionId
      ? ctx.db.get('guest_sessions', order.guestSessionId)
      : Promise.resolve(null),
  ]);

  const buyerTicketId = await ctx.db.insert('tickets', {
    ...resaleOwnerFields,
    eventId: order.eventId,
    orderId: order._id,
    status: 'valid',
    tier: sellerTicket.tier,
    qrCode: generateTicketScanCode(),
  });
  await ctx.db.patch(
    'tickets',
    buyerTicketId,
    buildTicketRosterProjection({
      ticketId: buyerTicketId,
      status: 'valid',
      attendeeName: buyerUser?.name ?? buyerGuestSession?.email ?? null,
      email: buyerUser?.email ?? buyerGuestSession?.email ?? null,
      checkedInByName: null,
    }),
  );

  await ctx.db.patch('tickets', sellerTicket._id, {
    status: 'refunded',
    refundInProgressAt: undefined,
    refundClaimKey: undefined,
    ...buildTicketRosterProjection({
      ticketId: sellerTicket._id,
      status: 'refunded',
      attendeeName: sellerTicket.rosterAttendeeName ?? null,
      email: sellerTicket.rosterEmail ?? null,
      checkedInByName: sellerTicket.rosterCheckedInByName ?? null,
    }),
  });

  // Catch the resale buyer up on broadcasts sent before they joined.
  await scheduleBroadcastCatchup(ctx, {
    eventId: order.eventId,
    email: buyerUser?.email ?? buyerGuestSession?.email,
    userId: order.userId,
  });
}

/**
 * Completes the listing FSM and records the seller-refund bookkeeping. No
 * Stripe refund is issued: the seller refund amount is recorded for reporting
 * and any money owed changes hands outside the app.
 */
async function applyResaleListingCompletion(
  ctx: ResaleSettlementMutationCtx,
  listing: Doc<'resale_listings'>,
  settlement: ResaleSettlement,
  completedAt: number,
): Promise<void> {
  assertValidListingTransition(listing.status, 'completed');
  await ctx.db.patch('resale_listings', listing._id, {
    ...buildCompletionPatch({
      sellerRefundAmountCents: settlement.sellerRefundAmount,
      resaleFeeCents: settlement.resaleFeeCents,
      lostProcessingFeeCents: settlement.lostProcessingFeeCents,
      now: completedAt,
    }),
    ...buildSellerRefundResolvedPatch({now: completedAt}),
  });
}

/**
 * Buyer-facing side effects that must happen AFTER the listing + ticket
 * state transitions: clear the buyer's resale notification subscription
 * for this event (they just got a ticket, they don't need a waitlist
 * anymore) and queue the ticket delivery email.
 *
 * Email enqueue is skipped in test/unit runtimes so delivery state stays
 * deterministic and provider mocks are not required.
 */
async function queueResaleSideEffects(
  ctx: ResaleSettlementMutationCtx,
  order: Doc<'ticket_orders'>,
): Promise<void> {
  await removeBuyerResaleNotificationSubscription(ctx.db, {
    eventId: order.eventId,
    userId: order.userId,
  });

  if (isTestEnvironment() || isUnitTestRuntime()) return;
  await enqueueTicketDeliveryEmail(ctx, order);
}

/**
 * Ordering contract (do not reorder):
 *  1. preflight — all reads + invariant checks. No writes yet.
 *  2. derive — compute settlement bookkeeping. Still no writes.
 *  3. snap completedAt — one wall-clock read reused by the listing
 *                        completion patch and the resolved-state
 *                        timestamp fields, so those timestamps agree
 *                        within this mutation.
 *  4. apply ticket transfer — seller ticket → buyer ticket.
 *  5. apply listing completion patch.
 *  6. queue side effects — email + notification subscription cleanup.
 *
 * Steps 1–3 leave the DB untouched; a throw from any of them is free.
 *
 * Steps 4–6 all run inside the same Convex mutation transaction. A throw
 * from any of them rolls back the entire mutation, including the
 * earlier-in-pipeline writes.
 */
export async function finalizeResaleState(
  ctx: ResaleSettlementMutationCtx,
  args: FinalizeResaleArgs,
): Promise<null> {
  const pre = await preflightResaleFinalization(ctx, args);
  const settlement = deriveResaleSettlement(pre);
  const completedAt = args.now ?? Date.now();

  await applyResaleTicketTransfer(ctx, pre.order, pre.sellerTicket);
  await applyResaleListingCompletion(ctx, pre.listing, settlement, completedAt);
  await queueResaleSideEffects(ctx, pre.order);

  return null;
}
