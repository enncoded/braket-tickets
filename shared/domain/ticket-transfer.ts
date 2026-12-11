/**
 * How long a sender can undo a ticket transfer, shared by the backend state
 * machine and the frontend copy so the two cannot drift.
 *
 * The ticket stays with the sender for this whole window, so the only thing to
 * undo is the `tickets.pendingTransferId` marker. Ten minutes is long enough to
 * catch a mistyped address and short enough that a sender will not leave a
 * ticket in limbo while they are on their way to the door.
 */
export const TICKET_TRANSFER_UNDO_WINDOW_MS = 10 * 60 * 1000;

/** Whole minutes in the undo window, for copy such as "stays yours for N minutes". */
export function ticketTransferUndoWindowMinutes(): number {
  return Math.round(TICKET_TRANSFER_UNDO_WINDOW_MS / 60_000);
}
