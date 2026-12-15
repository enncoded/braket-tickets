import {internal} from '../../_generated/api';
import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {canPurchaseEvent} from '../../lib/access/purchase';
import type {CallerIdentity} from '../../lib/caller_identity';
import {
  DEFAULT_CURRENCY,
  ORDER_HOLD_EXPIRATION_MS,
  ORDER_RELEASE_GRACE_MS,
} from '../../lib/constants';
import {
  isActiveTicketStatus,
  type TicketTier,
} from '../../lib/validators/ticketing';
import {validateTierPricing} from '../payments/pricing';
import {getOrganizerChargeReadiness} from '../stripe_connect_state';
import {
  assertPositiveInteger,
  assertPurchasableEvent,
  getOwnerFieldsForInsert,
  throwOrderError,
} from './access';
import {
  reservePrimaryInventoryHold,
  requireEventWithInventory,
} from './inventory';
import {
  type OrderOwnerKey,
  cleanupExpiredOpenOrdersForOwnerAndEvent,
  releaseOpenOrder,
} from './release';
import {assertOrderTrustMetadata} from './trust';

/**
 * Snapshot the connected account id for a direct-charge order, or
 * `undefined` when the event is platform-owned or the organizer has not
 * connected Stripe yet. Stored on `ticket_orders.connectedAccountId` so
 * downstream refund / sync / ledger paths can route through the correct
 * account without re-querying the organizer.
 *
 * Platform-owned events resolve to `undefined` even if the organizer row
 * carries a `stripeConnectedAccountId`: the charge path for platform
 * events intentionally uses the platform account.
 */
async function resolveOrderConnectedAccountId(
  db: MutationCtx['db'],
  event: Doc<'events'>,
): Promise<string | undefined> {
  const organizer = await db.get('organizers', event.organizerId);
  if (!organizer || organizer.isPlatformOrganizer) {
    return undefined;
  }
  return organizer.stripeConnectedAccountId;
}

async function assertPaidEventPaymentReady(
  db: MutationCtx['db'],
  event: Doc<'events'>,
  amountCents: number,
): Promise<void> {
  if (amountCents <= 0) {
    return;
  }

  const organizer = await db.get('organizers', event.organizerId);
  const readiness = getOrganizerChargeReadiness(organizer);
  if (!readiness.ok) {
    const message =
      readiness.code === 'ORGANIZER_STRIPE_NOT_CONNECTED'
        ? 'Organizer has not connected a Stripe account.'
        : readiness.code === 'ORGANIZER_STRIPE_CHARGES_DISABLED'
          ? 'Organizer Stripe account is not enabled for charges yet.'
          : 'Organizer Stripe account onboarding is incomplete.';
    throwOrderError(readiness.code, message);
  }
}

function getOwnerKey(identity: CallerIdentity): OrderOwnerKey {
  return identity.type === 'user'
    ? {type: 'user', userId: identity.userId}
    : {type: 'guest', guestSessionId: identity.guestSessionId};
}

function isEquivalentOpenOrder(
  order: Pick<
    Doc<'ticket_orders'>,
    'kind' | 'quantity' | 'tier' | 'amountCents'
  >,
  args: {
    kind: Doc<'ticket_orders'>['kind'];
    quantity: number;
    tier: TicketTier;
    amountCents: number;
  },
): boolean {
  return (
    order.kind === args.kind &&
    order.quantity === args.quantity &&
    order.tier === args.tier &&
    order.amountCents === args.amountCents
  );
}

async function countActiveOwnedTicketsForEvent(
  db: MutationCtx['db'],
  owner: OrderOwnerKey,
  eventId: Id<'events'>,
): Promise<number> {
  const query =
    owner.type === 'user'
      ? db
          .query('tickets')
          .withIndex('by_user_event', (q) =>
            q.eq('userId', owner.userId).eq('eventId', eventId),
          )
      : db
          .query('tickets')
          .withIndex('by_guestSession_event', (q) =>
            q.eq('guestSessionId', owner.guestSessionId).eq('eventId', eventId),
          );

  const tickets = await query.take(200);
  return tickets.filter((ticket) => isActiveTicketStatus(ticket.status)).length;
}

function assertTicketLimit(
  alreadyOwned: number,
  requestedQuantity: number,
  maxPerUser: number,
): void {
  if (alreadyOwned + requestedQuantity > maxPerUser) {
    throwOrderError(
      'INVALID_STATE',
      `Maximum ${maxPerUser} tickets per user. You already have ${alreadyOwned}.`,
    );
  }
}

async function requirePrimaryPurchaseAccessForOrder(
  ctx: MutationCtx,
  identity: CallerIdentity,
  event: Doc<'events'>,
): Promise<{
  trustSource: Doc<'ticket_orders'>['trustSource'];
  trustViaOrganizerId?: Id<'organizers'>;
}> {
  const access = await canPurchaseEvent(ctx, identity, event);
  if (!access.allowed) {
    if (identity.type === 'guest') {
      throwOrderError(
        'FORBIDDEN',
        'Guest checkout is only available for fully public events',
      );
    }
    throwOrderError(
      'FORBIDDEN',
      'You must be approved through the community vetting process to purchase tickets for this event',
    );
  }

  return {
    trustSource: access.source,
    trustViaOrganizerId:
      access.source === 'shared' ? access.viaOrganizerId : undefined,
  };
}
export async function openPrimaryOrderState(
  ctx: MutationCtx,
  args: {
    identity: CallerIdentity;
    eventId: Id<'events'>;
    quantity: number;
    tier: TicketTier;
    amountCents: number;
    now?: number;
    /**
     * ToS assent evidence for guest purchases (BRA-455). Server-derived only
     * — callers must never pass a client-supplied timestamp or version.
     * Signed-in callers omit these; evidence is account-level for them.
     */
    tosAcceptedAt?: number;
    tosVersion?: string;
    /**
     * Client idempotency key for free-ticket claims. Stored on the order so a
     * retry of the same claim attempt can replay it instead of issuing a new
     * ticket. Omitted for paid checkout opens.
     */
    idempotencyKey?: string;
  },
): Promise<Doc<'ticket_orders'>> {
  assertPositiveInteger(args.quantity, 'Quantity');

  const now = args.now ?? Date.now();
  const owner = getOwnerKey(args.identity);
  const existingOrders = await cleanupExpiredOpenOrdersForOwnerAndEvent(
    ctx,
    owner,
    args.eventId,
    now,
  );

  const {event} = await requireEventWithInventory({db: ctx.db}, args.eventId);
  assertPurchasableEvent(event);

  const trust = await requirePrimaryPurchaseAccessForOrder(
    ctx,
    args.identity,
    event,
  );
  assertOrderTrustMetadata(trust);

  for (const order of existingOrders) {
    if (
      isEquivalentOpenOrder(order, {
        kind: 'primary',
        quantity: args.quantity,
        tier: args.tier,
        amountCents: args.amountCents,
      })
    ) {
      // If a free claim dedups onto a pre-existing open hold, persist the
      // claim's idempotency key so the completed order remains discoverable on
      // retry. Without this, a retry would miss the key and double-issue.
      if (
        args.idempotencyKey !== undefined &&
        order.idempotencyKey !== args.idempotencyKey
      ) {
        await ctx.db.patch('ticket_orders', order._id, {
          idempotencyKey: args.idempotencyKey,
        });
        return {...order, idempotencyKey: args.idempotencyKey};
      }
      return order;
    }
  }

  validateTierPricing(event, {
    tier: args.tier,
    totalAmount: args.amountCents,
    quantity: args.quantity,
    errorCode: 'PRICE_MISMATCH',
  });
  await assertPaidEventPaymentReady(ctx.db, event, args.amountCents);

  const maxPerUser = event.maxTicketsPerUser ?? 4;
  const activeTicketCount = await countActiveOwnedTicketsForEvent(
    ctx.db,
    owner,
    args.eventId,
  );
  assertTicketLimit(activeTicketCount, args.quantity, maxPerUser);

  const expiresAt = now + ORDER_HOLD_EXPIRATION_MS;
  const connectedAccountId = await resolveOrderConnectedAccountId(
    ctx.db,
    event,
  );

  for (const order of existingOrders) {
    await releaseOpenOrder(ctx.db, order, 'superseded', now);
  }

  await reservePrimaryInventoryHold(
    {db: ctx.db},
    {event, quantity: args.quantity},
  );

  const orderId = await ctx.db.insert('ticket_orders', {
    ...getOwnerFieldsForInsert(args.identity),
    eventId: args.eventId,
    kind: 'primary',
    quantity: args.quantity,
    tier: args.tier,
    amountCents: args.amountCents,
    currency: DEFAULT_CURRENCY,
    state: 'open',
    expiresAt,
    trustSource: trust.trustSource,
    trustViaOrganizerId: trust.trustViaOrganizerId,
    ...(connectedAccountId !== undefined ? {connectedAccountId} : {}),
    ...(args.tosAcceptedAt !== undefined
      ? {tosAcceptedAt: args.tosAcceptedAt}
      : {}),
    ...(args.tosVersion !== undefined ? {tosVersion: args.tosVersion} : {}),
    ...(args.idempotencyKey !== undefined
      ? {idempotencyKey: args.idempotencyKey}
      : {}),
  });

  await ctx.scheduler.runAfter(
    Math.max(0, expiresAt - now + ORDER_RELEASE_GRACE_MS),
    internal.orders.core.expire,
    {orderId},
  );

  const order = await ctx.db.get('ticket_orders', orderId);
  if (!order) {
    throwOrderError(
      'INVALID_STATE',
      'Order could not be loaded after creation',
    );
  }
  return order;
}
