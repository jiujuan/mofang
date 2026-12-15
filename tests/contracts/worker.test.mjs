import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { hostMessage, hostSessionEvent, localProofRequest, workerHello, workerProgressSchema, workerReportSchema } from '../../packages/contracts/dist/internal/index.js'
import { getStatusOperation, operationResponseSchema } from '../../packages/contracts/dist/public/index.js'
import { createWorkerHello } from '../../packages/runtime/dist/runner/index.js'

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

test('Host session hints are strict, content-free and versioned', () => {
  const hint = { kind: 'host.session_changed', version: 1, session_id: 'session-1' }
  assert.deepEqual(hostSessionEvent.parse(hint), hint)
  for (const patch of [{ version: 2 }, { kind: 'host.other' }, { session_id: '' }, { session_id: 'bad id' }, { delta: '正文' }]) {
    assert.equal(hostSessionEvent.safeParse({ ...hint, ...patch }).success, false)
  }
})
