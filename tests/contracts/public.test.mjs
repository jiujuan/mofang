import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as contracts from '../../packages/contracts/dist/public/index.js'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

const { submit, receipt, queued, unconfirmed, finished, approve, decision, transferFailed, delivered } = fixtures

const samples = [
  [contracts.submitTaskRequestSchema, submit],
  [contracts.taskReceiptSchema, receipt],
  [contracts.taskViewSchema, queued],
  [contracts.taskViewSchema, unconfirmed],
  [contracts.sessionFrameSchema, finished],
  [contracts.approveSchema, approve],
  [contracts.approvalDecisionSchema, decision],
  [contracts.deliveryListSchema, transferFailed],
  [contracts.deliveryListSchema, delivered],
  [contracts.deliveryAttemptSchema, fixtures.retry],
  [contracts.apiErrorSchema, fixtures.versionConflict],
  [contracts.apiErrorSchema, fixtures.accessDenied],
  [contracts.agentRunSummarySchema, fixtures.piRunSummary],
]

test('v1 readers preserve each known field of the fixture families', () => {
  for (const [schema, sample] of samples) assert.deepEqual(schema.parse(sample), sample)
  assert.equal(contracts.platformStatusSchema, contracts.platformStatus)
  assert.equal('workerHello' in contracts, false)
  assert.equal('hostMessage' in contracts, false)
})

test('Pi run summary keeps old readers compatible and rejects route overrides', () => {
  const { providers, environment, ...old } = fixtures.piRunSummary
  assert.ok(providers.length && environment.gateway)
  assert.deepEqual(contracts.agentRunSummarySchema.parse(old), old)
  const [candidate, bracketed] = old.model_candidates
  for (const route of ['auto/agnes-2.5-flash', 'agnes/agnes-2.5-flash']) {
    const forged = { ...candidate, selection: { ...candidate.selection, route } }
    assert.equal(contracts.agentRunSummarySchema.safeParse({ ...old, model_candidates: [forged] }).success, false)
  }
  assert.deepEqual(contracts.modelCandidateSchema.parse(bracketed), bracketed)
  for (const model of ['deepseek-v4-pro[1M]?', 'deepseek-v4-pro[1M]/extra']) {
    const forged = { ...bracketed, selection: { ...bracketed.selection, model, route: 'deepseek/' + model } }
    assert.equal(contracts.agentRunSummarySchema.safeParse({ ...old, model_candidates: [forged] }).success, false)
  }
})

test('submit rejects identity overrides, invalid inputs, other operations and incompatible versions', () => {
  for (const extra of [{ actor_id: 'U-1' }, { operation: 'tasks.cancel' }, { schema_version: 2 }, { idempotency_key: '' }]) {
    assert.equal(contracts.submitTaskRequestSchema.safeParse({ ...submit, ...extra }).success, false)
  }
  for (const extra of [{ goal: '   ' }, { owner_id: 'U-1' }, { input_refs: ['C:/report.csv'] }, { expected_agent_version_id: null }]) {
    assert.equal(contracts.submitTaskSchema.safeParse({ ...submit.input, ...extra }).success, false)
  }
  const resend = contracts.submitTaskRequestSchema.parse({ ...submit, request_id: 'req-17-2' })
  assert.notEqual(resend.request_id, submit.request_id)
  assert.equal(resend.idempotency_key, submit.idempotency_key)
  assert.deepEqual(resend.input, submit.input)
})

test('IPC envelopes distinguish successful acceptance from a denied request', () => {
  const ids = { request_id: submit.request_id, trace_id: 'trace-17' }
  const ok = { ...ids, ok: true, data: receipt }
  const denied = { ...ids, ok: false, error: fixtures.accessDenied }
  assert.deepEqual(contracts.submitTaskResponseSchema.parse(ok), ok)
  assert.deepEqual(contracts.submitTaskResponseSchema.parse(denied), denied)
  assert.equal(contracts.submitTaskResponseSchema.safeParse({ ...ok, error: denied.error }).success, false)
  assert.equal(contracts.apiErrorSchema.safeParse({ ...denied.error, code: '' }).success, false)
  assert.deepEqual(contracts.apiErrorSchema.parse({ ...denied.error, stack: 'private' }), denied.error)
})

test('a v1 reader drops extra fields but rejects missing or invalid snapshot data', () => {
  const future = { ...queued, new_hint: true, event_cursor: { ...queued.event_cursor, extra: 1 } }
  assert.deepEqual(contracts.taskViewSchema.parse(future), queued)
  assert.equal(contracts.taskViewSchema.safeParse(receipt).success, false)
  assert.equal(contracts.taskViewSchema.safeParse({ ...queued, revision: 0 }).success, false)
  assert.equal(contracts.taskViewSchema.safeParse({ ...queued, execution_state: 'Ready' }).success, false)
  assert.equal(contracts.taskViewSchema.parse(unconfirmed).task_result, 'pending')
})

test('queue wait in task details and list items is optional and has a reason, scope and deadline', () => {
  const { queue_wait: wait, ...old } = queued
  const detail = contracts.taskViewSchema
  const list = contracts.listTasksOperation.output
  const page = task => ({ items: [task], next_cursor: null })
  assert.deepEqual(detail.parse(old), old)
  assert.equal(list.parse(page(old)).items[0].queue_wait, undefined)
  assert.deepEqual(list.parse(page(queued)).items[0].queue_wait, wait)
  for (const patch of [{ reason: 'permission_denied' }, { scope: 'global' }, { cooldown_until: null }, { cooldown_until: 'soon' }]) {
    const task = { ...old, queue_wait: { ...wait, ...patch } }
    assert.equal(detail.safeParse(task).success, false)
    assert.equal(list.safeParse(page(task)).success, false)
  }
})

test('stream frames reject unknown versions, unknown events and reversed gaps', () => {
  const schema = contracts.sessionFrameSchema
  for (const extra of [{ event_version: 2 }, { event_type: 'new.event' }, { sequence: 0 }, { payload: {} }]) {
    assert.equal(schema.safeParse({ ...finished, event: { ...finished.event, ...extra } }).success, false)
  }
  const gap = { kind: 'gap', from_sequence: 2, to_sequence: 39, reason: 'expired', snapshot: unconfirmed }
  for (const frame of [gap, { kind: 'snapshot', snapshot: queued }, { kind: 'heartbeat' }, { kind: 'access_revoked', reason: 'revoked' }]) {
    assert.deepEqual(schema.parse(frame), frame)
  }
  assert.equal(schema.safeParse({ ...gap, from_sequence: 40 }).success, false)
  assert.equal(schema.safeParse({ kind: 'access_revoked', reason: 'revoked', snapshot: queued }).success, false)
})

test('approval checks the digest and revision, without granting permission to modify arguments', () => {
  assert.equal(contracts.approveSchema.safeParse({ ...approve, arguments_hash: 'invalid' }).success, false)
  assert.equal(contracts.approveSchema.safeParse({ ...approve, expected_revision: 0 }).success, false)
  assert.equal(contracts.approveSchema.safeParse({ ...approve, arguments: {} }).success, false)
  assert.equal(contracts.rejectSchema.safeParse(approve).success, false)
  assert.equal(contracts.rejectSchema.safeParse({ ...approve, reason: 'denied' }).success, true)
  assert.equal(contracts.approvalDecisionSchema.parse(decision).effect, 'NotSent')
})

test('retransmission keeps the original execution and excludes private storage fields', () => {
  const item = transferFailed.items[0]
  const retry = contracts.retryDeliverySchema.parse({ item_id: item.item_id, failed_attempt_id: item.last_attempt_id })
  assert.equal(retry.failed_attempt_id, fixtures.retry.retry_of)
  assert.equal(transferFailed.execution_id, delivered.execution_id)
  assert.equal(delivered.execution_state, 'Failed')
  assert.equal(delivered.task_result, 'delivered')
  const artifact = delivered.items[0].artifacts[0]
  assert.deepEqual(contracts.artifactSchema.parse({ ...artifact, object_ref: 'private' }), artifact)
  assert.equal(contracts.artifactSchema.safeParse({ ...artifact, size_bytes: -1 }).success, false)
  assert.equal(contracts.deliveryListSchema.safeParse({ ...delivered, items: [artifact] }).success, false)
})

test('assistant stream events carry bounded deltas and remain ordinary session frames', () => {
  const frame = (event_type, payload) => ({ ...finished, event: { ...finished.event, event_type, payload } })
  for (const [event_type, payload] of [['assistant.thinking', { delta: '先分析问题。' }], ['assistant.answer', { delta: '# 标题\n\n正文' }]]) {
    const sample = frame(event_type, payload)
    assert.deepEqual(contracts.sessionFrameSchema.parse(sample), sample)
    for (const bad of [{ delta: '' }, { delta: 'x'.repeat(4097) }, {}]) {
      assert.equal(contracts.sessionFrameSchema.safeParse(frame(event_type, bad)).success, false)
    }
  }
})
