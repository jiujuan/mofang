// Unit tests for the pure initial task aggregate planner.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  initialUserMessageContent, planInitialTaskPlan,
} from '@mofang/platform-core/tasks/turn-transition'

const now = 1_797_210_000_000

function makeAcceptedTask(overrides = {}) {
  return {
    id: 'task-1', requestId: 'req-1', ownerId: 'user-1', workspaceId: 'ws-1', agentVersionId: 'ver-1',
    goal: '目标', instructions: null, diagnosticId: 'diag-1', acceptedAt: now,
    sessionId: 'session-1', turnId: 'turn-1', messageId: 'msg-1', executionId: 'exec-1',
    commandId: 'cmd-1', eventId: 'evt-1',
    snapshots: [
      { id: 'snap-spec', kind: 'spec', contentJson: '{"a":1}', digest: 'd1' },
      { id: 'snap-context', kind: 'context', schemaVersion: 2, contentJson: '{"b":2}', digest: 'd2' },
    ],
    deliveries: [{ id: 'del-1', itemKey: 'result', required: true, ruleJson: '{"key":"result"}' }],
    inputs: [
      { taskId: 'task-1', workspaceId: 'ws-1', inputId: 'input-1', position: 0, nameKey: 'a.txt', sha256: 'f'.repeat(64) },
    ],
    ...overrides,
  }
}

test('initialUserMessageContent appends instructions only when present', () => {
  assert.equal(initialUserMessageContent('目标', null), '目标')
  assert.equal(initialUserMessageContent('目标', ''), '目标')
  assert.equal(initialUserMessageContent('目标', '第一行\n第二行'), '目标\n第一行\n第二行')
})

test('planInitialTaskPlan maps the accepted task into every persisted row', () => {
  const plan = planInitialTaskPlan(makeAcceptedTask({ instructions: '补充说明' }))
  assert.deepEqual(plan.task, {
    id: 'task-1', requestId: 'req-1', ownerId: 'user-1', workspaceId: 'ws-1', agentVersionId: 'ver-1',
    goal: '目标', instructions: '补充说明', diagnosticId: 'diag-1', acceptedAt: now, updatedAt: now,
  })
  assert.deepEqual(plan.session, { id: 'session-1', taskId: 'task-1', lastSequence: 1, createdAt: now })
  assert.deepEqual(plan.turn, {
    id: 'turn-1', taskId: 'task-1', sessionId: 'session-1', turnNo: 1,
    requestId: 'req-1', status: 'pending', createdAt: now,
  })
  assert.deepEqual(plan.message, {
    id: 'msg-1', sessionId: 'session-1', turnId: 'turn-1', role: 'user', sequence: 1, createdAt: now,
    content: '目标\n补充说明',
  })
  assert.deepEqual(plan.inputs, [{
    taskId: 'task-1', workspaceId: 'ws-1', inputId: 'input-1', position: 0,
    nameKey: 'a.txt', sha256: 'f'.repeat(64), turnId: 'turn-1',
  }])
  assert.deepEqual(plan.execution, {
    id: 'exec-1', taskId: 'task-1', sessionId: 'session-1', turnId: 'turn-1', createdAt: now,
  })
  assert.deepEqual(plan.snapshots, [
    {
      id: 'snap-spec', kind: 'spec', contentJson: '{"a":1}', digest: 'd1',
      schemaVersion: 1, executionId: 'exec-1', sequence: 1, capturedAt: now,
    },
    {
      id: 'snap-context', kind: 'context', schemaVersion: 2, contentJson: '{"b":2}', digest: 'd2',
      executionId: 'exec-1', sequence: 1, capturedAt: now,
    },
  ])
  assert.deepEqual(plan.deliveries, [{
    id: 'del-1', itemKey: 'result', required: true, ruleJson: '{"key":"result"}',
    taskId: 'task-1', executionId: 'exec-1', minCount: 1, maxCount: 1,
  }])
  assert.deepEqual(plan.event, {
    id: 'evt-1', sessionId: 'session-1', executionId: 'exec-1', turnId: 'turn-1',
    attemptNo: 1, sequence: 1, taskRevision: 1, eventVersion: 1, eventType: 'task.accepted',
    source: 'platform', sourceKey: 'evt-1', payloadJson: '{"execution_state":"Queued"}',
    occurredAt: now, receivedAt: now,
  })
  assert.deepEqual(plan.command, {
    id: 'cmd-1', executionId: 'exec-1', kind: 'start', dedupeKey: 'initial', payloadJson: '{}', createdAt: now,
  })
})

test('planInitialTaskPlan keeps null instructions and defaults missing inputs to an empty list', () => {
  const plan = planInitialTaskPlan(makeAcceptedTask({ inputs: undefined }))
  assert.equal(plan.message.content, '目标')
  assert.equal(plan.task.instructions, null)
  assert.deepEqual(plan.inputs, [])
})
