// Unknown execution reconciliation: marks an execution and its unsettled turn workspace unknown together.
import type { LocalTransaction } from '../dependencies.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { transitionExecution } from './transition.js'
import { isSettledTurnWorkspaceStatus } from './turn-workspace-repo.js'

/** Marks a turn workspace unknown unless it already reached a settled or unknown state. */
export function markTurnWorkspaceUnknown(
  tx: LocalTransaction, executionId: string, code: string, now: number,
): void {
  const workspace = tx.turnWorkspaces.find(executionId)
  if (!workspace || isSettledTurnWorkspaceStatus(workspace.status) || workspace.status === 'unknown') return
  tx.turnWorkspaces.update(executionId, {
    status: 'unknown', errorCode: code, updatedAt: now, settledAt: null,
  })
}

/**
 * Transitions an execution to Unknown when the caller still holds the current revision, and marks
 * its turn workspace unknown in the same transaction. Returns false when another writer won.
 */
export function markExecutionUnknown(
  tx: LocalTransaction, row: TaskRecord, input: { code: string; now: number; eventId: string },
): boolean {
  const current = tx.tasks.execution(row.execution.id)
  if (!current || current.execution.revision !== row.execution.revision || current.execution.state === 'Unknown') {
    return false
  }
  transitionExecution(tx, current, {
    state: 'Unknown', errorCode: input.code, now: input.now, eventId: input.eventId,
  })
  markTurnWorkspaceUnknown(tx, current.execution.id, input.code, input.now)
  return true
}
