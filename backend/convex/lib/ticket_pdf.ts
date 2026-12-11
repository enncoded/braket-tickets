// 'use node' mirrors lib/ticket_template.tsx: the QR encoder and the ticket PDF
// template are Node-only. Every importer must also be 'use node'.
'use node';

import * as QRCode from 'qrcode';
import type {Doc, Id} from '../_generated/dataModel';
import {eventStartInstantMs} from '@shared/event-time';
import {ticketQrPayload} from '@shared/domain/ticket-qr';
import {throwAppError} from './errors';
// eslint-disable-next-line @convex-dev/import-wrong-runtime -- importer is 'use node'; plugin heuristic misses that. Same pattern as tickets/actions.ts.
import type {TicketPdfData} from './ticket_template';

export type TicketPdfEvent = Pick<Doc<'events'>, 'date' | 'title' | 'location'>;
export type TicketPdfTicket = Pick<Doc<'tickets'>, '_id' | 'qrCode'>;

/**
 * Renders the QR image and the PDF data for one ticket. Shared by the purchase,
 * resale and transfer emails so every printable ticket carries the same payload.
 */
export async function buildTicketPdfData(args: {
  event: TicketPdfEvent;
  ticket: TicketPdfTicket;
  attendeeName: string;
  promoterName: string;
}): Promise<{pdfData: TicketPdfData; qrCodeDataUrl: string}> {
  const qrCodeDataUrl = await QRCode.toDataURL(
    ticketQrPayload(args.ticket._id, args.ticket.qrCode),
    {
      margin: 1,
      color: {dark: '#000000', light: '#FFFFFF'},
    },
  );

  return {
    qrCodeDataUrl,
    pdfData: {
      eventTitle: args.event.title,
      promoterName: args.promoterName,
      attendeeName: args.attendeeName,
      eventDate: requireEventStartInstantMs(args.event.date),
      ticketId: args.ticket._id,
      qrCodeDataUrl,
      ...(args.event.location ? {location: args.event.location} : {}),
    },
  };
}

function requireEventStartInstantMs(eventDate: string): number {
  const startsAtMs = eventStartInstantMs(eventDate);
  if (startsAtMs === null) {
    throwAppError('INVALID_EVENT_DATE', 'Event has an invalid date');
  }
  return startsAtMs;
}

export async function buildOrderTicketPdfArtifacts(args: {
  event: TicketPdfEvent;
  tickets: TicketPdfTicket[];
  attendeeName: string;
  promoterName: string;
}): Promise<
  Array<{
    pdfData: TicketPdfData;
    qrCodeDataUrl: string;
    ticketId: Id<'tickets'>;
  }>
> {
  return await Promise.all(
    args.tickets.map(async (ticket) => {
      const artifact = await buildTicketPdfData({
        event: args.event,
        ticket,
        attendeeName: args.attendeeName,
        promoterName: args.promoterName,
      });
      return {...artifact, ticketId: ticket._id};
    }),
  );
}
