import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {addMember, authz} from '../lib/authz';

type TestCtx = ReturnType<typeof convexTest>;
type Fixture = {
  t: TestCtx;
  organizerId: Id<'organizers'>;
  eventId: Id<'events'>;
  senderId: Id<'users'>;
  recipientId: Id<'users'>;
  ticketId: Id<'tickets'>;
  orderId: Id<'ticket_orders'>;
};

async function seedFixture(
  options: {
    visibility?: 'public' | 'private';
    resaleEnabled?: boolean;
    recipientVetted?: boolean;
  } = {},
): Promise<Fixture> {
  const t = convexTest();
  const suffix = Math.random().toString(36).slice(2, 8);

  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: `Transfer Org ${suffix}`,
    slug: `transfer-org-${suffix}`,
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
    price: 2000,
    totalTickets: 50,
    status: 'published',
    visibility: options.visibility ?? 'public',
    resaleEnabled: options.resaleEnabled ?? false,
    organizerId,
  });

  if (options.recipientVetted) {
    await t.mutation(api.testing.users.makeUserVetted, {
      userId: recipientId,
      organizerId,
    });
  }

  const orderId = await t.mutation(api.testing.orders.seedPayment, {
    userId: senderId,
    eventId,
    amount: 2000,
    quantity: 1,
    status: 'completed',
    tier: 'regular',
    stripePaymentIntentId: `pi_transfer_${suffix}`,
    trustSource: 'open_access',
  });
  const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
    userId: senderId,
    eventId,
    orderId,
    status: 'valid',
    tier: 'regular',
  });

  return {t, organizerId, eventId, senderId, recipientId, ticketId, orderId};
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

function readTransfer(t: TestCtx, transferId: Id<'ticket_transfers'>) {
  return t.run(async (ctx) => ctx.db.get('ticket_transfers', transferId));
}

async function emailOf(t: TestCtx, userId: Id<'users'>): Promise<string> {
  const user = await t.run(async (ctx) => ctx.db.get('users', userId));
  return user?.email ?? '';
}

function asSender(f: Fixture) {
  return f.t.withIdentity({subject: f.senderId});
}

function asRecipient(f: Fixture) {
  return f.t.withIdentity({subject: f.recipientId});
}

function confirm(f: Fixture, recipientEmail: string) {
  return asSender(f).mutation(api.tickets.transfers.confirmTransfer, {
    ticketId: f.ticketId,
    recipientEmail,
  });
}

function messageOf(error: unknown): string {
  return (error as {message?: string}).message ?? '';
}

describe('ticket transfers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-05-01T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('confirmTransfer', () => {
    it('moves ownership and rotates the scan token in one mutation', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const before = await readTicket(f.t, f.ticketId);
      expect(before?.orderId).toBe(f.orderId);
      expect(before?.qrCode).toBeTruthy();

      const transferId = await confirm(f, recipientEmail);

      const ticket = await readTicket(f.t, f.ticketId);
      expect(ticket?.userId).toBe(f.recipientId);
      expect(ticket?.orderId).toBeUndefined();
      expect(ticket?.guestSessionId).toBeUndefined();
      expect(ticket?.pendingTransferId).toBeUndefined();
      expect(ticket?.status).toBe('valid');
      expect(ticket?.qrCode).toBeTruthy();
      expect(ticket?.qrCode).not.toBe(before?.qrCode);
      expect(ticket?.rosterEmail).toBe(recipientEmail);
      expect(ticket?.rosterAttendeeName).toBe('Recipient');

      const transfer = await readTransfer(f.t, transferId);
      if (!transfer) throw new Error('transfer row missing');
      expect(transfer).toMatchObject({
        ticketId: f.ticketId,
        eventId: f.eventId,
        senderId: f.senderId,
        recipientId: f.recipientId,
        status: 'completed',
        trustSource: 'open_access',
      });
      expect(transfer.completedAt).toEqual(expect.any(Number));
      expect(transfer.completedAt).toBeGreaterThanOrEqual(transfer.createdAt);
      // The retired undo-window deadline is never written by a new transfer.
      expect(transfer.activateAt).toBeUndefined();
    });

    it('accepts an address that differs only by case and surrounding space', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await confirm(
        f,
        `  ${recipientEmail.toUpperCase()}  `,
      );

      expect((await readTransfer(f.t, transferId))?.recipientId).toBe(
        f.recipientId,
      );
    });

    it('records the trust basis when the recipient is vetted for a gated event', async () => {
      const f = await seedFixture({
        visibility: 'private',
        recipientVetted: true,
      });
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await confirm(f, recipientEmail);

      const transfer = await readTransfer(f.t, transferId);
      expect(transfer?.trustSource).toBe('direct');
      expect(transfer?.trustViaOrganizerId).toBeUndefined();
    });

    it('gives the same answer for an unknown address and an unvetted one', async () => {
      const unknown = await seedFixture({visibility: 'private'});
      const unvetted = await seedFixture({visibility: 'private'});
      const unvettedEmail = await emailOf(unvetted.t, unvetted.recipientId);

      const unknownMessage = await confirm(
        unknown,
        'nobody@example.com',
      ).then(() => '', messageOf);
      const unvettedMessage = await confirm(unvetted, unvettedEmail).then(
        () => '',
        messageOf,
      );

      expect(unknownMessage).not.toBe('');
      expect(unvettedMessage).toBe(unknownMessage);
      expect(unknownMessage).not.toContain('nobody@example.com');
      expect(unknownMessage).not.toContain(unvettedEmail);
    });

    it('refuses to send a ticket to the sender themselves', async () => {
      const f = await seedFixture();
      const senderEmail = await emailOf(f.t, f.senderId);

      await expect(confirm(f, senderEmail)).rejects.toThrow(/transfer failed/i);
      const ticket = await readTicket(f.t, f.ticketId);
      expect(ticket?.userId).toBe(f.senderId);
      expect(ticket?.orderId).toBe(f.orderId);
    });

    it('refuses a ticket owned by somebody else', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      await expect(
        asRecipient(f).mutation(api.tickets.transfers.confirmTransfer, {
          ticketId: f.ticketId,
          recipientEmail,
        }),
      ).rejects.toThrow(/your own tickets/i);
    });

    it('refuses a used ticket', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const usedTicketId = await f.t.mutation(api.testing.tickets.seedTicket, {
        userId: f.senderId,
        eventId: f.eventId,
        orderId: f.orderId,
        status: 'used',
        tier: 'regular',
        checkedInAt: Date.now(),
      });

      await expect(
        asSender(f).mutation(api.tickets.transfers.confirmTransfer, {
          ticketId: usedTicketId,
          recipientEmail,
        }),
      ).rejects.toThrow(/only a valid ticket/i);
    });

    it('refuses a refunded ticket', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const refundedTicketId = await f.t.mutation(
        api.testing.tickets.seedTicket,
        {
          userId: f.senderId,
          eventId: f.eventId,
          orderId: f.orderId,
          status: 'refunded',
          tier: 'regular',
        },
      );

      await expect(
        asSender(f).mutation(api.tickets.transfers.confirmTransfer, {
          ticketId: refundedTicketId,
          recipientEmail,
        }),
      ).rejects.toThrow(/only a valid ticket/i);
    });

    it('refuses a ticket whose refund is already claimed', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      await f.t.mutation(internal.payments.refunds.claimRefundTickets, {
        orderId: f.orderId,
        ticketIds: [f.ticketId],
        expectedRefundedAmountCents: 0,
        eligibility: 'valid',
        refundClaimKey: 'refund-claim-key-transfer',
      });

      await expect(confirm(f, recipientEmail)).rejects.toThrow(/refunded/i);

      const ticket = await readTicket(f.t, f.ticketId);
      expect(ticket?.userId).toBe(f.senderId);
      expect(ticket?.status).toBe('valid');
      expect(ticket?.refundInProgressAt).toBeDefined();
    });

    it('refuses a ticket that is listed for resale', async () => {
      const f = await seedFixture({resaleEnabled: true});
      const recipientEmail = await emailOf(f.t, f.recipientId);

      await f.t.mutation(api.testing.resale.seedResaleListing, {
        ticketId: f.ticketId,
        eventId: f.eventId,
        sellerId: f.senderId,
        status: 'listed',
      });

      await expect(confirm(f, recipientEmail)).rejects.toThrow(/resale/i);
    });

    it('refuses a malformed address', async () => {
      const f = await seedFixture();

      await expect(confirm(f, 'not-an-email')).rejects.toThrow(/invalid/i);
    });

    it('refuses a ticket for an event that has already ended', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      vi.setSystemTime(new Date('2030-06-02T12:00:00.000Z'));

      await expect(confirm(f, recipientEmail)).rejects.toThrow(
        /already ended/i,
      );
    });

    it('rate limits a sender who keeps transferring', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const extraOrder = await f.t.mutation(api.testing.orders.seedPayment, {
        userId: f.senderId,
        eventId: f.eventId,
        amount: 20000,
        quantity: 10,
        status: 'completed',
        tier: 'regular',
        trustSource: 'open_access',
      });
      const ticketIds: Id<'tickets'>[] = [f.ticketId];
      for (let attempt = 0; attempt < 10; attempt += 1) {
        ticketIds.push(
          await f.t.mutation(api.testing.tickets.seedTicket, {
            userId: f.senderId,
            eventId: f.eventId,
            orderId: extraOrder,
            status: 'valid',
            tier: 'regular',
          }),
        );
      }

      const attempts = ticketIds.map((ticketId) =>
        asSender(f).mutation(api.tickets.transfers.confirmTransfer, {
          ticketId,
          recipientEmail,
        }),
      );
      const results = await Promise.allSettled(attempts);

      const accepted = results.filter(
        (result) => result.status === 'fulfilled',
      );
      expect(accepted).toHaveLength(10);
      expect(results.some((result) => result.status === 'rejected')).toBe(true);
    });

    it('notifies the sender with a completion receipt naming the recipient', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const senderEmail = await emailOf(f.t, f.senderId);

      await confirm(f, recipientEmail);

      const emails = await f.t.query(api.testing.email.getSentEmails, {
        to: senderEmail,
      });
      expect(emails).toHaveLength(1);
      expect(emails[0]?.subject).toBe('Ticket transferred for Warehouse Party');
      expect(emails[0]?.html).toContain(recipientEmail);
      expect(emails[0]?.html).not.toMatch(/undo available|undo transfer|undo window/i);
      expect(emails[0]?.html).not.toMatch(/\$/);
    });

    it('schedules the recipient PDF email with the token captured at confirmation', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      // Unit tests skip the Node PDF action by design. Flip the runtime flag for
      // this one confirmation so the `runAfter(0)` call is observable.
      const originalVitest = process.env['VITEST'];
      process.env['VITEST'] = 'false';
      let transferId: Id<'ticket_transfers'>;
      try {
        transferId = await confirm(f, recipientEmail);
      } finally {
        if (originalVitest === undefined) {
          delete process.env['VITEST'];
        } else {
          process.env['VITEST'] = originalVitest;
        }
      }

      const scheduled = await f.t.run((ctx) =>
        ctx.db.system.query('_scheduled_functions').collect(),
      );
      const emailJobs = scheduled.filter((job) => {
        const serialized = JSON.stringify(job);
        return (
          serialized.includes('sendTransferredTicketAction') &&
          serialized.includes(transferId)
        );
      });
      expect(emailJobs).toHaveLength(1);
      // The action must render the token that now resolves at the door, not
      // whatever the ticket holds when the action happens to run.
      const ticket = await readTicket(f.t, f.ticketId);
      expect(JSON.stringify(emailJobs[0])).toContain(ticket?.qrCode ?? '');
    });

    it("refuses the sender's old scan token and accepts the rotated one", async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const before = await readTicket(f.t, f.ticketId);
      expect(before?.qrCode).toBeTruthy();

      await confirm(f, recipientEmail);
      const after = await readTicket(f.t, f.ticketId);
      expect(after?.qrCode).toBeTruthy();
      expect(after?.qrCode).not.toBe(before?.qrCode);

      const scannerId = await seedScanner(f);
      const asScanner = f.t.withIdentity({subject: scannerId});

      // The PDF the sender already downloaded carries the old token.
      const oldTokenScan = await asScanner.mutation(
        api.events.check_in.checkIn,
        {ticketQrCode: before?.qrCode},
      );
      expect(oldTokenScan.success).toBe(false);
      expect(oldTokenScan.message).toMatch(/invalid ticket qr code/i);
      expect((await readTicket(f.t, f.ticketId))?.status).toBe('valid');

      const newTokenScan = await asScanner.mutation(
        api.events.check_in.checkIn,
        {ticketQrCode: after?.qrCode},
      );
      expect(newTokenScan.success).toBe(true);
      expect((await readTicket(f.t, f.ticketId))?.status).toBe('used');
    });

    it('lets the recipient transfer the ticket onward', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const firstHopToken = await confirm(f, recipientEmail).then(
        async () => (await readTicket(f.t, f.ticketId))?.qrCode,
      );
      expect((await readTicket(f.t, f.ticketId))?.userId).toBe(f.recipientId);

      const onwardEmail = `onward-${Math.random().toString(36).slice(2, 8)}@example.com`;
      const onwardUserId = await f.t.mutation(
        api.testing.users.createUserDirectly,
        {name: 'Onward Recipient', email: onwardEmail},
      );

      await asRecipient(f).mutation(api.tickets.transfers.confirmTransfer, {
        ticketId: f.ticketId,
        recipientEmail: onwardEmail,
      });

      const ticket = await readTicket(f.t, f.ticketId);
      expect(ticket?.userId).toBe(onwardUserId);
      expect(ticket?.pendingTransferId).toBeUndefined();
      expect(ticket?.status).toBe('valid');
      // The second hop rotates the token again and still clears the order, so
      // the first recipient's PDF is dead at the door too.
      expect(ticket?.orderId).toBeUndefined();
      expect(ticket?.qrCode).toBeTruthy();
      expect(ticket?.qrCode).not.toBe(firstHopToken);
    });
  });

  describe('getTransferEmailContext', () => {
    it('hands the email action the rotated token and the recipient address', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await confirm(f, recipientEmail);
      const context = await f.t.query(
        internal.tickets.transfers.getTransferEmailContext,
        {transferId},
      );
      const ticket = await readTicket(f.t, f.ticketId);

      expect(context).toMatchObject({
        ticketId: f.ticketId,
        eventTitle: 'Warehouse Party',
        recipientEmail,
        organizerHasCodeOfConduct: false,
      });
      expect(context).not.toHaveProperty('senderName');
      // The PDF has to carry the token that now resolves at the door, not the
      // one the sender's original PDF was printed with.
      expect(context?.ticketQrCode).toBe(ticket?.qrCode);
    });
  });

  describe('forceRefundAll after a transfer', () => {
    it('refuses to refund an order whose ticket has moved to another user', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const transferId = await confirm(f, recipientEmail);

      const adminId = await seedRootAdmin(f.t);

      // The transfer cleared `orderId`, so the order now reads as holding zero
      // of the one ticket it sold. Refunding it in full would pay the transferrer
      // back for a seat the recipient is standing on.
      await expect(
        f.t
          .withIdentity({subject: adminId})
          .action(api.payments.refunds.forceRefundAll, {orderId: f.orderId}),
      ).rejects.toThrow(/incomplete/i);

      expect((await readTransfer(f.t, transferId))?.status).toBe('completed');
    });
  });

  describe('guards on other ticket operations', () => {
    it('refuses to list a ticket that came from no purchase', async () => {
      const f = await seedFixture({resaleEnabled: true});
      const compedTicketId = await f.t.mutation(
        api.testing.tickets.seedTicketWithoutOrder,
        {userId: f.senderId, eventId: f.eventId},
      );

      await expect(
        asSender(f).mutation(api.resale.listings.listTicketForResale, {
          ticketId: compedTicketId,
        }),
      ).rejects.toThrow(/not issued through a purchase/i);
    });

    it('refuses to list a transferred ticket for resale', async () => {
      const f = await seedFixture({resaleEnabled: true});
      const recipientEmail = await emailOf(f.t, f.recipientId);

      await confirm(f, recipientEmail);

      // The transfer cleared `orderId`, so the recipient holds a ticket with no
      // purchase behind it and the platform will not list it.
      await expect(
        asRecipient(f).mutation(api.resale.listings.listTicketForResale, {
          ticketId: f.ticketId,
        }),
      ).rejects.toThrow(/not issued through a purchase/i);
    });
  });
});

async function seedScanner(f: Fixture): Promise<Id<'users'>> {
  const scannerId = await f.t.mutation(api.testing.users.createUserDirectly, {
    name: 'Door',
    email: `door-${Math.random().toString(36).slice(2, 8)}@example.com`,
  });
  await f.t.run(async (ctx) => {
    await authz.assignRole(ctx, scannerId, 'community_scanner', {
      type: 'organizer',
      id: f.organizerId,
    });
    await addMember(ctx, scannerId, f.organizerId);
  });
  return scannerId;
}
