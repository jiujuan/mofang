import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { hostMessage, localProofRequest, workerHello } from '../../packages/contracts/dist/internal/index.js'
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
