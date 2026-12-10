export const TICKET_TRANSFER_STATUSES = [
  'pending',
  'completed',
  'reversed',
] as const;
export type TicketTransferStatus = (typeof TICKET_TRANSFER_STATUSES)[number];
