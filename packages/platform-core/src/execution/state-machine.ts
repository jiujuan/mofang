// Execution state machine: re-exports the shared state taxonomy, and owns legal transitions and transition events.
import { isExecutionState, unsettledExecutionStates, type ExecutionState } from '@mofang/contracts/public'

export {
  executionStates, unsettledExecutionStates, liveExecutionStates, pendingConfirmationStates, terminalExecutionStates,
  stopConfirmedExecutionStates, stopNotAppliedExecutionStates, slotHoldingStates,
  inspectableExecutionStates, retryableExecutionStates, inProgressExecutionStates,
  isExecutionState, isUnsettledExecutionState, isLiveExecutionState, isPendingConfirmationState, isTerminalExecutionState,
  isStopConfirmedExecutionState, isStopNotAppliedExecutionState, holdsSlots,
  isInspectableExecutionState, isRetryableExecutionState, isInProgressExecutionState,
  type ExecutionState, type UnsettledExecutionState, type LiveExecutionState, type PendingConfirmationState,
  type TerminalExecutionState, type StopConfirmedExecutionState, type StopNotAppliedExecutionState,
  type SlotHoldingState, type InspectableExecutionState, type RetryableExecutionState,
  type InProgressExecutionState,
} from '@mofang/contracts/public'

// Occupying states are unsettled executions other than Queued: they hold leases and block retry/scheduling.
export const occupiedExecutionStates: readonly ExecutionState[] =
  unsettledExecutionStates.filter(state => state !== 'Queued')

const dispatchedOrigins = ['Starting', 'Running', 'Interrupting', 'Recovering', 'NeedsAttention', 'Unknown'] as const

// Legal origins per target state. The record is exhaustive so adding a state fails type checking
// until its transitions are declared; unreachable targets keep an explicit empty list.
export const transitionOrigins: Record<ExecutionState, readonly ExecutionState[]> = {
  Queued: ['Preparing'],
  Preparing: ['Queued'],
  Starting: ['Preparing'],
  Running: ['Starting', 'Recovering', 'Unknown', 'NeedsAttention'],
  WaitingApproval: [],
  Interrupting: ['Starting', 'Running'],
  Recovering: [],
  Unknown: ['Starting', 'Running', 'Interrupting', 'Recovering', 'NeedsAttention'],
  NeedsAttention: [],
  Finalizing: dispatchedOrigins,
  Cancelled: ['Queued', 'Preparing', 'Unknown', 'NeedsAttention'],
  Interrupted: dispatchedOrigins,
  TimedOut: dispatchedOrigins,
  Failed: ['Preparing', 'Finalizing', ...dispatchedOrigins],
  Succeeded: ['Finalizing'],
}

export function canTransitionExecution(from: string, to: string): boolean {
  if (!isExecutionState(to)) return false
  return (transitionOrigins[to] as readonly string[]).includes(from)
}

export interface ExecutionTransitionEvent {
  eventType: 'execution.state_changed' | 'runtime.finished' | 'delivery.updated'
  source: 'platform' | 'adapter' | 'collector'
}

// Maps a target state to the session event written in the same transaction as the transition.
// Event payload details stay with the caller because they depend on transition evidence.
export function executionTransitionEvent(state: ExecutionState): ExecutionTransitionEvent {
  if (state === 'Finalizing') return { eventType: 'runtime.finished', source: 'adapter' }
  if (state === 'Succeeded') return { eventType: 'delivery.updated', source: 'collector' }
  return { eventType: 'execution.state_changed', source: 'platform' }
}
