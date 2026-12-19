// Execution state transition rules: validates transitions and derives every row written in the same transaction.
import type { RuntimeEvidence } from '@mofang/contracts/internal'
import type { TaskReceipt } from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import type { NewEventRecord } from '../events/event-repo.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { runtimeOutcomeForExecution, taskResultForExecution } from '../tasks/task.js'
import { canTransitionExecution, executionTransitionEvent, holdsSlots } from './state-machine.js'

export type TaskTransition = { eventId: string; now: number } & (
  { state: 'Preparing' } |
  { state: 'Starting'; generation: string; timeoutMs: number } |
  { state: 'Queued'; snapshot?: { id: string; digest: string; contentJson: string } } |
  { state: 'Cancelled' } |
  { state: 'Running' } |
  { state: 'Interrupting'; commandId: string; reason: 'user_request' | 'timeout' | 'shutdown' } |
  { state: 'Unknown'; errorCode: string } |
  { state: 'Interrupted' | 'TimedOut' } |
  { state: 'Finalizing'; evidence: Omit<Extract<RuntimeEvidence, { outcome: 'normal' }>, 'candidate_text'> } |
  { state: 'Succeeded'; item: TaskReceipt['delivery_items'][number]; artifactId: string } |
  { state: 'Failed'; errorCode: string; phase?: 'preparation' | 'execution' | 'delivery' | 'workspace' }
)

const commandPhase = { Queued: 'pending', Preparing: 'claimed', Starting: 'sending', Cancelled: 'voided' } as const

export interface ExecutionTransitionPlan {
  executionId: string
  taskId: string
  turnId: string
  sessionId: string
  attemptNo: number
  now: number
  expected: {
    executionRevision: number
    executionState: string
    taskRevision: number
    sessionLastSequence: number
  }
  execution: {
    state: string
    revision: number
    finishedAt: number | null
    runtimeOutcome: string | null
    failurePhase: string | null
    errorCode: string | null
    deadlineAt?: number
    startedAt?: number
    stopRequestedAt?: number
    stopReason?: string
    runtimeEndedAt?: number
  }
  startCommand?: {
    id: string
    expectedPhase: string
    phase: string
    revision: number
    generation: string | null
    sentAt: number | null
  }
  interruptCommand?: {
    id: string
    executionId: string
    kind: 'interrupt'
    dedupeKey: 'stop'
    revision: number
    payloadJson: string
    createdAt: number
  }
  task: { revision: number; result: TaskReceipt['task_result']; updatedAt: number }
  turnStatus: TaskReceipt['task_result']
  session: { lastSequence: number }
  releaseLease: boolean
  environmentSnapshot?: {
    id: string
    executionId: string
    kind: 'environment'
    sequence: number
    contentJson: string
    digest: string
    capturedAt: number
  }
  event: NewEventRecord
}

export function planExecutionTransition(current: TaskRecord, change: TaskTransition): ExecutionTransitionPlan {
  const { task, execution, session, start } = current
  const { state, now, eventId } = change
  if (!canTransitionExecution(execution.state, state)) throw new Error('Invalid execution transition')
  const revision = task.revision + 1
  const executionRevision = execution.revision + 1
  const sequence = session.lastSequence + 1
  const failurePhase = state === 'Failed' ? change.phase ?? 'preparation' : null
  const result = taskResultForExecution(state, failurePhase)
  const outcome = runtimeOutcomeForExecution(state, failurePhase)
  const executionWrite: ExecutionTransitionPlan['execution'] = {
    state, revision: executionRevision, finishedAt: result !== 'pending' ? now : null, runtimeOutcome: outcome,
    failurePhase, errorCode: state === 'Failed' || state === 'Unknown' ? change.errorCode : null,
    ...(change.state === 'Starting' ? { deadlineAt: now + change.timeoutMs } : {}),
    ...(change.state === 'Running' ? { startedAt: execution.startedAt ?? now } : {}),
    ...(change.state === 'Interrupting' ? { stopRequestedAt: now, stopReason: change.reason } : {}),
    ...(change.state === 'Finalizing' || (outcome && result !== 'pending')
      ? { runtimeEndedAt: execution.runtimeEndedAt ?? now } : {}),
  }
  const startCommand: ExecutionTransitionPlan['startCommand'] =
    state in commandPhase || failurePhase === 'preparation' && start.generation === null
      ? {
        id: start.id, expectedPhase: start.phase,
        phase: state === 'Failed' ? 'voided' : commandPhase[state as keyof typeof commandPhase],
        revision: executionRevision,
        generation: change.state === 'Starting' ? change.generation : null,
        sentAt: change.state === 'Starting' ? now : null,
      }
      : undefined
  const interruptCommand: ExecutionTransitionPlan['interruptCommand'] = change.state === 'Interrupting'
    ? {
      id: change.commandId, executionId: execution.id, kind: 'interrupt', dedupeKey: 'stop',
      revision: executionRevision, payloadJson: JSON.stringify({ reason: change.reason }), createdAt: now,
    }
    : undefined
  const transitionEvent = executionTransitionEvent(state)
  const payloadJson = JSON.stringify(change.state === 'Finalizing'
    ? { outcome: change.evidence.outcome }
    : change.state === 'Succeeded'
      ? { item: change.item, artifact_ids: [change.artifactId] }
      : { execution_state: state, task_result: result })
  return {
    executionId: execution.id, taskId: task.id, turnId: execution.turnId, sessionId: session.id,
    attemptNo: execution.attemptNo, now,
    expected: {
      executionRevision: execution.revision, executionState: execution.state,
      taskRevision: task.revision, sessionLastSequence: session.lastSequence,
    },
    execution: executionWrite,
    ...(startCommand ? { startCommand } : {}),
    ...(interruptCommand ? { interruptCommand } : {}),
    task: { revision, result, updatedAt: now },
    turnStatus: result,
    session: { lastSequence: sequence },
    releaseLease: !holdsSlots(state),
    ...(change.state === 'Queued' && change.snapshot
      ? {
        environmentSnapshot: {
          ...change.snapshot, executionId: execution.id, kind: 'environment' as const,
          sequence, capturedAt: now,
        },
      }
      : {}),
    event: {
      id: eventId, sessionId: session.id, executionId: execution.id, turnId: execution.turnId,
      attemptNo: execution.attemptNo, sequence, taskRevision: revision, eventVersion: 1,
      eventType: transitionEvent.eventType, source: transitionEvent.source, sourceKey: eventId,
      payloadJson, occurredAt: now, receivedAt: now,
    },
  }
}

export function transitionExecution(tx: LocalTransaction, current: TaskRecord, change: TaskTransition): void {
  tx.executions.change(planExecutionTransition(current, change))
}
