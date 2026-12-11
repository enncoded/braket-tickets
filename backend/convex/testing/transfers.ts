import {v} from 'convex/values';
import {internal} from '../_generated/api';
import {throwNotFound} from '../lib/errors';
import {testingMutation, testingQuery} from './wrappers';

const activationOutcomeValidator = v.object({
  outcome: v.union(
    v.literal('completed'),
    v.literal('reversed'),
    v.literal('skipped'),
  ),
});

/**
 * Makes a pending transfer due right now and runs the real activation.
 *
 * E2E tests cannot wait out the ten-minute undo window, and the activation is
 * an internal mutation they cannot call directly. This helper moves `activateAt`
 * into the past and then calls the production `activateTransfer`, so the test
 * still exercises the real state machine, ownership patch, token rotation and
 * recipient email scheduling.
 *
 * PROTECTED: Only callable when IS_TEST is set or under the vitest runtime.
 */
export const forceActivateTransfer = testingMutation({
  args: {transferId: v.id('ticket_transfers')},
  returns: activationOutcomeValidator,
  handler: async (ctx, args) => {
    const transfer = await ctx.db.get('ticket_transfers', args.transferId);
    if (!transfer) throwNotFound('Transfer');

    /* eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test helper: moves a pending transfer's activateAt into the past so the test can run activation without waiting out the undo window. */
    await ctx.db.patch('ticket_transfers', args.transferId, {
      activateAt: Date.now() - 1,
    });

    return await ctx.runMutation(internal.tickets.transfers.activateTransfer, {
      transferId: args.transferId,
    });
  },
});

/**
 * The pending transfer for a ticket, resolved for E2E setup.
 *
 * The sender's UI exposes the banner but not the transfer id, and the test
 * needs one to force activation. Reads only.
 *
 * PROTECTED: Only callable when IS_TEST is set or under the vitest runtime.
 */
export const getPendingTransferIdForTicket = testingQuery({
  args: {ticketId: v.id('tickets')},
  returns: v.union(v.id('ticket_transfers'), v.null()),
  handler: async (ctx, args) => {
    const transfers = await ctx.db
      .query('ticket_transfers')
      .withIndex('by_ticket', (q) => q.eq('ticketId', args.ticketId))
      .take(20);
    const pending = transfers.find((transfer) => transfer.status === 'pending');
    return pending?._id ?? null;
  },
});

/**
 * The opaque scan token stored on a ticket, for E2E QR-decoding assertions.
 *
 * The on-screen QR is `TICKET:<token>`; the test decodes that payload and
 * compares it against this value so it can prove the rendered QR carries the
 * ticket's token rather than just any token-shaped string.
 *
 * PROTECTED: Only callable when IS_TEST is set or under the vitest runtime.
 */
export const getTicketScanTokenForTest = testingQuery({
  args: {ticketId: v.id('tickets')},
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const ticket = await ctx.db.get('tickets', args.ticketId);
    return ticket?.qrCode ?? null;
  },
});
