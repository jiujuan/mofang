// Task state policy: continuation blockers, cancellation decisions and allowed actions.
import type { TaskRecord } from './task-repo.js'

// A turn is unsettled while its execution can still change the task outcome or needs reconciliation.
export const unsettledExecutionStates = [
  'Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting',
  'Recovering', 'Unknown', 'NeedsAttention', 'Finalizing',
] as const

// EX-015: these states need a human confirmation before another turn may start.
export const pendingConfirmationStates = ['Unknown', 'NeedsAttention'] as const

export const terminalExecutionStates = ['Cancelled', 'Interrupted', 'TimedOut', 'Failed', 'Succeeded'] as const

export type UnsettledExecutionState = typeof unsettledExecutionStates[number]
export type PendingConfirmationState = typeof pendingConfirmationStates[number]
export type TerminalExecutionState = typeof terminalExecutionStates[number]
export type ContinuationBlocker = 'pending_confirmation' | 'unsettled'
export type CancelDecision = 'cancel_before_send' | 'interrupt' | 'already_stopped' | 'unsupported'

export function isUnsettledExecutionState(state: string): state is UnsettledExecutionState {
  return (unsettledExecutionStates as readonly string[]).includes(state)
}

export function isPendingConfirmationState(state: string): state is PendingConfirmationState {
  return (pendingConfirmationStates as readonly string[]).includes(state)
}

export function isTerminalExecutionState(state: string): state is TerminalExecutionState {
  return (terminalExecutionStates as readonly string[]).includes(state)
}

export function continuationBlocker(row: Pick<TaskRecord, 'execution'>): ContinuationBlocker | undefined {
  if (isPendingConfirmationState(row.execution.state)) return 'pending_confirmation'
  if (isUnsettledExecutionState(row.execution.state)) return 'unsettled'
  return undefined
}

// Only a settled previous turn can be followed by a new turn.
export function canContinue(row: Pick<TaskRecord, 'execution'>): boolean {
  return continuationBlocker(row) === undefined && isTerminalExecutionState(row.execution.state)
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
  if (isPendingConfirmationState(row.execution.state)) return ['inspect', 'review']
  return []
}
