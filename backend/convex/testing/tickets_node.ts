'use node';

import {v} from 'convex/values';
import {internal} from '../_generated/api';
import {throwNotFound} from '../lib/errors';
// eslint-disable-next-line @convex-dev/import-wrong-runtime -- importer is 'use node'; plugin heuristic misses that. Same pattern as tickets/actions.ts.
import {buildTicketPdfData} from '../lib/ticket_pdf';
// eslint-disable-next-line @convex-dev/import-wrong-runtime -- importer is 'use node'; plugin heuristic misses that. Same pattern as tickets/actions.ts.
import {createTicketPdf} from '../lib/ticket_template';
import {testingAction} from './wrappers';

/**
 * Renders one ticket's PDF with the same builder the transfer email uses.
 *
 * The E2E payload dump needs the exact bytes and QR payload that go out with a
 * transferred ticket. `testEmails` records attachment metadata only, not the
 * bytes, so this returns the data URL for the spec to write to disk.
 *
 * PROTECTED: Only callable when IS_TEST is set or under the vitest runtime.
 */
export const getTicketPdfBase64 = testingAction({
  args: {ticketId: v.id('tickets')},
  returns: v.string(),
  handler: async (ctx, args) => {
    const ticket = await ctx.runQuery(internal.tickets.public.getByIdInternal, {
      id: args.ticketId,
    });
    if (!ticket) throwNotFound('Ticket');

    const event = await ctx.runQuery(internal.events.management.getInternal, {
      id: ticket.eventId,
    });
    if (!event) throwNotFound('Event');

    const [organizer, owner] = await Promise.all([
      ctx.runQuery(internal.communities.profile.getInternal, {
        id: event.organizerId,
      }),
      ticket.userId
        ? ctx.runQuery(internal.users.profile.getInternal, {
            id: ticket.userId,
          })
        : Promise.resolve(null),
    ]);

    const {pdfData} = await buildTicketPdfData({
      event,
      ticket,
      attendeeName: owner?.name ?? owner?.email ?? 'Attendee',
      promoterName: organizer?.name ?? 'BRAKET',
    });

    return await createTicketPdf(pdfData);
  },
});
