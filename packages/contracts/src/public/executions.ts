// Shared execution-state taxonomy: the state vocabulary, schema and every derived classification set/predicate.
// Both platform-core policy and react-app display consume this module so state membership cannot drift per package.
import { z } from 'zod/v4'

export const executionStates = [
  'Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting',
  'Recovering', 'Unknown', 'NeedsAttention', 'Finalizing',
  'Cancelled', 'Interrupted', 'TimedOut', 'Failed', 'Succeeded',
] as const

export type ExecutionState = typeof executionStates[number]

export const executionStateSchema = z.enum(executionStates)
export const taskResultSchema = z.enum([
  'pending', 'awaiting_input', 'cancelled', 'interrupted', 'timed_out', 'execution_failed', 'delivery_failed', 'delivered',
])
export const runtimeOutcomeSchema = z.enum(['normal', 'failed', 'interrupted', 'unknown'])
export const failurePhaseSchema = z.enum(['preparation', 'execution', 'delivery', 'workspace'])
export type FailurePhase = z.output<typeof failurePhaseSchema>

// One classification row per task result, mirroring execution profiles so display and gating share one taxonomy.
interface TaskResultProfile {
  unfinished: boolean
  awaitingInput: boolean
  cancelled: boolean
  failed: boolean
  delivered: boolean
}
const taskResultProfiles = {
  pending: { unfinished: true, awaitingInput: false, cancelled: false, failed: false, delivered: false },
  awaiting_input: { unfinished: true, awaitingInput: true, cancelled: false, failed: false, delivered: false },
  cancelled: { unfinished: false, awaitingInput: false, cancelled: true, failed: false, delivered: false },
  interrupted: { unfinished: false, awaitingInput: false, cancelled: true, failed: false, delivered: false },
  timed_out: { unfinished: false, awaitingInput: false, cancelled: false, failed: true, delivered: false },
  execution_failed: { unfinished: false, awaitingInput: false, cancelled: false, failed: true, delivered: false },
  delivery_failed: { unfinished: false, awaitingInput: false, cancelled: false, failed: true, delivered: false },
  delivered: { unfinished: false, awaitingInput: false, cancelled: false, failed: false, delivered: true },
} as const satisfies Record<z.output<typeof taskResultSchema>, TaskResultProfile>

export type TaskResult = z.output<typeof taskResultSchema>
type TaskResultWithBooleanProfile<Key extends keyof TaskResultProfile> = {
  [Result in TaskResult]: (typeof taskResultProfiles)[Result][Key] extends true ? Result : never
}[TaskResult]
export type FailedTaskResult = TaskResultWithBooleanProfile<'failed'>
export type CancelledTaskResult = TaskResultWithBooleanProfile<'cancelled'>
export type UnfinishedTaskResult = TaskResultWithBooleanProfile<'unfinished'>

export function isTaskResult(result: string): result is TaskResult {
  return Object.hasOwn(taskResultProfiles, result)
}
export function isFailedTaskResult(result: string): result is FailedTaskResult {
  return isTaskResult(result) && taskResultProfiles[result].failed
}
export function isCancelledTaskResult(result: string): result is CancelledTaskResult {
  return isTaskResult(result) && taskResultProfiles[result].cancelled
}
export function isUnfinishedTaskResult(result: string): result is UnfinishedTaskResult {
  return isTaskResult(result) && taskResultProfiles[result].unfinished
}
export function isAwaitingInputTaskResult(result: string): boolean {
  return isTaskResult(result) && taskResultProfiles[result].awaitingInput
}
export function isDeliveredTaskResult(result: string): boolean {
  return isTaskResult(result) && taskResultProfiles[result].delivered
}

export const failedTaskResults: readonly FailedTaskResult[] = taskResultSchema.options.filter(isFailedTaskResult)
export const cancelledTaskResults: readonly CancelledTaskResult[] = taskResultSchema.options.filter(isCancelledTaskResult)
export const unfinishedTaskResults: readonly UnfinishedTaskResult[] = taskResultSchema.options.filter(isUnfinishedTaskResult)

// One classification row per state. Adding a state to executionStates fails type checking here until it is classified.
// Terminality is the complement of unsettled, and in-progress display is unsettled && !pendingConfirmation.
interface ExecutionStateProfile {
  unsettled: boolean
  live: boolean
  pendingConfirmation: boolean
  // Queued/Preparing have not started yet; the UI offers cancel-queued instead of stop-request for them.
  preStart: boolean
  // Problem states render as failure tone even before a terminal task result exists.
  problem: boolean
  stop: 'none' | 'confirmed' | 'not_applied'
  holdsSlot: boolean
  inspectable: boolean
  retryable: boolean
}

const executionStateProfiles = {
  Queued: {
    unsettled: true, live: false, pendingConfirmation: false, preStart: true, problem: false, stop: 'none',
    holdsSlot: false, inspectable: false, retryable: false,
  },
  Preparing: {
    unsettled: true, live: false, pendingConfirmation: false, preStart: true, problem: false, stop: 'none',
    holdsSlot: true, inspectable: false, retryable: false,
  },
  Starting: {
    unsettled: true, live: true, pendingConfirmation: false, preStart: false, problem: false, stop: 'none',
    holdsSlot: true, inspectable: true, retryable: false,
  },
  Running: {
    unsettled: true, live: true, pendingConfirmation: false, preStart: false, problem: false, stop: 'none',
    holdsSlot: true, inspectable: true, retryable: false,
  },
  WaitingApproval: {
    unsettled: true, live: false, pendingConfirmation: false, preStart: false, problem: false, stop: 'none',
    holdsSlot: true, inspectable: false, retryable: false,
  },
  Interrupting: {
    unsettled: true, live: false, pendingConfirmation: false, preStart: false, problem: false, stop: 'none',
    holdsSlot: true, inspectable: true, retryable: false,
  },
  Recovering: {
    unsettled: true, live: false, pendingConfirmation: false, preStart: false, problem: false, stop: 'none',
    holdsSlot: true, inspectable: true, retryable: false,
  },
  Unknown: {
    unsettled: true, live: false, pendingConfirmation: true, preStart: false, problem: true, stop: 'none',
    holdsSlot: true, inspectable: true, retryable: false,
  },
  NeedsAttention: {
    unsettled: true, live: false, pendingConfirmation: true, preStart: false, problem: true, stop: 'none',
    holdsSlot: true, inspectable: true, retryable: false,
  },
  Finalizing: {
    unsettled: true, live: false, pendingConfirmation: false, preStart: false, problem: false, stop: 'not_applied',
    holdsSlot: false, inspectable: false, retryable: false,
  },
  Cancelled: {
    unsettled: false, live: false, pendingConfirmation: false, preStart: false, problem: false, stop: 'confirmed',
    holdsSlot: false, inspectable: false, retryable: true,
  },
  Interrupted: {
    unsettled: false, live: false, pendingConfirmation: false, preStart: false, problem: false, stop: 'confirmed',
    holdsSlot: false, inspectable: false, retryable: true,
  },
  TimedOut: {
    unsettled: false, live: false, pendingConfirmation: false, preStart: false, problem: true, stop: 'confirmed',
    holdsSlot: false, inspectable: false, retryable: true,
  },
  Failed: {
    unsettled: false, live: false, pendingConfirmation: false, preStart: false, problem: true, stop: 'not_applied',
    holdsSlot: false, inspectable: false, retryable: true,
  },
  Succeeded: {
    unsettled: false, live: false, pendingConfirmation: false, preStart: false, problem: false, stop: 'not_applied',
    holdsSlot: false, inspectable: false, retryable: false,
  },
} as const satisfies Record<ExecutionState, ExecutionStateProfile>

type BooleanProfileKey = 'unsettled' | 'live' | 'pendingConfirmation' | 'preStart' | 'problem' | 'holdsSlot' | 'inspectable' | 'retryable'
type StateWithBooleanProfile<Key extends BooleanProfileKey> = {
  [State in ExecutionState]: (typeof executionStateProfiles)[State][Key] extends true ? State : never
}[ExecutionState]
type StateWithStopProfile<Value extends ExecutionStateProfile['stop']> = {
  [State in ExecutionState]: (typeof executionStateProfiles)[State]['stop'] extends Value ? State : never
}[ExecutionState]

export type UnsettledExecutionState = StateWithBooleanProfile<'unsettled'>
export type LiveExecutionState = StateWithBooleanProfile<'live'>
export type PendingConfirmationState = StateWithBooleanProfile<'pendingConfirmation'>
export type TerminalExecutionState = Exclude<ExecutionState, UnsettledExecutionState>
export type StopConfirmedExecutionState = StateWithStopProfile<'confirmed'>
export type StopNotAppliedExecutionState = StateWithStopProfile<'not_applied'>
export type SlotHoldingState = StateWithBooleanProfile<'holdsSlot'>
export type InspectableExecutionState = StateWithBooleanProfile<'inspectable'>
export type RetryableExecutionState = StateWithBooleanProfile<'retryable'>
export type InProgressExecutionState = Exclude<UnsettledExecutionState, PendingConfirmationState>
export type PreStartExecutionState = StateWithBooleanProfile<'preStart'>
export type ProblemExecutionState = StateWithBooleanProfile<'problem'>

export function isExecutionState(state: string): state is ExecutionState {
  return (executionStates as readonly string[]).includes(state)
}

export function isUnsettledExecutionState(state: string): state is UnsettledExecutionState {
  return isExecutionState(state) && executionStateProfiles[state].unsettled
}

export function isLiveExecutionState(state: string): state is LiveExecutionState {
  return isExecutionState(state) && executionStateProfiles[state].live
}

export function isPendingConfirmationState(state: string): state is PendingConfirmationState {
  return isExecutionState(state) && executionStateProfiles[state].pendingConfirmation
}

export function isTerminalExecutionState(state: string): state is TerminalExecutionState {
  return isExecutionState(state) && !executionStateProfiles[state].unsettled
}

export function isStopConfirmedExecutionState(state: string): state is StopConfirmedExecutionState {
  return isExecutionState(state) && executionStateProfiles[state].stop === 'confirmed'
}

export function isStopNotAppliedExecutionState(state: string): state is StopNotAppliedExecutionState {
  return isExecutionState(state) && executionStateProfiles[state].stop === 'not_applied'
}

export function holdsSlots(state: string): state is SlotHoldingState {
  return isExecutionState(state) && executionStateProfiles[state].holdsSlot
}

export function isInspectableExecutionState(state: string): state is InspectableExecutionState {
  return isExecutionState(state) && executionStateProfiles[state].inspectable
}

export function isRetryableExecutionState(state: string): state is RetryableExecutionState {
  return isExecutionState(state) && executionStateProfiles[state].retryable
}

// Display-only: a turn is progressing while its execution is unsettled and not awaiting human confirmation.
// Action gating must read host-provided action_blockers, never this set.
export function isInProgressExecutionState(state: string): state is InProgressExecutionState {
  return isUnsettledExecutionState(state) && !isPendingConfirmationState(state)
}

export function isPreStartExecutionState(state: string): state is PreStartExecutionState {
  return isExecutionState(state) && executionStateProfiles[state].preStart
}

export function isProblemExecutionState(state: string): state is ProblemExecutionState {
  return isExecutionState(state) && executionStateProfiles[state].problem
}

export const unsettledExecutionStates: readonly UnsettledExecutionState[] = executionStates.filter(isUnsettledExecutionState)
export const liveExecutionStates: readonly LiveExecutionState[] = executionStates.filter(isLiveExecutionState)
export const pendingConfirmationStates: readonly PendingConfirmationState[] = executionStates.filter(isPendingConfirmationState)
export const terminalExecutionStates: readonly TerminalExecutionState[] = executionStates.filter(isTerminalExecutionState)
export const stopConfirmedExecutionStates: readonly StopConfirmedExecutionState[] = executionStates.filter(isStopConfirmedExecutionState)
export const stopNotAppliedExecutionStates: readonly StopNotAppliedExecutionState[] = executionStates.filter(isStopNotAppliedExecutionState)
export const slotHoldingStates: readonly SlotHoldingState[] = executionStates.filter(holdsSlots)
export const inspectableExecutionStates: readonly InspectableExecutionState[] = executionStates.filter(isInspectableExecutionState)
export const retryableExecutionStates: readonly RetryableExecutionState[] = executionStates.filter(isRetryableExecutionState)
export const inProgressExecutionStates: readonly InProgressExecutionState[] = executionStates.filter(isInProgressExecutionState)
export const preStartExecutionStates: readonly PreStartExecutionState[] = executionStates.filter(isPreStartExecutionState)
export const problemExecutionStates: readonly ProblemExecutionState[] = executionStates.filter(isProblemExecutionState)
