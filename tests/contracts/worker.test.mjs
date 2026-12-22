import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { hostMessage, hostSessionEvent, localProofRequest, workerHello, workerProgressSchema, workerReportSchema } from '@mofang/contracts/internal'
import * as internal from '@mofang/contracts/internal'
import { getStatusOperation, operationResponseSchema } from '@mofang/contracts/public'
import { createWorkerHello } from '@mofang/runtime/runner'
import v1 from '../fixtures/contracts/v1.json' with { type: 'json' }

test('a Worker must present a valid startup generation and protocol version', () => {
  const generation = randomUUID()
  const hello = createWorkerHello(generation)
  assert.equal(workerHello.parse(hello).generation, generation)
  assert.equal(workerHello.safeParse({ ...hello, version: 2 }).success, false)
  assert.equal(workerHello.safeParse({ ...hello, generation: '' }).success, false)
})

test('status responses exclude native handles and paths', () => {
  const response = {
    request_id: randomUUID(), trace_id: randomUUID(), ok: true,
    data: { database: 'ready', worker: 'starting', initialized: false },
  }
  const schema = operationResponseSchema(getStatusOperation)
  assert.ok(schema.safeParse(response).success)
  response.data.path = 'private'
  assert.equal(schema.safeParse(response).success, false)
})

test('Worker reports distinguish preparation failures and early stops and accept only known diagnostics', () => {
  const failure = { outcome: 'failed', evidence: 'not_started', code: 'model_mismatch' }
  const stopped = { outcome: 'interrupted', evidence: 'stopped_before_prompt', interrupt_command_id: randomUUID() }
  const report = {
    kind: 'worker.report', version: 1, generation: randomUUID(), command_id: randomUUID(), execution_id: randomUUID(),
    revision: 1, source_key: 'report-1', occurred_at: '2026-12-14T00:00:00Z', diagnostics: ['cleanup_failed'],
  }
  const parse = evidence => workerReportSchema.safeParse({ ...report, run: { state: 'finished', evidence } })
  assert.equal(parse(failure).success, true)
  assert.equal(parse(stopped).success, true)
  assert.equal(parse({ ...failure, stderr: 'private' }).success, false)
  assert.equal(parse({ ...stopped, interrupt_command_id: undefined }).success, false)
  assert.equal(workerReportSchema.safeParse({
    ...report, run: { state: 'finished', evidence: failure }, diagnostics: ['raw stderr'],
  }).success, false)
})

test('the versioned Main–Host handshake accepts verification material only', () => {
  const id = randomUUID()
  const instanceId = randomUUID()
  const challenge = { kind: 'local.challenge', id, version: 1, installation: { instanceId, bound: false } }
  assert.ok(hostMessage.safeParse(challenge).success)
  assert.equal(hostMessage.safeParse({ ...challenge, installation: { ...challenge.installation, actorId: id } }).success, false)
  const request = {
    kind: 'local.prove', id, version: 1,
    proof: { instanceId, credentialRef: randomUUID(), pending: true,
      publicKey: Buffer.alloc(44).toString('base64'), signature: Buffer.alloc(64).toString('base64') },
  }
  assert.ok(localProofRequest.safeParse(request).success)
  assert.equal(localProofRequest.safeParse({ ...request, version: 2 }).success, false)
  assert.equal(localProofRequest.safeParse({ ...request, proof: { ...request.proof, privateKey: 'private' } }).success, false)
  assert.equal(localProofRequest.safeParse({ ...request, proof: { ...request.proof, signature: 'invalid' } }).success, false)
})

test('Worker progress carries bounded preview deltas and rejects unknown channels or extra fields', () => {
  const progress = {
    kind: 'worker.progress', version: 1, generation: randomUUID(), command_id: randomUUID(),
    execution_id: randomUUID(), revision: 3, source_key: 'command-p1',
    occurred_at: '2026-12-15T00:00:00.000Z', channel: 'answer', delta: '## 标题',
  }
  assert.deepEqual(workerProgressSchema.parse(progress), progress)
  for (const patch of [{ channel: 'tool' }, { delta: '' }, { delta: 'x'.repeat(4097) }, { extra: 1 }, { version: 2 }, { source_key: 'bad key' }]) {
    assert.equal(workerProgressSchema.safeParse({ ...progress, ...patch }).success, false)
  }
})

test('Worker progress carries message boundaries and stays compatible with legacy deltas', () => {
  const progress = {
    kind: 'worker.progress', version: 1, generation: randomUUID(), command_id: randomUUID(),
    execution_id: randomUUID(), revision: 3, source_key: 'command-p1',
    occurred_at: '2026-12-15T00:00:00.000Z', channel: 'answer', delta: '## 标题',
  }
  const start = { ...progress, source_key: 'command-p2', phase: 'start', message_id: 'exec-1-m1', delta: '' }
  const delta = { ...progress, source_key: 'command-p3', phase: 'delta', message_id: 'exec-1-m1', delta: '正文' }
  const end = { ...progress, source_key: 'command-p4', phase: 'end', message_id: 'exec-1-m1', delta: '' }
  assert.deepEqual(workerProgressSchema.parse(progress), progress)
  for (const item of [start, delta, end]) assert.deepEqual(workerProgressSchema.parse(item), item)
  for (const patch of [
    { phase: 'unknown' }, { phase: 'start', delta: '正文' }, { phase: 'end', delta: '正文' },
    { phase: 'delta', delta: '' }, { phase: 'start' }, { phase: 'end' },
    { phase: 'start', message_id: 'bad id' }, { delta: 'x'.repeat(4097) }, { extra: 1 },
  ]) {
    assert.equal(workerProgressSchema.safeParse({ ...progress, ...patch }).success, false)
  }
  assert.equal(workerProgressSchema.safeParse({ ...delta, message_id: undefined }).success, true)
})

test('Host session hints are strict, content-free and versioned', () => {
  const hint = { kind: 'host.session_changed', version: 1, session_id: 'session-1' }
  assert.deepEqual(hostSessionEvent.parse(hint), hint)
  for (const patch of [{ version: 2 }, { kind: 'host.other' }, { session_id: '' }, { session_id: 'bad id' }, { delta: '正文' }]) {
    assert.equal(hostSessionEvent.safeParse({ ...hint, ...patch }).success, false)
  }
})

test('Worker tool requests, decisions and lifecycle events are strict internal messages', () => {
  const request = v1.workerToolRequest
  const event = v1.workerToolEvent
  const decision = v1.workerToolDecision
  assert.deepEqual(internal.workerToolRequestSchema.parse(request), request)
  assert.deepEqual(internal.workerToolEventSchema.parse(event), event)
  assert.deepEqual(internal.parseWorkerCommand(decision, decision.generation), decision)
  assert.equal(internal.parseWorkerCommand({ ...decision, generation: randomUUID() }, decision.generation), null)
  for (const patch of [
    { arguments_hash: 'short' }, { tool_name: '' }, { allowed_roots: [] }, { symlinks: [''] },
    { allowed_roots: Array.from({ length: 9 }, () => '.') },
    { arguments: { path: 'x'.repeat(40_000), extra: 'y'.repeat(40_000) } }, { raw_stderr: 'secret' }, { version: 2 },
  ]) {
    assert.equal(internal.workerToolRequestSchema.safeParse({ ...request, ...patch }).success, false,
      JSON.stringify(patch).slice(0, 80))
  }
  for (const patch of [
    { status: 'running' }, { duration_ms: -1 }, { detail: 'x'.repeat(513) }, { arguments: { path: 'a' } },
    { request_id: 'not-a-uuid' },
  ]) {
    assert.equal(internal.workerToolEventSchema.safeParse({ ...event, ...patch }).success, false)
  }
  const pending = { ...decision, decision: 'pending_approval', reason_code: 'approval_required' }
  assert.deepEqual(internal.workerCommandSchema.parse(pending), pending)
  for (const patch of [{ decision: 'ask' }, { request_id: 'not-a-uuid' }, { reason_code: 'unknown_reason' }]) {
    assert.equal(internal.workerCommandSchema.safeParse({ ...decision, ...patch }).success, false)
  }
})

test('start plans carry the authoritative execution and approval budgets', () => {
  const start = v1.workerStart
  assert.equal(start.plan.execution_timeout_ms, 600_000)
  assert.equal(start.plan.approval_deadline_ms, 120_000)
  const parsed = internal.workerCommandSchema.parse(start)
  assert.equal(parsed.plan.execution_timeout_ms, 600_000)
  assert.equal(parsed.plan.approval_deadline_ms, 120_000)
  for (const patch of [
    { execution_timeout_ms: 0 }, { execution_timeout_ms: -1 },
    { execution_timeout_ms: 86_400_001 }, { execution_timeout_ms: undefined },
    { approval_deadline_ms: 0 }, { approval_deadline_ms: '120000' },
    { approval_deadline_ms: undefined },
  ]) {
    const candidate = { ...start, plan: { ...start.plan, ...patch } }
    assert.equal(internal.workerCommandSchema.safeParse(candidate).success, false, JSON.stringify(patch))
  }
})

test('start plans carry an optional bounded output token budget', () => {
  const start = v1.workerStart
  assert.equal(Object.hasOwn(start.plan, 'max_output_tokens'), false)
  assert.equal(internal.defaultMaxOutputTokens, 32_768)
  assert.equal(internal.maxOutputTokensLimit, 65_536)
  const withBudget = { ...start, plan: { ...start.plan, max_output_tokens: 32_768 } }
  assert.deepEqual(internal.workerCommandSchema.parse(withBudget), withBudget)
  for (const max_output_tokens of [0, -1, 65_537, 1.5, '32768', null]) {
    const candidate = { ...start, plan: { ...start.plan, max_output_tokens } }
    assert.equal(internal.workerCommandSchema.safeParse(candidate).success, false, JSON.stringify(max_output_tokens))
  }
})

test('staged start plans carry the trusted workspace layout and reject malformed roots or modes', () => {
  const start = v1.workerStartWorkspace
  assert.deepEqual(internal.workerCommandSchema.parse(start), start)
  const workspace = start.plan.workspace
  assert.deepEqual(Object.keys(workspace).sort(),
    ['access_mode', 'execution_root', 'inputs_root', 'mode', 'output_root', 'work_root'])
  for (const patch of [
    { mode: 'direct' }, { mode: 'copy' }, { access_mode: 'write' }, { access_mode: undefined },
    { work_root: '' }, { work_root: 'x'.repeat(4097) }, { execution_root: 'bad\0path' },
    { inputs_root: undefined }, { output_root: 42 }, { extra: true },
  ]) {
    const candidate = { ...start, plan: { ...start.plan, workspace: { ...workspace, ...patch } } }
    assert.equal(internal.workerCommandSchema.safeParse(candidate).success, false, JSON.stringify(patch))
  }
  // Legacy plans omit the field and keep using a private per-turn temp root.
  assert.equal(Object.hasOwn(v1.workerStart.plan, 'workspace'), false)
  assert.deepEqual(internal.workerCommandSchema.parse(v1.workerStart), v1.workerStart)
  for (const bad of [
    { mode: 'staging', work_root: 'test-work-root' },
    { ...workspace, work_root: undefined },
  ]) {
    assert.equal(internal.workerCommandSchema.safeParse({ ...start, plan: { ...start.plan, workspace: bad } }).success, false)
  }
})

test('Worker denial reports are strict and carry only a known reason code', () => {
  const report = {
    kind: 'worker.tool_result', version: 1, generation: randomUUID(), command_id: randomUUID(),
    execution_id: 'E-17', revision: 2, request_id: randomUUID(),
    reason_code: 'approval_timed_out', occurred_at: '2026-12-19T00:00:00.000Z',
  }
  assert.deepEqual(internal.workerToolResultSchema.parse(report), report)
  for (const patch of [
    { reason_code: 'unknown' }, { request_id: 'not-a-uuid' }, { arguments: { path: 'a' } },
    { reason_code: undefined }, { occurred_at: undefined }, { version: 2 },
  ]) {
    assert.equal(internal.workerToolResultSchema.safeParse({ ...report, ...patch }).success, false, JSON.stringify(patch))
  }
})

test('Worker local tool denials are strict and carry only the tool name and reason code', () => {
  const report = {
    kind: 'worker.tool_denial', version: 1, generation: randomUUID(), command_id: randomUUID(),
    execution_id: 'E-17', revision: 2, request_id: randomUUID(), tool_name: 'shell.exec',
    reason_code: 'invalid_arguments', occurred_at: '2026-12-19T00:00:00.000Z',
  }
  assert.deepEqual(internal.workerToolDenialSchema.parse(report), report)
  for (const patch of [
    { tool_name: '' }, { tool_name: 'x'.repeat(129) }, { reason_code: 'unknown' },
    { request_id: 'not-a-uuid' }, { arguments: { path: 'a' } }, { version: 2 },
  ]) {
    assert.equal(internal.workerToolDenialSchema.safeParse({ ...report, ...patch }).success, false, JSON.stringify(patch))
  }
})

test('start plans carry only the transcript context and reject host-only metadata', () => {
  const start = v1.workerStart
  assert.deepEqual(internal.workerCommandSchema.parse(start), start)
  assert.deepEqual(Object.keys(start.plan.context).sort(), ['current_message_id', 'messages'])
  for (const removed of [
    { runtime_profile_id: 'pi-rpc' }, { model_binding_id: 'binding-2' },
    { tool_policy: { schema_version: 1 } }, { workspace: { mode: 'direct', work_root: 'test-work-root' } },
  ]) {
    assert.equal(internal.workerCommandSchema.safeParse({ ...start, plan: { ...start.plan, ...removed } }).success, false,
      JSON.stringify(removed))
  }
  for (const patch of [
    { schema_version: 1 }, { turn_id: 'T-1' }, { turn_no: 1 }, { snapshot_digest: 'a'.repeat(64) },
    { input_refs: [] }, { artifact_refs: [] }, { authorization: null }, { extra: true },
  ]) {
    const candidate = { ...start, plan: { ...start.plan, context: { ...start.plan.context, ...patch } } }
    assert.equal(internal.workerCommandSchema.safeParse(candidate).success, false, JSON.stringify(patch))
  }
  assert.equal(internal.workerCommandSchema.safeParse({
    ...start, plan: { ...start.plan, context: { messages: start.plan.context.messages } },
  }).success, false)
})
