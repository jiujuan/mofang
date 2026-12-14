import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { hostMessage, workerHello } from '../../packages/contracts/dist/internal/index.js'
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
    id: randomUUID(), kind: 'platform.status',
    status: { database: 'ready', worker: 'starting', initialized: false },
  }
  assert.ok(hostMessage.safeParse(response).success)
  response.status.path = 'private'
  assert.equal(hostMessage.safeParse(response).success, false)
})
