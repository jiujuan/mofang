import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHttpApp } from '../../apps/platform-host/dist/transports/http/index.mjs'
import {
  apiErrorSchema, retryTaskHttp, retryTaskReceiptSchema, submitTaskHttp, submitTaskRequestSchema,
  submitTaskResponseSchema,
} from '../../packages/contracts/dist/public/index.js'
import { PlatformError } from '../../packages/platform-core/dist/index.js'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

test('the default OpenAPI document includes only enabled routes', async t => {
  const app = await createHttpApp()
  t.after(() => app.close())
  // OpenAPI renders path parameters with braces while the contract keeps the Fastify :param form.
  const retryOpenApiPath = retryTaskHttp.path.replace(':task_id', '{task_id}').replace(':turn_id', '{turn_id}')
  assert.deepEqual(Object.keys(app.swagger().paths), ['/health', retryOpenApiPath])
  assert.equal(app.swagger().paths[retryOpenApiPath].post.operationId, retryTaskHttp.operation.name)
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tasks' })).statusCode, 404)
  // Without a wired task service the registered retry route fails closed with a typed error.
  const unconfigured = await app.inject({
    method: retryTaskHttp.method, url: retryRouteUrl(fixtures.taskRetry.input),
    headers: fixtures.taskRetryHttp.headers, payload: fixtures.taskRetry.input,
  })
  assert.equal(unconfigured.statusCode, 403)
  assert.equal(apiErrorSchema.parse(unconfigured.json()).code, 'CAPABILITY_REQUIRED')
})

const retryRouteUrl = input => retryTaskHttp.path
  .replace(':task_id', input.task_id).replace(':turn_id', input.turn_id)

test('the tasks.retry HTTP route accepts 202 receipts and maps platform errors to statuses', async t => {
  const { taskRetry, taskRetryHttp, taskRetryReceipt } = fixtures
  const calls = []
  const session = { actorId: 'U-1' }
  const app = await createHttpApp(undefined, {
    resolveSession: () => session,
    retryTask: async (receivedSession, input, metadata) => {
      calls.push({ session: receivedSession, input, metadata })
      if (input.reason === 'conflict') throw new PlatformError('EXECUTION_NOT_RETRYABLE')
      return taskRetryReceipt
    },
  })
  t.after(() => app.close())
  const url = retryRouteUrl(taskRetry.input)
  const accepted = await app.inject({
    method: taskRetryHttp.method, url, headers: taskRetryHttp.headers, payload: taskRetry.input,
  })
  assert.equal(accepted.statusCode, 202)
  assert.deepEqual(retryTaskReceiptSchema.parse(accepted.json()), taskRetryReceipt)
  assert.deepEqual(calls, [{
    session, input: taskRetry.input,
    metadata: { request_id: taskRetry.request_id, idempotency_key: taskRetry.idempotency_key },
  }])

  // The route validates the envelope, path selectors and strict body before reaching the service.
  for (const [request, status, code] of [
    [{ headers: { 'x-request-id': taskRetry.request_id }, payload: taskRetry.input }, 400, 'MALFORMED_REQUEST'],
    [{ headers: taskRetryHttp.headers, payload: { ...taskRetry.input, owner_id: 'U-2' } }, 400, 'MALFORMED_REQUEST'],
    [{ url: retryTaskHttp.path.replace(':turn_id', 'U-9').replace(':task_id', taskRetry.input.task_id),
      headers: taskRetryHttp.headers, payload: taskRetry.input }, 400, 'MALFORMED_REQUEST'],
    [{ headers: taskRetryHttp.headers, payload: { ...taskRetry.input, reason: 'conflict' } }, 409, 'EXECUTION_NOT_RETRYABLE'],
  ]) {
    const response = await app.inject({ method: taskRetryHttp.method, url, ...request })
    assert.equal(response.statusCode, status)
    assert.equal(apiErrorSchema.parse(response.json()).code, code)
  }
  assert.equal(calls.length, 2)

  const noSession = await createHttpApp(undefined, { resolveSession: () => undefined, retryTask: async () => taskRetryReceipt })
  t.after(() => noSession.close())
  const denied = await noSession.inject({
    method: taskRetryHttp.method, url, headers: taskRetryHttp.headers, payload: taskRetry.input,
  })
  assert.equal(denied.statusCode, 401)
  assert.equal(apiErrorSchema.parse(denied.json()).code, 'SESSION_EXPIRED')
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
