import {describe, expect, it} from 'vitest';
import {api} from '../_generated/api';
import {convexTest} from '../setup.testing';

function suffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

describe('testing/transfers.getTicketScanTokenForTest', () => {
  it('returns the token stored on the ticket', async () => {
    const t = convexTest();
    const id = suffix();

    const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
      name: `Scan Token Org ${id}`,
      slug: `scan-token-org-${id}`,
    });
    const userId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Token Holder',
      email: `token-holder-${id}@example.com`,
    });
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Scan Token Night',
      date: '2030-07-01T22:00:00.000Z',
      price: 2000,
      totalTickets: 10,
      status: 'published',
      visibility: 'public',
      organizerId,
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId,
      eventId,
      status: 'valid',
      tier: 'regular',
      trustSource: 'open_access',
    });

    const ticket = await t.run(async (ctx) => ctx.db.get('tickets', ticketId));
    expect(ticket?.qrCode).toBeTruthy();
    expect(
      await t.query(api.testing.transfers.getTicketScanTokenForTest, {
        ticketId,
      }),
    ).toBe(ticket?.qrCode);
  });
});
