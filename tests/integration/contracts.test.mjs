import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHttpApp } from '../../apps/platform-host/dist/transports/http/index.mjs'
import {
  apiErrorSchema, submitTaskHttp, submitTaskRequestSchema, submitTaskResponseSchema,
} from '../../packages/contracts/dist/public/index.js'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

test('the default OpenAPI document includes only enabled routes', async t => {
  const app = await createHttpApp()
  t.after(() => app.close())
  assert.deepEqual(Object.keys(app.swagger().paths), ['/health'])
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tasks' })).statusCode, 404)
})

test('an isolated HTTP route and IPC envelopes agree on v1 acceptance and errors', async t => {
  const ipc = submitTaskRequestSchema.parse(fixtures.submit)
  const bound = submitTaskRequestSchema.parse({
    ...fixtures.submit, input: { ...fixtures.submit.input, model_binding_id: 'binding-2' },
  })
  const { method, path, operation, headers, successStatus } = submitTaskHttp
  let expectedInput = ipc.input
  let result = { status: successStatus, body: fixtures.receipt }
  const app = await createHttpApp(async routes => {
    routes.route({
      method,
      url: path,
      schema: {
        operationId: operation.name,
        headers,
        body: operation.input,
        response: {
          [successStatus]: operation.output,
          400: operation.error, 409: operation.error, 500: operation.error,
        },
      },
      async handler(request, reply) {
        assert.deepEqual(request.body, expectedInput)
        assert.equal(request.headers['x-request-id'], ipc.request_id)
        assert.equal(request.headers['idempotency-key'], ipc.idempotency_key)
        return reply.code(result.status).send(result.body)
      },
    })
  })
  t.after(() => app.close())
  const expected = fixtures.submitHttp
  const route = app.swagger().paths[expected.path].post
  assert.equal(route.operationId, ipc.operation)
  assert.ok(route.requestBody.content['application/json'].schema.required.includes('goal'))
  assert.ok(route.responses[202].content['application/json'].schema.required.includes('task_id'))
  assert.ok(route.responses[409].content['application/json'].schema.required.includes('code'))
  const request = { method: expected.method, url: expected.path, headers: expected.headers, payload: ipc.input }
  const ids = { request_id: ipc.request_id, trace_id: 'trace-17' }
  const accepted = await app.inject(request)
  assert.equal(accepted.statusCode, expected.successStatus)
  const response = submitTaskResponseSchema.parse({ ...ids, ok: true, data: accepted.json() })
  assert.deepEqual(response.data, fixtures.receipt)

  expectedInput = bound.input
  const acceptedWithBinding = await app.inject({ ...request, payload: bound.input })
  assert.equal(acceptedWithBinding.statusCode, expected.successStatus)
  assert.ok(route.requestBody.content['application/json'].schema.properties.model_binding_id)
  expectedInput = ipc.input

  result = { status: 409, body: fixtures.versionConflict }
  const conflict = await app.inject(request)
  assert.equal(conflict.statusCode, 409)
  const failure = submitTaskResponseSchema.parse({ ...ids, ok: false, error: conflict.json() })
  assert.deepEqual(failure.error, fixtures.versionConflict)

  for (const invalid of [
    { headers: {} },
    { payload: { ...ipc.input, private_field: 'private_value' } },
    { payload: { ...ipc.input, model_binding_id: 'https://invalid/secret' } },
  ]) {
    const rejected = await app.inject({ ...request, ...invalid })
    assert.equal(rejected.statusCode, 400)
    assert.equal(apiErrorSchema.parse(rejected.json()).code, 'MALFORMED_REQUEST')
    assert.doesNotMatch(rejected.payload, /private_field|private_value/)
  }
  result = { status: successStatus, body: { task_id: 'private_value' } }
  const malformed = await app.inject(request)
  assert.equal(malformed.statusCode, 500)
  assert.equal(apiErrorSchema.parse(malformed.json()).code, 'INTERNAL_ERROR')
  assert.doesNotMatch(malformed.payload, /private_value|ZodError|stack/)
  assert.equal(app.server.listening, false)
})
