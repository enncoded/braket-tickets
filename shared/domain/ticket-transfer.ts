/**
 * The warning a sender must see before an irreversible transfer.
 *
 * Shared so the dialog copy, its tests and any future surface cannot drift into
 * softer wording. A transfer has no undo window: the ticket moves the moment the
 * sender confirms.
 */
export const TICKET_TRANSFER_IRREVERSIBLE_COPY = 'You cannot undo this!';
