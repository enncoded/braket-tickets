import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {addMember, authz} from '../lib/authz';
import {TICKET_TRANSFER_UNDO_WINDOW_MS} from '../lib/ticket_transfer_transitions';

const START = Date.parse('2030-05-01T12:00:00.000Z');
/** Past the undo window, the moment activation becomes legal. */
const AFTER_WINDOW = START + TICKET_TRANSFER_UNDO_WINDOW_MS + 1;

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

function initiate(f: Fixture, recipientEmail: string) {
  return asSender(f).mutation(api.tickets.transfers.initiateTransfer, {
    ticketId: f.ticketId,
    recipientEmail,
  });
}

/** Runs the activation exactly as the timer would, once the window has closed. */
function activate(t: TestCtx, transferId: Id<'ticket_transfers'>) {
  return t.mutation(internal.tickets.transfers.activateTransfer, {transferId});
}

function messageOf(error: unknown): string {
  return (error as {message?: string}).message ?? '';
}

describe('ticket transfers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(START));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('initiateTransfer', () => {
    it('leaves the ticket with the sender and opens an undo window', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const before = await readTicket(f.t, f.ticketId);

      const transferId = await initiate(f, recipientEmail);

      const ticket = await readTicket(f.t, f.ticketId);
      expect(ticket?.userId).toBe(f.senderId);
      expect(ticket?.status).toBe('valid');
      expect(ticket?.orderId).toBe(f.orderId);
      expect(ticket?.qrCode).toBe(before?.qrCode);
      expect(ticket?.pendingTransferId).toBe(transferId);

      const transfer = await readTransfer(f.t, transferId);
      if (!transfer) throw new Error('transfer row missing');
      expect(transfer).toMatchObject({
        ticketId: f.ticketId,
        eventId: f.eventId,
        senderId: f.senderId,
        recipientId: f.recipientId,
        status: 'pending',
        trustSource: 'open_access',
      });
      // convex-test advances its fake clock a millisecond per transaction, so
      // assert the length of the window rather than the absolute instants.
      expect(transfer.activateAt - transfer.createdAt).toBe(
        TICKET_TRANSFER_UNDO_WINDOW_MS,
      );
    });

    it('notifies the sender with a receipt addressed to them', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const senderEmail = await emailOf(f.t, f.senderId);

      await initiate(f, recipientEmail);

      const emails = await f.t.query(api.testing.email.getSentEmails, {
        to: senderEmail,
      });
      expect(emails).toHaveLength(1);
      expect(emails[0]?.subject).toContain('Warehouse Party');
      expect(emails[0]?.html).toContain(recipientEmail);
    });

    it('accepts an address that differs only by case and surrounding space', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(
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

      const transferId = await initiate(f, recipientEmail);

      const transfer = await readTransfer(f.t, transferId);
      expect(transfer?.trustSource).toBe('direct');
      expect(transfer?.trustViaOrganizerId).toBeUndefined();
    });

    it('gives the same answer for an unknown address and an unvetted one', async () => {
      const unknown = await seedFixture({visibility: 'private'});
      const unvetted = await seedFixture({visibility: 'private'});
      const unvettedEmail = await emailOf(unvetted.t, unvetted.recipientId);

      const unknownMessage = await initiate(unknown, 'nobody@example.com').then(
        () => '',
        messageOf,
      );
      const unvettedMessage = await initiate(unvetted, unvettedEmail).then(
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

      await expect(initiate(f, senderEmail)).rejects.toThrow();
      expect(
        (await readTicket(f.t, f.ticketId))?.pendingTransferId,
      ).toBeUndefined();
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

      await expect(initiate(f, recipientEmail)).rejects.toThrow(/resale/i);
    });

    it('refuses a second transfer while one is pending', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      await initiate(f, recipientEmail);

      await expect(initiate(f, recipientEmail)).rejects.toThrow(
        /already being transferred/i,
      );
    });

    it('rate limits a sender who keeps transferring', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      // One ticket per attempt: the per-user bucket is what bounds a compromised
      // account, not the per-ticket guard against double-sending one ticket.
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
        asSender(f).mutation(api.tickets.transfers.initiateTransfer, {
          ticketId,
          recipientEmail,
        }),
      );
      const results = await Promise.allSettled(attempts);

      const accepted = results.filter(
        (result) => result.status === 'fulfilled',
      );
      expect(accepted).toHaveLength(10);
      const rejected = results.find((result) => result.status === 'rejected');
      expect(rejected).toBeDefined();
    });

    it('refuses a ticket owned by somebody else', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      await expect(
        asRecipient(f).mutation(api.tickets.transfers.initiateTransfer, {
          ticketId: f.ticketId,
          recipientEmail,
        }),
      ).rejects.toThrow(/your own tickets/i);
    });

    it('refuses a malformed address', async () => {
      const f = await seedFixture();

      await expect(initiate(f, 'not-an-email')).rejects.toThrow(/invalid/i);
    });

    it('refuses a ticket for an event that has already ended', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      vi.setSystemTime(new Date('2030-06-02T12:00:00.000Z'));

      await expect(initiate(f, recipientEmail)).rejects.toThrow(
        /already ended/i,
      );
    });
  });

  describe('undoTransfer', () => {
    it("returns the ticket to being plainly the sender's", async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      await asSender(f).mutation(api.tickets.transfers.undoTransfer, {
        transferId,
      });

      const ticket = await readTicket(f.t, f.ticketId);
      expect(ticket?.pendingTransferId).toBeUndefined();
      expect(ticket?.userId).toBe(f.senderId);
      expect(ticket?.status).toBe('valid');
      expect(ticket?.orderId).toBe(f.orderId);

      const transfer = await readTransfer(f.t, transferId);
      if (!transfer) throw new Error('transfer row missing');
      expect(transfer.status).toBe('reversed');
      expect(transfer.reversedAt).toBeGreaterThanOrEqual(transfer.createdAt);
    });

    it('refuses once the undo window has closed', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));

      await expect(
        asSender(f).mutation(api.tickets.transfers.undoTransfer, {transferId}),
      ).rejects.toThrow(/undo window/i);

      expect((await readTransfer(f.t, transferId))?.status).toBe('pending');
    });

    it('refuses a transfer that belongs to another sender', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);

      await expect(
        asRecipient(f).mutation(api.tickets.transfers.undoTransfer, {
          transferId,
        }),
      ).rejects.toThrow(/your own transfers/i);
    });
  });

  describe('activateTransfer', () => {
    it('moves ownership, rotates the scan token and clears the order', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const before = await readTicket(f.t, f.ticketId);

      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));

      await expect(activate(f.t, transferId)).resolves.toEqual({
        outcome: 'completed',
      });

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
      expect(transfer?.status).toBe('completed');
      expect(
        (transfer?.completedAt ?? 0) - (transfer?.createdAt ?? 0),
      ).toBeGreaterThanOrEqual(TICKET_TRANSFER_UNDO_WINDOW_MS);
    });

    it('does nothing before the undo window closes', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);

      await expect(activate(f.t, transferId)).resolves.toEqual({
        outcome: 'skipped',
      });
      expect((await readTicket(f.t, f.ticketId))?.userId).toBe(f.senderId);
    });

    it('is idempotent when the timer and the cron both fire', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));

      await activate(f.t, transferId);
      await expect(activate(f.t, transferId)).resolves.toEqual({
        outcome: 'skipped',
      });

      expect((await readTicket(f.t, f.ticketId))?.userId).toBe(f.recipientId);
    });

    it('reverses itself when the ticket was refunded during the window', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const adminId = await seedRootAdmin(f.t);

      const transferId = await initiate(f, recipientEmail);
      await f.t
        .withIdentity({subject: adminId})
        .action(api.payments.refunds.refundTicket, {ticketId: f.ticketId});
      vi.setSystemTime(new Date(AFTER_WINDOW));

      await expect(activate(f.t, transferId)).resolves.toEqual({
        outcome: 'reversed',
      });

      const ticket = await readTicket(f.t, f.ticketId);
      expect(ticket?.userId).toBe(f.senderId);
      expect(ticket?.status).toBe('refunded');
      expect(ticket?.pendingTransferId).toBeUndefined();
      expect((await readTransfer(f.t, transferId))?.status).toBe('reversed');
    });

    it('runs from the scheduled job the transfer set up', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      await f.t.finishAllScheduledFunctions(() =>
        vi.advanceTimersByTime(TICKET_TRANSFER_UNDO_WINDOW_MS + 1000),
      );

      expect((await readTicket(f.t, f.ticketId))?.userId).toBe(f.recipientId);
      expect((await readTransfer(f.t, transferId))?.status).toBe('completed');
    });

    it("refuses the sender's old scan token and accepts the rotated one", async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);
      const before = await readTicket(f.t, f.ticketId);
      expect(before?.qrCode).toBeTruthy();

      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));
      await activate(f.t, transferId);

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

      const before = await readTicket(f.t, f.ticketId);
      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));
      await activate(f.t, transferId);
      const afterFirstHop = await readTicket(f.t, f.ticketId);
      expect(afterFirstHop?.userId).toBe(f.recipientId);
      expect(afterFirstHop?.orderId).toBeUndefined();
      expect(afterFirstHop?.qrCode).not.toBe(before?.qrCode);

      const onwardEmail = `onward-${Math.random().toString(36).slice(2, 8)}@example.com`;
      const onwardUserId = await f.t.mutation(
        api.testing.users.createUserDirectly,
        {name: 'Onward Recipient', email: onwardEmail},
      );

      const secondTransferId = await asRecipient(f).mutation(
        api.tickets.transfers.initiateTransfer,
        {ticketId: f.ticketId, recipientEmail: onwardEmail},
      );
      vi.setSystemTime(
        new Date(AFTER_WINDOW + TICKET_TRANSFER_UNDO_WINDOW_MS + 1),
      );
      await activate(f.t, secondTransferId);

      const ticket = await readTicket(f.t, f.ticketId);
      expect(ticket?.userId).toBe(onwardUserId);
      expect(ticket?.pendingTransferId).toBeUndefined();
      expect(ticket?.status).toBe('valid');
      // The second hop rotates the token again and still clears the order, so
      // the first recipient's PDF is dead at the door too.
      expect(ticket?.orderId).toBeUndefined();
      expect(ticket?.qrCode).toBeTruthy();
      expect(ticket?.qrCode).not.toBe(afterFirstHop?.qrCode);
      expect((await readTransfer(f.t, secondTransferId))?.status).toBe(
        'completed',
      );
    });

    it('schedules the recipient PDF email with the token captured at activation', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));

      // Unit tests skip the Node PDF action by design. Flip the runtime flag for
      // this one activation so the `runAfter(0)` call is observable.
      const originalVitest = process.env['VITEST'];
      process.env['VITEST'] = 'false';
      try {
        await activate(f.t, transferId);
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
  });

  describe('processDueTransfers', () => {
    it('finishes a pending transfer whose timer never fired', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));

      await expect(
        f.t.action(internal.tickets.transfers.processDueTransfers, {}),
      ).resolves.toEqual({
        completed: 1,
        reversed: 0,
        skipped: 0,
        failed: 0,
      });

      expect((await readTicket(f.t, f.ticketId))?.userId).toBe(f.recipientId);
      expect((await readTransfer(f.t, transferId))?.status).toBe('completed');
    });

    it('leaves a transfer still inside its window alone', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);

      await expect(
        f.t.action(internal.tickets.transfers.processDueTransfers, {}),
      ).resolves.toEqual({
        completed: 0,
        reversed: 0,
        skipped: 0,
        failed: 0,
      });

      expect((await readTicket(f.t, f.ticketId))?.userId).toBe(f.senderId);
      expect((await readTransfer(f.t, transferId))?.status).toBe('pending');
    });
  });

  describe('getTransferEmailContext', () => {
    it('hands the email action the rotated token and the recipient address', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));
      await activate(f.t, transferId);

      const context = await f.t.query(
        internal.tickets.transfers.getTransferEmailContext,
        {transferId},
      );
      const ticket = await readTicket(f.t, f.ticketId);

      expect(context).toMatchObject({
        ticketId: f.ticketId,
        eventTitle: 'Warehouse Party',
        recipientEmail,
        senderName: 'Sender',
        organizerHasCodeOfConduct: false,
      });
      // The PDF has to carry the token that now resolves at the door, not the
      // one the sender's original PDF was printed with.
      expect(context?.ticketQrCode).toBe(ticket?.qrCode);
    });
  });

  describe('forceRefundAll after a transfer', () => {
    it('refuses to refund an order whose ticket has moved to another user', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));
      await activate(f.t, transferId);

      const adminId = await seedRootAdmin(f.t);

      // Activation cleared `orderId`, so the order now reads as holding zero of
      // the one ticket it sold. Refunding it in full would pay the seller back
      // for a seat the recipient is standing on.
      await expect(
        f.t
          .withIdentity({subject: adminId})
          .action(api.payments.refunds.forceRefundAll, {orderId: f.orderId}),
      ).rejects.toThrow(/incomplete/i);

      expect((await readTransfer(f.t, transferId))?.status).toBe('completed');
    });
  });

  describe('getMyPendingTransfers', () => {
    it("lists the sender's pending transfer with its undo deadline", async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      const transfer = await readTransfer(f.t, transferId);
      if (!transfer) throw new Error('transfer row missing');

      const pending = await asSender(f).query(
        api.tickets.transfers.getMyPendingTransfers,
        {},
      );
      expect(pending).toEqual([
        {
          transferId,
          ticketId: f.ticketId,
          eventId: f.eventId,
          eventTitle: 'Warehouse Party',
          recipientEmail,
          activateAt: transfer.activateAt,
        },
      ]);
    });

    it('drops a transfer once it is undone', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      const transferId = await initiate(f, recipientEmail);
      await asSender(f).mutation(api.tickets.transfers.undoTransfer, {
        transferId,
      });

      await expect(
        asSender(f).query(api.tickets.transfers.getMyPendingTransfers, {}),
      ).resolves.toEqual([]);
    });

    it('does not show another user the transfer', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      await initiate(f, recipientEmail);

      await expect(
        asRecipient(f).query(api.tickets.transfers.getMyPendingTransfers, {}),
      ).resolves.toEqual([]);
    });
  });

  describe('guards on other ticket operations', () => {
    it('refuses to check in a ticket that is being transferred', async () => {
      const f = await seedFixture();
      const recipientEmail = await emailOf(f.t, f.recipientId);

      await initiate(f, recipientEmail);
      const scannerId = await seedScanner(f);

      const result = await f.t
        .withIdentity({subject: scannerId})
        .mutation(api.events.check_in.checkIn, {ticketId: f.ticketId});

      expect(result.success).toBe(false);
      expect(result.message).toMatch(/being transferred/i);
      expect((await readTicket(f.t, f.ticketId))?.status).toBe('valid');
    });

    it('refuses to list a ticket that is being transferred', async () => {
      const f = await seedFixture({resaleEnabled: true});
      const recipientEmail = await emailOf(f.t, f.recipientId);

      await initiate(f, recipientEmail);

      await expect(
        asSender(f).mutation(api.resale.listings.listTicketForResale, {
          ticketId: f.ticketId,
        }),
      ).rejects.toThrow(/being transferred/i);
    });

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

      const transferId = await initiate(f, recipientEmail);
      vi.setSystemTime(new Date(AFTER_WINDOW));
      await activate(f.t, transferId);

      // Activation cleared `orderId`, so the recipient holds a ticket with no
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
