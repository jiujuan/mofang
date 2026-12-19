// Turn acceptance and assistant-slot rules shared by continuation, retry and execution evidence writes.
import type { LocalTransaction } from '../dependencies.js'
import type {
  AcceptedRetryGraph, AcceptedTurnGraph, AssistantMessageInput, RetryAcceptancePlan, TurnAcceptancePlan,
} from './turn-repo.js'

export function planTurnAcceptance(turn: AcceptedTurnGraph): TurnAcceptancePlan {
  const now = turn.turn.createdAt
  return {
    expected: {
      taskId: turn.taskId, ownerId: turn.ownerId,
      revision: turn.expected.revision, lastSequence: turn.expected.lastSequence,
    },
    task: { revision: turn.revision, result: 'pending', updatedAt: now },
    session: { id: turn.sessionId, lastSequence: turn.sequence },
    turn: {
      id: turn.turn.id, taskId: turn.taskId, sessionId: turn.sessionId, turnNo: turn.turn.turnNo,
      requestId: turn.requestId, status: 'pending', createdAt: now,
    },
    message: {
      id: turn.message.id, sessionId: turn.sessionId, turnId: turn.turn.id, role: turn.message.role,
      content: turn.message.content, sequence: turn.message.sequence, createdAt: turn.message.createdAt,
    },
    execution: {
      id: turn.execution.id, taskId: turn.taskId, sessionId: turn.sessionId, turnId: turn.turn.id,
      createdAt: turn.execution.createdAt,
    },
    snapshots: turn.snapshots.map(snapshot => ({
      ...snapshot, schemaVersion: snapshot.schemaVersion ?? 1, executionId: turn.execution.id,
      sequence: 1, capturedAt: now,
    })),
    event: {
      id: turn.eventId, sessionId: turn.sessionId, executionId: turn.execution.id, turnId: turn.turn.id,
      attemptNo: 1, sequence: turn.sequence, taskRevision: turn.revision, eventVersion: 1,
      eventType: 'task.accepted', source: 'platform', sourceKey: turn.eventId,
      payloadJson: JSON.stringify({ execution_state: 'Queued' }), occurredAt: now, receivedAt: now,
    },
    command: {
      id: turn.commandId, executionId: turn.execution.id, kind: 'start', dedupeKey: 'initial',
      payloadJson: '{}', createdAt: now,
    },
    inputs: (turn.inputs ?? []).map(input => ({ ...input, turnId: turn.turn.id })),
    deliveries: (turn.deliveries ?? []).map(item => ({
      ...item, taskId: turn.taskId, executionId: turn.execution.id, minCount: 1, maxCount: 1,
    })),
  }
}

export function acceptTurn(tx: LocalTransaction, turn: AcceptedTurnGraph): void {
  tx.turns.acceptTurn(planTurnAcceptance(turn))
}

export function planRetryAcceptance(retry: AcceptedRetryGraph): RetryAcceptancePlan {
  const now = retry.execution.createdAt
  return {
    expected: {
      taskId: retry.taskId, ownerId: retry.ownerId,
      revision: retry.expected.revision, lastSequence: retry.expected.lastSequence,
    },
    task: { revision: retry.revision, result: 'pending', updatedAt: now },
    session: { id: retry.sessionId, lastSequence: retry.sequence },
    turn: { id: retry.turnId, taskId: retry.taskId, status: 'pending' },
    execution: {
      id: retry.execution.id, taskId: retry.taskId, sessionId: retry.sessionId, turnId: retry.turnId,
      attemptNo: retry.execution.attemptNo, createdAt: now,
    },
    snapshots: retry.snapshots.map(snapshot => ({
      ...snapshot, executionId: retry.execution.id, capturedAt: now,
    })),
    deliveries: retry.deliveries.map(item => ({
      ...item, taskId: retry.taskId, executionId: retry.execution.id, minCount: 1, maxCount: 1,
    })),
    event: {
      id: retry.eventId, sessionId: retry.sessionId, executionId: retry.execution.id, turnId: retry.turnId,
      attemptNo: retry.execution.attemptNo, sequence: retry.sequence, taskRevision: retry.revision,
      eventVersion: 1, eventType: 'task.retried', source: 'platform', sourceKey: retry.eventId,
      payloadJson: JSON.stringify({
        attempt_no: retry.execution.attemptNo, previous_execution_id: retry.previousExecutionId,
        execution_state: 'Queued',
      }),
      occurredAt: now, receivedAt: now,
    },
    command: {
      id: retry.commandId, executionId: retry.execution.id, kind: 'start', dedupeKey: 'initial',
      payloadJson: '{}', createdAt: now,
    },
  }
}

export function acceptRetry(tx: LocalTransaction, retry: AcceptedRetryGraph): void {
  tx.turns.acceptRetry(planRetryAcceptance(retry))
}

// One assistant slot per turn: sequence is even, and a retry or repeated failure replaces the earlier message.
export function recordAssistantMessage(tx: LocalTransaction, message: AssistantMessageInput): boolean {
  return tx.turns.recordAssistantMessage({
    id: message.id, sessionId: message.sessionId, turnId: message.turnId,
    kind: message.kind ?? 'answer', content: message.content,
    sequence: message.turnNo * 2, createdAt: message.createdAt,
  })
}
