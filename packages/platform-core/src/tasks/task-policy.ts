// Task state policy: continuation blockers, cancellation decisions and allowed actions.
import type { TaskRecord } from './task-repo.js'
import {
  isPendingConfirmationState, isTerminalExecutionState, isUnsettledExecutionState,
} from '../execution/state-machine.js'

export {
  unsettledExecutionStates, pendingConfirmationStates, terminalExecutionStates, isUnsettledExecutionState,
  isPendingConfirmationState, isTerminalExecutionState,
  type UnsettledExecutionState, type PendingConfirmationState, type TerminalExecutionState,
} from '../execution/state-machine.js'

export type ContinuationBlocker = 'pending_confirmation' | 'unsettled'
// Succeeded is reported as delivered so the page can explain why rerun is unavailable.
export type RetryBlocker = 'pending_confirmation' | 'unsettled' | 'delivered' | 'not_retryable'
export type CancelDecision = 'cancel_before_send' | 'interrupt' | 'already_stopped' | 'unsupported'

// Display-only blockers derived from the same predicates as command authorization. The page consumes these codes
// verbatim; it never re-derives policy from execution_state.
export interface ActionBlockers {
  continue?: ContinuationBlocker
  retry?: RetryBlocker
}

// Only settled attempts that ended without a deliverable outcome may be rerun in the same turn.
export const retryableExecutionStates = ['Cancelled', 'Interrupted', 'TimedOut', 'Failed'] as const
export type RetryableExecutionState = typeof retryableExecutionStates[number]
const retryableSet = new Set<string>(retryableExecutionStates)

export function continuationBlockerForState(state: string): ContinuationBlocker | undefined {
  if (isPendingConfirmationState(state)) return 'pending_confirmation'
  if (isUnsettledExecutionState(state)) return 'unsettled'
  return undefined
}

export function continuationBlocker(row: Pick<TaskRecord, 'execution'>): ContinuationBlocker | undefined {
  return continuationBlockerForState(row.execution.state)
}

// Only a settled previous turn can be followed by a new turn.
export function canContinue(row: Pick<TaskRecord, 'execution'>): boolean {
  return continuationBlocker(row) === undefined && isTerminalExecutionState(row.execution.state)
}

// Retry is judged separately from continuation: Unknown / NeedsAttention still need confirmation,
// Succeeded already delivered, and only the four stopped or failed terminal states can rerun.
export function retryBlockerForState(state: string): RetryBlocker | undefined {
  if (isPendingConfirmationState(state)) return 'pending_confirmation'
  if (isUnsettledExecutionState(state)) return 'unsettled'
  if (state === 'Succeeded') return 'delivered'
  return retryableSet.has(state) ? undefined : 'not_retryable'
}

export function retryBlocker(row: Pick<TaskRecord, 'execution'>): RetryBlocker | undefined {
  return retryBlockerForState(row.execution.state)
}

// One shared source for the action blockers exposed on receipts and task views.
export function actionBlockersForState(state: string): ActionBlockers {
  const blockers: ActionBlockers = {}
  const continuation = continuationBlockerForState(state)
  const retry = retryBlockerForState(state)
  if (continuation) blockers.continue = continuation
  if (retry) blockers.retry = retry
  return blockers
}

export function canRetry(row: Pick<TaskRecord, 'execution'>): boolean {
  return retryBlocker(row) === undefined
}

export function canCancelBeforeSend(row: Pick<TaskRecord, 'execution' | 'start'>): boolean {
  return (row.execution.state === 'Queued' && row.start.phase === 'pending') ||
    (row.execution.state === 'Preparing' && row.start.phase === 'claimed')
}

export function canRequestCancel(row: Pick<TaskRecord, 'execution' | 'start'>): boolean {
  return canCancelBeforeSend(row) || row.execution.state === 'Starting' || row.execution.state === 'Running'
}

export function cancelDecision(row: Pick<TaskRecord, 'execution' | 'start'>): CancelDecision {
  if (canCancelBeforeSend(row)) return 'cancel_before_send'
  if (row.execution.state === 'Starting' || row.execution.state === 'Running') return 'interrupt'
  if (['Cancelled', 'Interrupting', 'Interrupted', 'TimedOut'].includes(row.execution.state)) return 'already_stopped'
  return 'unsupported'
}

// Unknown and NeedsAttention expose both evidence inspection and an evidence-backed review entry.
export function allowedTaskActions(row: Pick<TaskRecord, 'execution' | 'start'>): string[] {
  if (canRequestCancel(row)) return ['cancel']
  if (canRetry(row)) return ['retry']
  if (isPendingConfirmationState(row.execution.state)) return ['inspect', 'review']
  return []
}
