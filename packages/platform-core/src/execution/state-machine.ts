// Execution state machine: single source of truth for execution states, legal transitions,
// terminal/capacity predicates and transition event mapping.
export const executionStates = [
  'Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting',
  'Recovering', 'Unknown', 'NeedsAttention', 'Finalizing',
  'Cancelled', 'Interrupted', 'TimedOut', 'Failed', 'Succeeded',
] as const

export type ExecutionState = typeof executionStates[number]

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

// States where a stop request is confirmed to have taken effect.
export const stopConfirmedExecutionStates = ['Cancelled', 'Interrupted', 'TimedOut'] as const

// States where the execution already ended or entered delivery, so a stop request no longer applies.
export const stopNotAppliedExecutionStates = ['Finalizing', 'Succeeded', 'Failed'] as const

export type StopConfirmedExecutionState = typeof stopConfirmedExecutionStates[number]
export type StopNotAppliedExecutionState = typeof stopNotAppliedExecutionStates[number]

// States that still occupy runtime capacity. WaitingApproval keeps slots, and Unknown /
// NeedsAttention keep slots until confirmed cleanup or a terminal transition (EX-013).
export const slotHoldingStates = [
  'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Unknown', 'NeedsAttention',
] as const

export type SlotHoldingState = typeof slotHoldingStates[number]

// States where the host may inspect or reconcile a live worker execution.
export const inspectableExecutionStates = [
  'Starting', 'Running', 'Interrupting', 'Recovering', 'Unknown', 'NeedsAttention',
] as const

export type InspectableExecutionState = typeof inspectableExecutionStates[number]

const unsettledSet = new Set<string>(unsettledExecutionStates)
const pendingConfirmationSet = new Set<string>(pendingConfirmationStates)
const terminalSet = new Set<string>(terminalExecutionStates)
const stopConfirmedSet = new Set<string>(stopConfirmedExecutionStates)
const stopNotAppliedSet = new Set<string>(stopNotAppliedExecutionStates)
const slotHoldingSet = new Set<string>(slotHoldingStates)
const inspectableSet = new Set<string>(inspectableExecutionStates)

export function isExecutionState(state: string): state is ExecutionState {
  return (executionStates as readonly string[]).includes(state)
}

export function isUnsettledExecutionState(state: string): state is UnsettledExecutionState {
  return unsettledSet.has(state)
}

export function isPendingConfirmationState(state: string): state is PendingConfirmationState {
  return pendingConfirmationSet.has(state)
}

export function isTerminalExecutionState(state: string): state is TerminalExecutionState {
  return terminalSet.has(state)
}

export function isStopConfirmedExecutionState(state: string): state is StopConfirmedExecutionState {
  return stopConfirmedSet.has(state)
}

export function isStopNotAppliedExecutionState(state: string): state is StopNotAppliedExecutionState {
  return stopNotAppliedSet.has(state)
}

export function holdsSlots(state: string): state is SlotHoldingState {
  return slotHoldingSet.has(state)
}

export function isInspectableExecutionState(state: string): state is InspectableExecutionState {
  return inspectableSet.has(state)
}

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
