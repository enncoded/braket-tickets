import {v} from 'convex/values';
import {testingQuery} from './wrappers';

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
