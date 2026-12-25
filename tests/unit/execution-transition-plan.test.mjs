// Pure unit tests for planExecutionTransition across the full execution state and TaskTransition matrix (no SQLite).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { executionStartCommandPhase } from '@mofang/platform-core/execution/command-phase'
import { canTransitionExecution, executionStates, holdsSlots } from '@mofang/platform-core/execution/state-machine'
import { planExecutionTransition } from '@mofang/platform-core/execution/transition'
import { runtimeOutcomeForExecution, taskResultForExecution } from '@mofang/platform-core/tasks/task'

const now = 1_797_210_000_000
const route = 'agnes-cn/agnes-2.5-flash'

function makeRecord(overrides = {}) {
  const {
    state = 'Preparing', taskRevision = 2, sessionLastSequence = 5, executionRevision = 4,
    attemptNo = 1, turnId = 'turn-1', startPhase = 'claimed', startGeneration = 'gen-1',
    startedAt = null, runtimeEndedAt = null,
  } = overrides
  return {
    task: {
      id: 'task-1', ownerId: 'user-1', workspaceId: 'ws-1', agentVersionId: 'av-1',
      goal: '目标', instructions: null, result: 'pending', diagnosticId: 'diag-1',
      revision: taskRevision, updatedAt: now - 100,
    },
    session: { id: 'session-1', lastSequence: sessionLastSequence },
    turn: { id: turnId, turnNo: 1, status: 'pending' },
    execution: {
      id: 'exec-1', turnId, attemptNo, state, revision: executionRevision,
      createdAt: now - 1_000, startedAt, runtimeEndedAt, runtimeOutcome: null,
      failurePhase: null, errorCode: null, deadlineAt: null, stopRequestedAt: null, stopReason: null,
    },
    start: {
      id: 'cmd-start-1', phase: startPhase, generation: startGeneration,
      revision: 1, sentAt: startGeneration === null ? null : now - 50,
    },
    eventId: 'seed-event',
    specJson: '{}',
    contextJson: '{}',
    environmentJson: '{}',
  }
}

const deliveryItem = {
  key: 'result', required: true, status: 'verified', item_id: 'item-1', last_attempt_id: null,
  reason_code: null, artifacts: [], allowed_actions: ['preview', 'save_as'],
}

const changeSamples = [
  { state: 'Preparing' },
  { state: 'Starting', generation: 'gen-start-2', timeoutMs: 60_000 },
  { state: 'Queued' },
  {
    state: 'Queued',
    snapshot: { id: 'snap-env-1', digest: 'd'.repeat(64), contentJson: '{"cooldown":true}' },
  },
  { state: 'Cancelled' },
  { state: 'Running' },
  { state: 'Interrupting', commandId: 'cmd-int-user', reason: 'user_request' },
  { state: 'Interrupting', commandId: 'cmd-int-timeout', reason: 'timeout' },
  { state: 'Interrupting', commandId: 'cmd-int-shutdown', reason: 'shutdown' },
  { state: 'Unknown', errorCode: 'connection_lost' },
  { state: 'Interrupted' },
  { state: 'TimedOut' },
  {
    state: 'Finalizing',
    evidence: { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route },
  },
  { state: 'Succeeded', item: deliveryItem, artifactId: 'artifact-1' },
  { state: 'Failed', errorCode: 'worker_timeout_no_phase' },
  { state: 'Failed', errorCode: 'publish_failed', phase: 'delivery' },
  { state: 'Failed', errorCode: 'exec_failed', phase: 'execution' },
]

test('planExecutionTransition exhaustively classifies legal and illegal (from, change) pairs', () => {
  assert.equal(executionStates.length, 15)
  const coveredTargets = new Set(changeSamples.map(sample => sample.state))
  const taskTransitionTargets = executionStates.filter(
    state => !['WaitingApproval', 'NeedsAttention', 'Recovering'].includes(state),
  )
  assert.deepEqual([...coveredTargets].sort(), taskTransitionTargets.sort())
  let legalCount = 0
  let illegalCount = 0
  for (const from of executionStates) {
    for (const sample of changeSamples) {
      const change = { ...sample, now, eventId: `evt-${from}-${sample.state}` }
      const legal = canTransitionExecution(from, change.state)
      if (!legal) {
        illegalCount += 1
        assert.throws(() => planExecutionTransition(makeRecord({ state: from }), change), {
          message: 'Invalid execution transition',
        })
      } else {
        legalCount += 1
      }
    }
  }
  assert.ok(legalCount > 0 && illegalCount > 0)
})

test('planExecutionTransition derives revisions, projections, command patches, snapshots and payloads', () => {
  for (const from of executionStates) {
    for (const sample of changeSamples) {
      if (!canTransitionExecution(from, sample.state)) continue
      for (const startGeneration of ['gen-existing', null]) {
        const record = makeRecord({
          state: from, attemptNo: 2, startPhase: 'sending', startGeneration,
          startedAt: from === 'Queued' ? null : now - 500, runtimeEndedAt: null,
        })
        const change = { ...sample, now, eventId: `evt-${from}-${sample.state}` }
        const label = `${from} -> ${sample.state} (startGeneration=${startGeneration})`
        const plan = planExecutionTransition(record, change)
        const failurePhase = sample.state === 'Failed' ? sample.phase ?? 'preparation' : null
        const expectedResult = taskResultForExecution(sample.state, failurePhase)

        assert.equal(plan.executionId, record.execution.id, label)
        assert.equal(plan.taskId, record.task.id, label)
        assert.equal(plan.turnId, record.turn.id, label)
        assert.equal(plan.sessionId, record.session.id, label)
        assert.equal(plan.attemptNo, record.execution.attemptNo, label)
        assert.deepEqual(plan.expected, {
          executionRevision: record.execution.revision,
          executionState: record.execution.state,
          taskRevision: record.task.revision,
          sessionLastSequence: record.session.lastSequence,
        }, label)

        assert.equal(plan.task.revision, record.task.revision + 1, label)
        assert.equal(plan.session.lastSequence, record.session.lastSequence + 1, label)
        assert.equal(plan.execution.revision, record.execution.revision + 1, label)
        assert.equal(plan.turnOnlyLatestAttempt, true, label)
        assert.equal(plan.turnStatus, expectedResult, label)
        assert.equal(plan.task.result, expectedResult, label)
        assert.equal(plan.task.updatedAt, now, label)
        assert.equal(plan.releaseLease, !holdsSlots(sample.state), label)

        assert.equal(plan.execution.state, sample.state, label)
        assert.equal(plan.execution.failurePhase, failurePhase, label)
        assert.equal(plan.execution.finishedAt, expectedResult !== 'pending' ? now : null, label)
        assert.equal(plan.execution.runtimeOutcome, runtimeOutcomeForExecution(sample.state, failurePhase), label)
        assert.equal(
          plan.execution.errorCode,
          sample.state === 'Failed' || sample.state === 'Unknown' ? sample.errorCode : null,
          label,
        )
        if (sample.state === 'Starting') {
          assert.equal(plan.execution.deadlineAt, now + sample.timeoutMs, label)
          assert.equal(plan.execution.generation, undefined, label)
        }
        if (sample.state === 'Running') {
          assert.equal(plan.execution.startedAt, record.execution.startedAt ?? now, label)
        }
        if (sample.state === 'Interrupting') {
          assert.equal(plan.execution.stopRequestedAt, now, label)
          assert.equal(plan.execution.stopReason, sample.reason, label)
        }
        if (sample.state === 'Finalizing' || (plan.execution.runtimeOutcome && expectedResult !== 'pending')) {
          assert.equal(plan.execution.runtimeEndedAt, record.execution.runtimeEndedAt ?? now, label)
        }

        const expectStartCommand = sample.state in executionStartCommandPhase ||
          (failurePhase === 'preparation' && record.start.generation === null)
        if (expectStartCommand) {
          assert.deepEqual(plan.startCommand, {
            id: record.start.id,
            expectedPhase: record.start.phase,
            phase: sample.state === 'Failed'
              ? 'voided'
              : executionStartCommandPhase[sample.state],
            revision: record.execution.revision + 1,
            generation: sample.state === 'Starting' ? sample.generation : null,
            sentAt: sample.state === 'Starting' ? now : null,
          }, label)
        } else {
          assert.equal(plan.startCommand, undefined, label)
          assert.equal('startCommand' in plan, false, label)
        }

        if (sample.state === 'Interrupting') {
          assert.deepEqual(plan.interruptCommand, {
            id: sample.commandId, executionId: record.execution.id, kind: 'interrupt', dedupeKey: 'stop',
            revision: record.execution.revision + 1, payloadJson: JSON.stringify({ reason: sample.reason }),
            createdAt: now,
          }, label)
        } else {
          assert.equal(plan.interruptCommand, undefined, label)
          assert.equal('interruptCommand' in plan, false, label)
        }

        if (sample.state === 'Queued' && sample.snapshot) {
          assert.deepEqual(plan.environmentSnapshot, {
            ...sample.snapshot, executionId: record.execution.id, kind: 'environment',
            sequence: record.session.lastSequence + 1, capturedAt: now,
          }, label)
        } else {
          assert.equal(plan.environmentSnapshot, undefined, label)
          assert.equal('environmentSnapshot' in plan, false, label)
        }

        const expectedPayload = sample.state === 'Finalizing'
          ? { outcome: sample.evidence.outcome }
          : sample.state === 'Succeeded'
            ? { item: sample.item, artifact_ids: [sample.artifactId] }
            : { execution_state: sample.state, task_result: expectedResult }
        assert.equal(plan.event.id, change.eventId, label)
        assert.equal(plan.event.executionId, record.execution.id, label)
        assert.equal(plan.event.sequence, record.session.lastSequence + 1, label)
        assert.equal(plan.event.taskRevision, record.task.revision + 1, label)
        assert.equal(plan.event.payloadJson, JSON.stringify(expectedPayload), label)
      }
    }
  }
})
