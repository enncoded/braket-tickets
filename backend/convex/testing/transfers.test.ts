import {describe, expect, it} from 'vitest';
import {api} from '../_generated/api';
import {convexTest} from '../setup.testing';

function suffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

describe('testing/transfers.forceActivateTransfer', () => {
  it('runs the production activation for a pending transfer', async () => {
    const t = convexTest();
    const id = suffix();

    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: `Force Activate Org ${id}`,
        slug: `force-activate-org-${id}`,
      },
    );
    const senderId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Force Sender',
      email: `force-sender-${id}@example.com`,
    });
    const recipientId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Force Recipient',
      email: `force-recipient-${id}@example.com`,
    });
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Force Activate Night',
      date: '2030-07-01T22:00:00.000Z',
      price: 2000,
      totalTickets: 10,
      status: 'published',
      visibility: 'public',
      organizerId,
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: senderId,
      eventId,
      status: 'valid',
      tier: 'regular',
      trustSource: 'open_access',
    });

    const transferId = await t
      .withIdentity({subject: senderId})
      .mutation(api.tickets.transfers.initiateTransfer, {
        ticketId,
        recipientEmail: `force-recipient-${id}@example.com`,
      });

    const pendingId = await t.query(
      api.testing.transfers.getPendingTransferIdForTicket,
      {ticketId},
    );
    expect(pendingId).toBe(transferId);

    const before = await t.run(async (ctx) => ctx.db.get('tickets', ticketId));

    const result = await t.mutation(
      api.testing.transfers.forceActivateTransfer,
      {transferId},
    );
    expect(result.outcome).toBe('completed');

    const ticket = await t.run(async (ctx) => ctx.db.get('tickets', ticketId));
    const transfer = await t.run(async (ctx) =>
      ctx.db.get('ticket_transfers', transferId),
    );

    expect(ticket?.userId).toBe(recipientId);
    expect(ticket?.orderId).toBeUndefined();
    expect(ticket?.pendingTransferId).toBeUndefined();
    expect(ticket?.qrCode).toBeTruthy();
    expect(ticket?.qrCode).not.toBe(before?.qrCode);
    expect(transfer?.status).toBe('completed');
    expect(transfer?.completedAt).toEqual(expect.any(Number));

    expect(
      await t.query(api.testing.transfers.getTicketScanTokenForTest, {
        ticketId,
      }),
    ).toBe(ticket?.qrCode);

    expect(
      await t.query(api.testing.transfers.getPendingTransferIdForTicket, {
        ticketId,
      }),
    ).toBeNull();
  });
});
