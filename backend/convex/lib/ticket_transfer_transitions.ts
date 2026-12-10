import type {TicketTransferStatus} from './validators/ticketing';
import {throwAppError} from './errors';

export type {TicketTransferStatus} from './validators/ticketing';

/**
 * How long a sender can undo a transfer.
 *
 * The ticket stays with the sender for this whole window, so the only thing to
 * undo is the `tickets.pendingTransferId` marker. Ten minutes is long enough to
 * catch a mistyped address and short enough that a sender will not leave a
 * ticket in limbo while they are on their way to the door.
 */
export const TICKET_TRANSFER_UNDO_WINDOW_MS = 10 * 60 * 1000;

/**
 * Legal ticket-transfer state transitions.
 *
 * ## Transition table
 *
 * | From      | To          | Trigger                                        |
 * | --------- | ----------- | ---------------------------------------------- |
 * | (insert)  | `pending`   | Sender starts a transfer                        |
 * | pending   | `completed` | `activateAt` passes with the ticket still valid |
 * | pending   | `reversed`  | Sender undoes it, or the ticket stops being valid before activation |
 * | completed | —           | Terminal                                        |
 * | reversed  | —           | Terminal                                        |
 *
 * `pending → reversed` covers two different situations on purpose. A sender
 * undoing their own transfer and a ticket that got refunded during the window
 * both mean "this transfer never happened", and both leave the ticket exactly
 * where it was.
 */
const LEGAL_TICKET_TRANSFER_TRANSITIONS: Readonly<
  Record<TicketTransferStatus, ReadonlySet<TicketTransferStatus>>
> = {
  pending: new Set<TicketTransferStatus>(['completed', 'reversed']),
  completed: new Set<TicketTransferStatus>(),
  reversed: new Set<TicketTransferStatus>(),
};

/**
 * Throw if `from → to` is not a permitted ticket-transfer status transition.
 */
export function assertValidTransferTransition(
  from: TicketTransferStatus,
  to: TicketTransferStatus,
): void {
  const allowed = LEGAL_TICKET_TRANSFER_TRANSITIONS[from];
  if (allowed.has(to)) return;

  throwAppError(
    'INVALID_STATE',
    `Illegal ticket transfer transition: ${from} → ${to}`,
  );
}

export function isPendingTicketTransferStatus(
  status: TicketTransferStatus,
): status is 'pending' {
  return status === 'pending';
}

/**
 * Returns the status literal for a brand-new transfer, so no raw `'pending'`
 * literal leaks into insert call sites.
 */
export function buildNewTransferStatusFields(): {status: 'pending'} {
  return {status: 'pending'};
}

export type TransferCompletionPatch = {
  status: 'completed';
  completedAt: number;
};

export function buildTransferCompletionPatch(args: {
  now: number;
}): TransferCompletionPatch {
  return {status: 'completed', completedAt: args.now};
}

export type TransferReversalPatch = {
  status: 'reversed';
  reversedAt: number;
};

export function buildTransferReversalPatch(args: {
  now: number;
}): TransferReversalPatch {
  return {status: 'reversed', reversedAt: args.now};
}
