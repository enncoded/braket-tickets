import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {TICKET_TRANSFER_UNDO_WINDOW_MS} from '../lib/ticket_transfer_transitions';

const START = Date.parse('2030-05-01T12:00:00.000Z');
/** Past the undo window, the moment activation becomes legal. */
const AFTER_WINDOW = START + TICKET_TRANSFER_UNDO_WINDOW_MS + 1;

type TestCtx = ReturnType<typeof convexTest>;

type Fixture = {
  t: TestCtx;
  orderId: Id<'ticket_orders'>;
  senderId: Id<'users'>;
  recipientId: Id<'users'>;
  eventId: Id<'events'>;
  keptTicketId: Id<'tickets'>;
  transferredTicketId: Id<'tickets'>;
};

/**
 * A quantity-2 order with one ticket transferred to another user. Activation
 * clears the transferred ticket's `orderId`, so the order's `by_order` read
 * returns only the kept ticket. The order still sold two tickets.
 */
async function seedTransferredOrder(): Promise<Fixture> {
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
    status: 'valid',
    tier: 'regular',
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
    .mutation(api.tickets.transfers.initiateTransfer, {
      ticketId: transferredTicketId,
      recipientEmail: `recipient-${suffix}@example.com`,
    });
  vi.setSystemTime(new Date(AFTER_WINDOW));
  await t.mutation(internal.tickets.transfers.activateTransfer, {transferId});

  return {
    t,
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
