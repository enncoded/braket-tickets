import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';

const START = Date.parse('2030-05-01T12:00:00.000Z');

type TestCtx = ReturnType<typeof convexTest>;

type Fixture = {
  t: TestCtx;
  organizerId: Id<'organizers'>;
  orderId: Id<'ticket_orders'>;
  senderId: Id<'users'>;
  recipientId: Id<'users'>;
  eventId: Id<'events'>;
  keptTicketId: Id<'tickets'>;
  transferredTicketId: Id<'tickets'>;
};

/**
 * A quantity-2 order with one ticket transferred to another user. The transfer
 * clears the transferred ticket's `orderId`, so the order's `by_order` read
 * returns only the kept ticket. The order still sold two tickets.
 */
async function seedTransferredOrder(
  options: {keptStatus?: 'valid' | 'used'} = {},
): Promise<Fixture> {
  const t = convexTest();
  const suffix = Math.random().toString(36).slice(2, 8);

  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: `Refund Org ${suffix}`,
    slug: `refund-org-${suffix}`,
  });
  const senderId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Sender',
    email: `sender-${suffix}@example.com`,
  });
  const recipientId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Recipient',
    email: `recipient-${suffix}@example.com`,
  });
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Warehouse Party',
    date: '2030-06-01T22:00:00.000Z',
    price: 2500,
    totalTickets: 50,
    status: 'published',
    visibility: 'public',
    resaleEnabled: true,
    organizerId,
  });
  const orderId = await t.mutation(api.testing.orders.seedPayment, {
    userId: senderId,
    eventId,
    amount: 5000,
    quantity: 2,
    status: 'completed',
    tier: 'regular',
    stripePaymentIntentId: `pi_refund_${suffix}`,
    trustSource: 'open_access',
  });
  const keptTicketId = await t.mutation(api.testing.tickets.seedTicket, {
    userId: senderId,
    eventId,
    orderId,
    status: options.keptStatus ?? 'valid',
    tier: 'regular',
    ...(options.keptStatus === 'used' ? {checkedInAt: START} : {}),
  });
  const transferredTicketId = await t.mutation(api.testing.tickets.seedTicket, {
    userId: senderId,
    eventId,
    orderId,
    status: 'valid',
    tier: 'regular',
  });

  const transferId = await t
    .withIdentity({subject: senderId})
    .mutation(api.tickets.transfers.confirmTransfer, {
      ticketId: transferredTicketId,
      recipientEmail: `recipient-${suffix}@example.com`,
    });
  expect(transferId).toBeTruthy();

  return {
    t,
    organizerId,
    orderId,
    senderId,
    recipientId,
    eventId,
    keptTicketId,
    transferredTicketId,
  };
}

async function seedRootAdmin(t: TestCtx): Promise<Id<'users'>> {
  return t.mutation(api.testing.users.createUserDirectly, {
    name: 'Refund Admin',
    email: `refund-admin-${Math.random().toString(36).slice(2, 8)}@example.com`,
    isRootAdmin: true,
  });
}

function readTicket(t: TestCtx, ticketId: Id<'tickets'>) {
  return t.run(async (ctx) => ctx.db.get('tickets', ticketId));
}

async function emailOf(t: TestCtx, userId: Id<'users'>): Promise<string> {
  const user = await t.run(async (ctx) => ctx.db.get('users', userId));
  return user?.email ?? '';
}

type ClaimableOrderFixture = {
  t: TestCtx;
  organizerId: Id<'organizers'>;
  orderId: Id<'ticket_orders'>;
  senderId: Id<'users'>;
  recipientId: Id<'users'>;
  eventId: Id<'events'>;
  ticketIds: Id<'tickets'>[];
};

/**
 * A completed order whose tickets all still belong to the sender.
 */
async function seedClaimableOrder(
  quantity = 1,
): Promise<ClaimableOrderFixture> {
  const t = convexTest();
  const suffix = Math.random().toString(36).slice(2, 8);

  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: `Pending Refund Org ${suffix}`,
    slug: `pending-refund-org-${suffix}`,
  });
  const senderId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Sender',
    email: `pending-sender-${suffix}@example.com`,
  });
  const recipientId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Recipient',
    email: `pending-recipient-${suffix}@example.com`,
  });
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Pending Transfer Party',
    date: '2030-06-01T22:00:00.000Z',
    price: 2500,
    totalTickets: 50,
    status: 'published',
    visibility: 'public',
    organizerId,
  });
  const orderId = await t.mutation(api.testing.orders.seedPayment, {
    userId: senderId,
    eventId,
    amount: 2500 * quantity,
    quantity,
    status: 'completed',
    tier: 'regular',
    stripePaymentIntentId: `pi_pending_refund_${suffix}`,
    trustSource: 'open_access',
  });

  const ticketIds: Id<'tickets'>[] = [];
  for (let index = 0; index < quantity; index += 1) {
    ticketIds.push(
      await t.mutation(api.testing.tickets.seedTicket, {
        userId: senderId,
        eventId,
        orderId,
        status: 'valid',
        tier: 'regular',
      }),
    );
  }

  const transferTicketId = ticketIds[ticketIds.length - 1]!;
  expect(transferTicketId).toBeTruthy();

  return {
    t,
    organizerId,
    orderId,
    senderId,
    recipientId,
    eventId,
    ticketIds,
  };
}

async function seedScanner(
  t: TestCtx,
  organizerId: Id<'organizers'>,
  grantedBy: Id<'users'>,
): Promise<Id<'users'>> {
  const scannerId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Door',
    email: `door-${Math.random().toString(36).slice(2, 8)}@example.com`,
  });
  await t.mutation(api.testing.communities.seedCommunityScanner, {
    userId: scannerId,
    organizerId,
    grantedBy,
  });
  return scannerId;
}

describe('refund queries after a transfer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(START));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts only the tickets still held by the order owner', async () => {
    const f = await seedTransferredOrder();

    const refundInfo = await f.t.query(
      internal.payments.refunds.calculateRefundableAmount,
      {orderId: f.orderId},
    );

    expect(refundInfo).toEqual({
      refundableAmount: 2500,
      validTicketCount: 1,
      totalTicketCount: 2,
    });
  });

  it('refunds only the owner-held ticket share', async () => {
    const f = await seedTransferredOrder();
    const adminId = await seedRootAdmin(f.t);
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';

    try {
      const result = await f.t
        .withIdentity({subject: adminId})
        .action(api.payments.refunds.refund, {orderId: f.orderId});

      expect(result).toMatchObject({
        success: true,
        refundedAmount: 2500,
        ticketsRefunded: 1,
      });

      const orderTickets = await f.t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', f.orderId))
          .collect(),
      );
      expect(
        orderTickets.filter((ticket) => ticket.status === 'refunded'),
      ).toHaveLength(1);

      // The transferred ticket no longer carries `orderId`, so it is absent
      // from the order's read; fetch it by id instead.
      const transferredTicket = await f.t.run((ctx) =>
        ctx.db.get('tickets', f.transferredTicketId),
      );
      expect(transferredTicket?.status).toBe('valid');
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('refuses a single-ticket refund for a transferred ticket', async () => {
    const f = await seedTransferredOrder();
    const adminId = await seedRootAdmin(f.t);

    // Activation cleared `orderId`. `refundTicket` authorizes through the
    // ticket's order before it reads refund info, so a ticket with no order is
    // refused as unauthorized rather than as a transferred ticket.
    await expect(
      f.t
        .withIdentity({subject: adminId})
        .action(api.payments.refunds.refundTicket, {
          ticketId: f.transferredTicketId,
        }),
    ).rejects.toThrow(/unauthorized/i);
  });
});

describe('refund claims and immediate transfers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(START));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses the claim when the transfer commits between preflight and Stripe', async () => {
    const f = await seedClaimableOrder(1);
    const ticketId = f.ticketIds[0]!;

    // Preflight (the action's read): the ticket is still the sender's and
    // refundable, and the order has no refunds yet.
    const preflight = await f.t.query(
      internal.payments.refunds.calculateSingleTicketRefund,
      {ticketId},
    );
    expect(preflight.canRefund).toBe(true);
    expect(preflight.refundAmount).toBe(2500);

    // The transfer commits in the gap before Stripe would be called.
    await f.t
      .withIdentity({subject: f.senderId})
      .mutation(api.tickets.transfers.confirmTransfer, {
        ticketId,
        recipientEmail: await emailOf(f.t, f.recipientId),
      });

    // The claim re-reads the ticket, sees it left the order, and fails before
    // any money moves.
    await expect(
      f.t.mutation(internal.payments.refunds.claimRefundTickets, {
        orderId: f.orderId,
        ticketIds: [ticketId],
        expectedRefundedAmountCents: 0,
        eligibility: 'valid',
        refundClaimKey: 'refund-claim-key-a',
      }),
    ).rejects.toThrow(/no longer part of this order/i);

    const ticket = await readTicket(f.t, ticketId);
    expect(ticket?.userId).toBe(f.recipientId);
    expect(ticket?.status).toBe('valid');

    const financial = await f.t.query(
      internal.payments.refunds.getOrderFinancialInternal,
      {orderId: f.orderId},
    );
    expect(financial?.refundedAmountCents ?? 0).toBe(0);
  });

  it('refuses the transfer while a refund claim is held', async () => {
    const f = await seedClaimableOrder(1);
    const ticketId = f.ticketIds[0]!;

    await f.t.mutation(internal.payments.refunds.claimRefundTickets, {
      orderId: f.orderId,
      ticketIds: [ticketId],
      expectedRefundedAmountCents: 0,
      eligibility: 'valid',
      refundClaimKey: 'refund-claim-key-a',
    });
    expect((await readTicket(f.t, ticketId))?.refundInProgressAt).toBeDefined();

    // A transfer must not move a ticket whose refund is in flight.
    await expect(
      f.t
        .withIdentity({subject: f.senderId})
        .mutation(api.tickets.transfers.confirmTransfer, {
          ticketId,
          recipientEmail: await emailOf(f.t, f.recipientId),
        }),
    ).rejects.toThrow(/refunded/i);
    const held = await readTicket(f.t, ticketId);
    expect(held?.userId).toBe(f.senderId);
    expect(held?.status).toBe('valid');
    expect(held?.refundInProgressAt).toBeDefined();

    // Stripe committed; apply invalidates the ticket and clears the marker.
    await f.t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: f.orderId,
      refundedAmountCents: 2500,
      ticketIdsToRefund: [ticketId],
    });
    const refunded = await readTicket(f.t, ticketId);
    expect(refunded?.status).toBe('refunded');
    expect(refunded?.refundInProgressAt).toBeUndefined();

    // Once refunded, the ticket is no longer transferable.
    await expect(
      f.t
        .withIdentity({subject: f.senderId})
        .mutation(api.tickets.transfers.confirmTransfer, {
          ticketId,
          recipientEmail: await emailOf(f.t, f.recipientId),
        }),
    ).rejects.toThrow(/only a valid ticket/i);
  });

  it('manual release clears the claim so the transfer can proceed', async () => {
    const f = await seedClaimableOrder(1);
    const ticketId = f.ticketIds[0]!;

    await f.t.mutation(internal.payments.refunds.claimRefundTickets, {
      orderId: f.orderId,
      ticketIds: [ticketId],
      expectedRefundedAmountCents: 0,
      eligibility: 'valid',
      refundClaimKey: 'refund-claim-key-a',
    });
    // The operator's manual recovery path (see the refund runbook): once
    // Stripe is checked and the refund did not commit, release the claim.
    await f.t.mutation(internal.payments.refunds.releaseRefundTickets, {
      ticketIds: [ticketId],
      refundClaimKey: 'refund-claim-key-a',
    });
    expect(
      (await readTicket(f.t, ticketId))?.refundInProgressAt,
    ).toBeUndefined();

    await f.t
      .withIdentity({subject: f.senderId})
      .mutation(api.tickets.transfers.confirmTransfer, {
        ticketId,
        recipientEmail: await emailOf(f.t, f.recipientId),
      });
    const moved = await readTicket(f.t, ticketId);
    expect(moved?.userId).toBe(f.recipientId);
    expect(moved?.status).toBe('valid');
  });

  it('keeps the refund claim when the processor errors before committing', async () => {
    const f = await seedClaimableOrder(1);
    const ticketId = f.ticketIds[0]!;
    const adminId = await seedRootAdmin(f.t);

    const originalIsTest = process.env['IS_TEST'];
    const originalSecretKey = process.env['STRIPE_SECRET_KEY'];
    delete process.env['IS_TEST'];
    delete process.env['STRIPE_SECRET_KEY'];

    try {
      // Without a Stripe client the processor throws before any money moves.
      // The action must keep the claim rather than release it: an error can
      // also mean the refund committed and only the response failed.
      await expect(
        f.t
          .withIdentity({subject: adminId})
          .action(api.payments.refunds.refund, {orderId: f.orderId}),
      ).rejects.toThrow(/STRIPE_SECRET_KEY is not set/i);
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
      if (originalSecretKey === undefined) {
        delete process.env['STRIPE_SECRET_KEY'];
      } else {
        process.env['STRIPE_SECRET_KEY'] = originalSecretKey;
      }
    }

    const ticket = await readTicket(f.t, ticketId);
    expect(ticket?.status).toBe('valid');
    expect(ticket?.refundInProgressAt).toBeDefined();
    expect(ticket?.refundClaimKey).toBe(`braket-refund-${f.orderId}`);
  });

  it('clears the claim marker for a requested ticket the refund did not mark refunded', async () => {
    const f = await seedClaimableOrder(1);
    const ticketId = f.ticketIds[0]!;

    await f.t.mutation(internal.payments.refunds.claimRefundTickets, {
      orderId: f.orderId,
      ticketIds: [ticketId],
      expectedRefundedAmountCents: 0,
      eligibility: 'valid',
      refundClaimKey: 'refund-claim-key-sweep',
    });

    // A retry can request a ticket the earlier attempt already refunded, while
    // the marker survived. The refund has committed for every requested id, so
    // applyExternalRefund's sweep must clear the leftover marker even though
    // the ticket was not patched to `refunded` again.
    await f.t.mutation(api.testing.tickets.setTicketStatusForTest, {
      ticketId,
      status: 'refunded',
    });
    const before = await readTicket(f.t, ticketId);
    expect(before?.refundInProgressAt).toBeDefined();
    expect(before?.refundClaimKey).toBe('refund-claim-key-sweep');

    await f.t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: f.orderId,
      refundedAmountCents: 2500,
      ticketIdsToRefund: [ticketId],
    });

    const after = await readTicket(f.t, ticketId);
    expect(after?.status).toBe('refunded');
    expect(after?.refundInProgressAt).toBeUndefined();
    expect(after?.refundClaimKey).toBeUndefined();
  });

  it('refuses check-in while a refund is claimed', async () => {
    const f = await seedTransferredOrder({keptStatus: 'valid'});
    const ticketId = f.keptTicketId;

    await f.t.mutation(internal.payments.refunds.claimRefundTickets, {
      orderId: f.orderId,
      ticketIds: [ticketId],
      expectedRefundedAmountCents: 0,
      eligibility: 'valid',
      refundClaimKey: 'refund-claim-key-a',
    });

    const scannerId = await seedScanner(f.t, f.organizerId, f.senderId);
    const scan = await f.t
      .withIdentity({subject: scannerId})
      .mutation(api.events.check_in.checkIn, {ticketId});
    expect(scan.success).toBe(false);
    expect(scan.message).toMatch(/being refunded/i);
    expect((await readTicket(f.t, ticketId))?.status).toBe('valid');
  });

  it('fails closed when the order refunded amount moved since preflight', async () => {
    const f = await seedClaimableOrder(2);
    const [, secondTicketId] = f.ticketIds;

    // Another refund landed after the preflight read, so the amount the caller
    // computed is stale. The claim must refuse rather than call Stripe.
    await f.t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: f.orderId,
      refundedAmountCents: 2500,
    });

    await expect(
      f.t.mutation(internal.payments.refunds.claimRefundTickets, {
        orderId: f.orderId,
        ticketIds: [secondTicketId!],
        expectedRefundedAmountCents: 0,
        eligibility: 'valid',
        refundClaimKey: 'refund-claim-key-mismatch',
      }),
    ).rejects.toThrow(/refund state changed/i);

    expect(
      (await readTicket(f.t, secondTicketId!))?.refundInProgressAt,
    ).toBeUndefined();
  });

  it('scopes overlapping claims by key and releases only the matching key', async () => {
    const f = await seedClaimableOrder(1);
    const ticketId = f.ticketIds[0]!;

    await f.t.mutation(internal.payments.refunds.claimRefundTickets, {
      orderId: f.orderId,
      ticketIds: [ticketId],
      expectedRefundedAmountCents: 0,
      eligibility: 'valid',
      refundClaimKey: 'refund-claim-key-a',
    });

    // A second refund attempt with a different key cannot share the ticket.
    await expect(
      f.t.mutation(internal.payments.refunds.claimRefundTickets, {
        orderId: f.orderId,
        ticketIds: [ticketId],
        expectedRefundedAmountCents: 0,
        eligibility: 'valid',
        refundClaimKey: 'refund-claim-key-b',
      }),
    ).rejects.toThrow(/another refund is already in progress/i);

    // Releasing the wrong key leaves the claim alone.
    await f.t.mutation(internal.payments.refunds.releaseRefundTickets, {
      ticketIds: [ticketId],
      refundClaimKey: 'refund-claim-key-b',
    });
    const held = await readTicket(f.t, ticketId);
    expect(held?.refundInProgressAt).toBeDefined();
    expect(held?.refundClaimKey).toBe('refund-claim-key-a');

    // Releasing the owning key recovers the ticket for a later transfer.
    await f.t.mutation(internal.payments.refunds.releaseRefundTickets, {
      ticketIds: [ticketId],
      refundClaimKey: 'refund-claim-key-a',
    });
    expect(
      (await readTicket(f.t, ticketId))?.refundInProgressAt,
    ).toBeUndefined();
  });

  it('refuses a claim for an orderId-bearing ticket held by somebody else', async () => {
    const f = await seedClaimableOrder(1);

    // A ticket that still points at the order but belongs to another user:
    // refunding it would pay the transferrer for a seat they do not hold.
    const foreignTicketId = await f.t.mutation(api.testing.tickets.seedTicket, {
      userId: f.recipientId,
      eventId: f.eventId,
      orderId: f.orderId,
      status: 'valid',
      tier: 'regular',
    });

    await expect(
      f.t.mutation(internal.payments.refunds.claimRefundTickets, {
        orderId: f.orderId,
        ticketIds: [foreignTicketId],
        expectedRefundedAmountCents: 0,
        eligibility: 'valid',
        refundClaimKey: 'refund-claim-key-foreign',
      }),
    ).rejects.toThrow(/transferred to another user/i);

    expect(
      (await readTicket(f.t, foreignTicketId))?.refundInProgressAt,
    ).toBeUndefined();
  });
});

describe('refund after a transfer when the remaining ticket is used', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(START));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses with a clear message instead of the generic unused-tickets error', async () => {
    const f = await seedTransferredOrder({keptStatus: 'used'});
    const adminId = await seedRootAdmin(f.t);

    // One ticket belongs to the recipient; the other was checked in. There is
    // no unused owner-held ticket to refund and the set is detached, so the
    // operator must not keep retrying either action.
    await expect(
      f.t
        .withIdentity({subject: adminId})
        .action(api.payments.refunds.refund, {orderId: f.orderId}),
    ).rejects.toThrow(/checked-in ticket/i);

    await expect(
      f.t
        .withIdentity({subject: adminId})
        .action(api.payments.refunds.forceRefundAll, {orderId: f.orderId}),
    ).rejects.toThrow(/checked in; refund is unavailable/i);

    const financial = await f.t.query(
      internal.payments.refunds.getOrderFinancialInternal,
      {orderId: f.orderId},
    );
    expect(financial?.refundedAmountCents ?? 0).toBe(0);
    expect((await readTicket(f.t, f.keptTicketId))?.status).toBe('used');
    expect((await readTicket(f.t, f.transferredTicketId))?.status).toBe(
      'valid',
    );
  });
});
