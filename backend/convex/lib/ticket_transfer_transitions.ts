/**
 * Fields every newly completed transfer record carries.
 *
 * Transfers are immediate: the confirm mutation moves the ticket and writes the
 * history row in one transaction, so a new row is born `completed`. The
 * `pending`/`reversed` vocabulary survives only for rows written by the retired
 * undo-window flow.
 */
export function buildCompletedTransferFields(now: number): {
  status: 'completed';
  completedAt: number;
} {
  return {status: 'completed', completedAt: now};
}
