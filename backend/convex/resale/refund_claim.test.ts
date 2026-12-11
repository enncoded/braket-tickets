import {describe, expect, it} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {applyResaleTicketTransfer} from '../lib/resale/settlement';

type TestCtx = ReturnType<typeof convexTest>;

type SellerFixture = {
  t: TestCtx;
  sellerId: Id<'users'>;
  eventId: Id<'events'>;
  sellerOrderId: Id<'ticket_orders'>;
  sellerTicketId: Id<'tickets'>;
};

/**
 * A sold-out event holding one listed-eligible seller ticket from a completed
 * purchase. `soldCount` equals `totalTickets` so resale settlement passes the
 * "only available while sold out" inventory gate.
 */
async function seedSeller(): Promise<SellerFixture> {
  const t = convexTest();
  const suffix = Math.random().toString(36).slice(2, 8);

  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: `Resale Claim Org ${suffix}`,
    slug: `resale-claim-org-${suffix}`,
    isPlatformOrganizer: true,
  });
  const sellerId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Seller',
    email: `resale-claim-seller-${suffix}@example.com`,
  });
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Resale Claim Party',
    date: '2030-06-01T22:00:00.000Z',
    price: 2500,
    totalTickets: 1,
    soldCount: 1,
    status: 'published',
    visibility: 'public',
    resaleEnabled: true,
    organizerId,
  });
  const sellerOrderId = await t.mutation(api.testing.orders.seedPayment, {
    userId: sellerId,
    eventId,
    amount: 2500,
    quantity: 1,
    status: 'completed',
    tier: 'regular',
    stripePaymentIntentId: `pi_resale_claim_${suffix}`,
    trustSource: 'open_access',
  });
  const sellerTicketId = await t.mutation(api.testing.tickets.seedTicket, {
    userId: sellerId,
    eventId,
    orderId: sellerOrderId,
    status: 'valid',
    tier: 'regular',
  });

  return {t, sellerId, eventId, sellerOrderId, sellerTicketId};
}

async function claimTicket(
  f: SellerFixture,
  refundClaimKey: string,
): Promise<void> {
  await f.t.mutation(internal.payments.refunds.claimRefundTickets, {
    orderId: f.sellerOrderId,
    ticketIds: [f.sellerTicketId],
    expectedRefundedAmountCents: 0,
    eligibility: 'valid',
    refundClaimKey,
  });
}

async function createPendingResaleOrder(
  f: SellerFixture,
): Promise<{buyerId: Id<'users'>; buyerOrderId: Id<'ticket_orders'>}> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const buyerId = await f.t.mutation(api.testing.users.createUserDirectly, {
    name: 'Buyer',
    email: `resale-claim-buyer-${suffix}@example.com`,
  });
  const result = await f.t
    .withIdentity({subject: buyerId})
    .mutation(api.orders.core.openResale, {
      eventId: f.eventId,
      tier: 'regular',
      totalAmount: 2500,
    });
  return {buyerId, buyerOrderId: result.orderId};
}

function readTicket(f: SellerFixture, ticketId: Id<'tickets'>) {
  return f.t.run(async (ctx) => ctx.db.get('tickets', ticketId));
}

describe('resale vs refund-claim serialization', () => {
  it('refuses to list a ticket that is claimed for a refund', async () => {
    const f = await seedSeller();
    await claimTicket(f, 'refund-claim-key-list');

    const claimed = await readTicket(f, f.sellerTicketId);
    expect(claimed?.refundInProgressAt).toBeDefined();
    expect(claimed?.refundClaimKey).toBe('refund-claim-key-list');

    await expect(
      f.t
        .withIdentity({subject: f.sellerId})
        .mutation(api.resale.listings.listTicketForResale, {
          ticketId: f.sellerTicketId,
        }),
    ).rejects.toThrow(/being refunded and cannot be listed/i);

    const listings = await f.t.run(async (ctx) =>
      ctx.db
        .query('resale_listings')
        .withIndex('by_ticket', (q) => q.eq('ticketId', f.sellerTicketId))
        .take(1),
    );
    expect(listings).toEqual([]);
  });

  it('refuses to settle a resale order while the seller ticket is claimed for a refund', async () => {
    const f = await seedSeller();
    await claimTicket(f, 'refund-claim-key-settle');

    // The listing seed bypasses the production listing guard on purpose: it
    // models a listing that already existed when an admin claim landed (or a
    // stale listing from before the guard). Settlement must still fail closed.
    await f.t.mutation(api.testing.resale.seedResaleListing, {
      ticketId: f.sellerTicketId,
      eventId: f.eventId,
      sellerId: f.sellerId,
      status: 'listed',
    });
    const {buyerOrderId} = await createPendingResaleOrder(f);

    await expect(
      f.t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: buyerOrderId,
        stripePaymentIntentId: 'pi_resale_claim_settle',
        stripeChargeId: 'ch_resale_claim_settle',
        note: 'resale_claim_test',
      }),
    ).rejects.toThrow(/seller ticket is being refunded/i);

    const sellerTicket = await readTicket(f, f.sellerTicketId);
    expect(sellerTicket?.status).toBe('valid');
    expect(sellerTicket?.refundInProgressAt).toBeDefined();
    expect(sellerTicket?.refundClaimKey).toBe('refund-claim-key-settle');
  });

  it('clears a stale claim marker when resale settlement refunds the seller ticket', async () => {
    const f = await seedSeller();
    await claimTicket(f, 'refund-claim-key-clear');
    await f.t.mutation(api.testing.resale.seedResaleListing, {
      ticketId: f.sellerTicketId,
      eventId: f.eventId,
      sellerId: f.sellerId,
      status: 'listed',
    });
    const {buyerOrderId} = await createPendingResaleOrder(f);

    // The finalize preflight refuses a claimed ticket (covered above), so this
    // exercises the defensive write directly: if any path reaches the seller
    // refund with a marker set, the refunded ticket must not keep it.
    await f.t.run(async (ctx) => {
      const order = await ctx.db.get('ticket_orders', buyerOrderId);
      const sellerTicket = await ctx.db.get('tickets', f.sellerTicketId);
      if (!order || !sellerTicket) throw new Error('fixture missing');
      await applyResaleTicketTransfer(ctx, order, sellerTicket);
    });

    const refunded = await readTicket(f, f.sellerTicketId);
    expect(refunded?.status).toBe('refunded');
    expect(refunded?.refundInProgressAt).toBeUndefined();
    expect(refunded?.refundClaimKey).toBeUndefined();
  });

  it.each(['listed', 'pending'] as const)(
    'refuses an admin refund claim for a ticket with an active %s resale listing',
    async (status) => {
      const f = await seedSeller();
      await f.t.mutation(api.testing.resale.seedResaleListing, {
        ticketId: f.sellerTicketId,
        eventId: f.eventId,
        sellerId: f.sellerId,
        status,
      });

      await expect(
        f.t.mutation(internal.payments.refunds.claimRefundTickets, {
          orderId: f.sellerOrderId,
          ticketIds: [f.sellerTicketId],
          expectedRefundedAmountCents: 0,
          eligibility: 'valid',
          refundClaimKey: `refund-claim-key-${status}`,
        }),
      ).rejects.toThrow(/listed for resale and cannot be refunded/i);

      const ticket = await readTicket(f, f.sellerTicketId);
      expect(ticket?.refundInProgressAt).toBeUndefined();
      expect(ticket?.refundClaimKey).toBeUndefined();
    },
  );

  it('allows a claim once the resale listing is cancelled', async () => {
    const f = await seedSeller();
    const listingId = await f.t.mutation(api.testing.resale.seedResaleListing, {
      ticketId: f.sellerTicketId,
      eventId: f.eventId,
      sellerId: f.sellerId,
      status: 'listed',
    });
    await f.t.mutation(api.testing.resale.setResaleListingStatus, {
      listingId,
      status: 'cancelled',
    });

    await claimTicket(f, 'refund-claim-key-cancelled');
    const ticket = await readTicket(f, f.sellerTicketId);
    expect(ticket?.refundInProgressAt).toBeDefined();
    expect(ticket?.refundClaimKey).toBe('refund-claim-key-cancelled');
  });
});
