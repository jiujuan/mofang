import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHttpApp } from '../../apps/platform-host/dist/transports/http/index.mjs'
import {
  apiErrorSchema, submitTaskHeadersSchema, submitTaskSchema, submitTaskRequestSchema,
  submitTaskResponseSchema, taskReceiptSchema,
} from '../../packages/contracts/dist/public/index.js'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

test('the default OpenAPI document includes only enabled routes', async t => {
  const app = await createHttpApp()
  t.after(() => app.close())
  assert.deepEqual(Object.keys(app.swagger().paths), ['/health'])
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tasks' })).statusCode, 404)
})

test('an isolated HTTP route and IPC envelopes consume the same v1 input and receipt', async t => {
  const ipc = submitTaskRequestSchema.parse(fixtures.submit)
  const url = '/api/v1/tasks'
  const headers = { 'x-request-id': ipc.request_id, 'idempotency-key': ipc.idempotency_key }
  let result = fixtures.receipt
  const app = await createHttpApp(async routes => {
    routes.post(url, {
      schema: {
        operationId: ipc.operation,
        headers: submitTaskHeadersSchema,
        body: submitTaskSchema,
        response: { 202: taskReceiptSchema, 400: apiErrorSchema, 500: apiErrorSchema },
      },
    }, async (request, reply) => {
      assert.deepEqual(request.body, ipc.input)
      assert.equal(request.headers['idempotency-key'], ipc.idempotency_key)
      return reply.code(202).send(result)
    })
  })
  t.after(() => app.close())
  const route = app.swagger().paths[url].post
  assert.equal(route.operationId, 'tasks.submit')
  assert.ok(route.requestBody.content['application/json'].schema.required.includes('goal'))
  assert.ok(route.responses[202].content['application/json'].schema.required.includes('task_id'))
  const request = { method: 'POST', url, headers, payload: ipc.input }
  const accepted = await app.inject(request)
  assert.equal(accepted.statusCode, 202)
  const response = submitTaskResponseSchema.parse({
    request_id: ipc.request_id, trace_id: 'trace-17', ok: true, data: accepted.json(),
  })
  assert.deepEqual(response.data, fixtures.receipt)
  for (const invalid of [{ headers: {} }, { payload: { ...ipc.input, private_field: 'private_value' } }]) {
    const rejected = await app.inject({ ...request, ...invalid })
    assert.equal(rejected.statusCode, 400)
    assert.equal(apiErrorSchema.parse(rejected.json()).code, 'MALFORMED_REQUEST')
    assert.doesNotMatch(rejected.payload, /private_field|private_value/)
  }
  result = { task_id: 'private_value' }
  const malformed = await app.inject(request)
  assert.equal(malformed.statusCode, 500)
  assert.equal(apiErrorSchema.parse(malformed.json()).code, 'INTERNAL_ERROR')
  assert.doesNotMatch(malformed.payload, /private_value|ZodError|stack/)
  assert.equal(app.server.listening, false)
})
