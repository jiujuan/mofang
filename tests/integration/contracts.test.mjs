import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createHttpApp } from '../../apps/platform-host/dist/transports/http/index.mjs'
import { createDesktopDispatch, createHandlerTable } from '../../apps/platform-host/dist/desktop-dispatch.mjs'
import {
  apiErrorSchema, identityCurrentHttp, retryTaskHttp, retryTaskReceiptSchema, runtimeDiagnosticsHttp,
  runtimeDiagnosticsResultSchema, submitTaskHttp, submitTaskRequestSchema, submitTaskResponseSchema,
  switchRoleHttp, taskContextHttp, taskContextResultSchema, toolsListHttp,
  approvalsListHttp, approvalGetHttp, approvalDecideHttp, auditListHttp,
} from '../../packages/contracts/dist/public/index.js'
import { PlatformError } from '../../packages/platform-core/dist/index.js'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

test('the default OpenAPI document includes only enabled routes', async t => {
  const app = await createHttpApp()
  t.after(() => app.close())
  // OpenAPI renders path parameters with braces while the contract keeps the Fastify :param form.
  const retryOpenApiPath = retryTaskHttp.path.replace(':task_id', '{task_id}').replace(':turn_id', '{turn_id}')
  const contextOpenApiPath = taskContextHttp.path.replace(':task_id', '{task_id}')
  const approvalOpenApiPath = approvalGetHttp.path.replace(':approval_id', '{approval_id}')
  const decideOpenApiPath = approvalDecideHttp.path.replace(':approval_id', '{approval_id}')
  assert.deepEqual(Object.keys(app.swagger().paths), [
    '/health', retryOpenApiPath, contextOpenApiPath, runtimeDiagnosticsHttp.path,
    identityCurrentHttp.path, switchRoleHttp.path, toolsListHttp.path,
    approvalsListHttp.path, approvalOpenApiPath, decideOpenApiPath, auditListHttp.path,
  ])
  assert.equal(app.swagger().paths[retryOpenApiPath].post.operationId, retryTaskHttp.operation.name)
  assert.equal(app.swagger().paths[contextOpenApiPath].get.operationId, taskContextHttp.operation.name)
  assert.equal(app.swagger().paths[runtimeDiagnosticsHttp.path].get.operationId, runtimeDiagnosticsHttp.operation.name)
  assert.equal(app.swagger().paths[identityCurrentHttp.path].get.operationId, identityCurrentHttp.operation.name)
  assert.equal(app.swagger().paths[switchRoleHttp.path].post.operationId, switchRoleHttp.operation.name)
  assert.equal(app.swagger().paths[toolsListHttp.path].get.operationId, toolsListHttp.operation.name)
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tasks' })).statusCode, 404)
  // Without a wired task service the registered retry route fails closed with a typed error.
  const unconfigured = await app.inject({
    method: retryTaskHttp.method, url: retryRouteUrl(fixtures.taskRetry.input),
    headers: fixtures.taskRetryHttp.headers, payload: fixtures.taskRetry.input,
  })
  assert.equal(unconfigured.statusCode, 403)
  assert.equal(apiErrorSchema.parse(unconfigured.json()).code, 'CAPABILITY_REQUIRED')
  // The provenance query fails closed the same way until the host injects its service.
  const unconfiguredContext = await app.inject({
    method: taskContextHttp.method, url: taskContextRouteUrl(fixtures.taskContext.task_id),
  })
  assert.equal(unconfiguredContext.statusCode, 403)
  assert.equal(apiErrorSchema.parse(unconfiguredContext.json()).code, 'CAPABILITY_REQUIRED')
  const unconfiguredDiagnostics = await app.inject({
    method: runtimeDiagnosticsHttp.method, url: runtimeDiagnosticsHttp.path + '?diagnostic_id=diag-17',
  })
  assert.equal(unconfiguredDiagnostics.statusCode, 403)
  assert.equal(apiErrorSchema.parse(unconfiguredDiagnostics.json()).code, 'CAPABILITY_REQUIRED')
  const unconfiguredIdentity = await app.inject({
    method: identityCurrentHttp.method, url: identityCurrentHttp.path,
  })
  assert.equal(unconfiguredIdentity.statusCode, 403)
  assert.equal(apiErrorSchema.parse(unconfiguredIdentity.json()).code, 'CAPABILITY_REQUIRED')
  const unconfiguredSwitch = await app.inject({
    method: switchRoleHttp.method, url: switchRoleHttp.path,
    headers: fixtures.identitySwitchRoleHttp.headers, payload: fixtures.identitySwitchRole.input,
  })
  assert.equal(unconfiguredSwitch.statusCode, 403)
  assert.equal(apiErrorSchema.parse(unconfiguredSwitch.json()).code, 'CAPABILITY_REQUIRED')
  const unconfiguredTools = await app.inject({ method: toolsListHttp.method, url: toolsListHttp.path })
  assert.equal(unconfiguredTools.statusCode, 403)
  assert.equal(apiErrorSchema.parse(unconfiguredTools.json()).code, 'CAPABILITY_REQUIRED')
})

test('the identity HTTP routes return current roles and map switch errors to statuses', async t => {
  const session = { actorId: 'U-17' }
  const calls = []
  const app = await createHttpApp({
    resolveSession: () => session,
    platform: {
      currentIdentity: received => {
        calls.push({ current: received })
        return fixtures.identityCurrent
      },
      switchRole: (received, input, metadata) => {
        calls.push({ session: received, input, metadata })
        if (input.role === 'Approver' && input.expected_revision === 99) throw new PlatformError('ROLE_NOT_HELD')
        if (input.expected_revision === 42) throw new PlatformError('REVISION_CONFLICT')
        return fixtures.identitySwitched
      },
    },
  })
  t.after(() => app.close())
  const current = await app.inject({ method: identityCurrentHttp.method, url: identityCurrentHttp.path })
  assert.equal(current.statusCode, 200)
  assert.deepEqual(current.json(), fixtures.identityCurrent)
  const headers = fixtures.identitySwitchRoleHttp.headers
  const switched = await app.inject({
    method: switchRoleHttp.method, url: switchRoleHttp.path, headers, payload: fixtures.identitySwitchRole.input,
  })
  assert.equal(switched.statusCode, 200)
  assert.deepEqual(switched.json(), fixtures.identitySwitched)
  assert.deepEqual(calls.at(-1), {
    session, input: fixtures.identitySwitchRole.input,
    metadata: { request_id: fixtures.identitySwitchRole.request_id, idempotency_key: fixtures.identitySwitchRole.idempotency_key },
  })

  for (const [request, status, code] of [
    [{ headers: { 'x-request-id': headers['x-request-id'] }, payload: fixtures.identitySwitchRole.input }, 400, 'MALFORMED_REQUEST'],
    [{ headers, payload: { ...fixtures.identitySwitchRole.input, actor_id: 'U-1' } }, 400, 'MALFORMED_REQUEST'],
    [{ headers, payload: { ...fixtures.identitySwitchRole.input, expected_revision: 0 } }, 400, 'MALFORMED_REQUEST'],
    [{ headers, payload: { ...fixtures.identitySwitchRole.input, expected_revision: 99, role: 'Approver' } }, 409, 'ROLE_NOT_HELD'],
    [{ headers, payload: { ...fixtures.identitySwitchRole.input, expected_revision: 42 } }, 409, 'REVISION_CONFLICT'],
  ]) {
    const response = await app.inject({ method: switchRoleHttp.method, url: switchRoleHttp.path, ...request })
    assert.equal(response.statusCode, status)
    assert.equal(apiErrorSchema.parse(response.json()).code, code)
  }
  const extraQuery = await app.inject({
    method: identityCurrentHttp.method, url: identityCurrentHttp.path + '?account_id=U-1',
  })
  assert.equal(extraQuery.statusCode, 400)
  assert.equal(apiErrorSchema.parse(extraQuery.json()).code, 'MALFORMED_REQUEST')

  const noSession = await createHttpApp({
    platform: {
      currentIdentity: () => fixtures.identityCurrent,
      switchRole: () => fixtures.identitySwitched,
    },
  })
  t.after(() => noSession.close())
  const expiredCurrent = await noSession.inject({ method: identityCurrentHttp.method, url: identityCurrentHttp.path })
  assert.equal(expiredCurrent.statusCode, 401)
  assert.equal(apiErrorSchema.parse(expiredCurrent.json()).code, 'SESSION_EXPIRED')
  const expiredSwitch = await noSession.inject({
    method: switchRoleHttp.method, url: switchRoleHttp.path, headers, payload: fixtures.identitySwitchRole.input,
  })
  assert.equal(expiredSwitch.statusCode, 401)
  assert.equal(apiErrorSchema.parse(expiredSwitch.json()).code, 'SESSION_EXPIRED')
})

const taskContextRouteUrl = taskId => taskContextHttp.path.replace(':task_id', taskId)

const retryRouteUrl = input => retryTaskHttp.path
  .replace(':task_id', input.task_id).replace(':turn_id', input.turn_id)

test('the tasks.retry HTTP route accepts 202 receipts and maps platform errors to statuses', async t => {
  const { taskRetry, taskRetryHttp, taskRetryReceipt } = fixtures
  const calls = []
  const session = { actorId: 'U-1' }
  const app = await createHttpApp({
    resolveSession: () => session,
    tasks: {
      retryTask: async (receivedSession, input, metadata) => {
        calls.push({ session: receivedSession, input, metadata })
        if (input.reason === 'conflict') throw new PlatformError('EXECUTION_NOT_RETRYABLE')
        return taskRetryReceipt
      },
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

  const noSession = await createHttpApp({
    resolveSession: () => undefined,
    tasks: { retryTask: async () => taskRetryReceipt },
  })
  t.after(() => noSession.close())
  const denied = await noSession.inject({
    method: taskRetryHttp.method, url, headers: taskRetryHttp.headers, payload: taskRetry.input,
  })
  assert.equal(denied.statusCode, 401)
  assert.equal(apiErrorSchema.parse(denied.json()).code, 'SESSION_EXPIRED')
})

test('the tasks.context HTTP route returns 200 provenance and maps errors', async t => {
  const { taskContext } = fixtures
  const calls = []
  const session = { actorId: 'U-1' }
  const app = await createHttpApp({
    resolveSession: () => session,
    tasks: {
      taskContext: (receivedSession, input) => {
        calls.push({ session: receivedSession, input })
        if (input.execution_id === 'E-missing') throw new PlatformError('RESOURCE_NOT_FOUND')
        if (input.execution_id === 'E-denied') throw new PlatformError('ACCESS_DENIED')
        return taskContext
      },
    },
  })
  t.after(() => app.close())
  const url = taskContextRouteUrl(taskContext.task_id)
  const response = await app.inject({
    method: taskContextHttp.method, url, headers: { 'x-request-id': 'req-context' },
  })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(taskContextResultSchema.parse(response.json()), taskContext)
  assert.deepEqual(calls, [{ session, input: { task_id: taskContext.task_id } }])

  // Selectors travel as query parameters and are validated before reaching the service.
  const selected = await app.inject({
    method: taskContextHttp.method, url: `${url}?turn_id=U-2&execution_id=E-17`,
  })
  assert.equal(selected.statusCode, 200)
  assert.deepEqual(calls.at(-1).input, { task_id: taskContext.task_id, turn_id: 'U-2', execution_id: 'E-17' })
  for (const [requestUrl, status, code] of [
    [`${url}?owner_id=U-2`, 400, 'MALFORMED_REQUEST'],
    [`${url}?turn_id=bad%20id`, 400, 'MALFORMED_REQUEST'],
    [`${url}?execution_id=E-missing`, 404, 'RESOURCE_NOT_FOUND'],
    [`${url}?execution_id=E-denied`, 403, 'ACCESS_DENIED'],
  ]) {
    const failure = await app.inject({ method: taskContextHttp.method, url: requestUrl })
    assert.equal(failure.statusCode, status)
    assert.equal(apiErrorSchema.parse(failure.json()).code, code)
  }

  const noSession = await createHttpApp({
    resolveSession: () => undefined, tasks: { taskContext: () => taskContext },
  })
  t.after(() => noSession.close())
  const expired = await noSession.inject({ method: taskContextHttp.method, url })
  assert.equal(expired.statusCode, 401)
  assert.equal(apiErrorSchema.parse(expired.json()).code, 'SESSION_EXPIRED')
})

test('the runtime.diagnostics HTTP route validates selectors and maps platform errors', async t => {
  const session = { actorId: 'U-1', instanceId: 'I-1' }
  const calls = []
  const app = await createHttpApp({
    resolveSession: () => session,
    tasks: {
      runtimeDiagnostics: (receivedSession, input) => {
        calls.push({ session: receivedSession, input })
        if (input.diagnostic_id === 'diag-missing') throw new PlatformError('RESOURCE_NOT_FOUND')
        return fixtures.runtimeDiagnostics
      },
    },
  })
  t.after(() => app.close())
  const response = await app.inject({
    method: runtimeDiagnosticsHttp.method,
    url: runtimeDiagnosticsHttp.path + '?diagnostic_id=diag-17',
  })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(runtimeDiagnosticsResultSchema.parse(response.json()), fixtures.runtimeDiagnostics)
  assert.deepEqual(calls.at(-1).input, { diagnostic_id: 'diag-17' })

  for (const [query, status, code] of [
    ['?diagnostic_id=diag-17&instance_id=I-1', 400, 'MALFORMED_REQUEST'],
    ['?diagnostic_id=', 400, 'MALFORMED_REQUEST'],
    ['?diagnostic_id=diag-missing', 404, 'RESOURCE_NOT_FOUND'],
  ]) {
    const failure = await app.inject({ method: runtimeDiagnosticsHttp.method, url: runtimeDiagnosticsHttp.path + query })
    assert.equal(failure.statusCode, status)
    assert.equal(apiErrorSchema.parse(failure.json()).code, code)
  }
  const noSessionApp = await createHttpApp({
    tasks: { runtimeDiagnostics: () => fixtures.runtimeDiagnostics },
  })
  t.after(() => noSessionApp.close())
  const expired = await noSessionApp.inject({
    method: runtimeDiagnosticsHttp.method, url: runtimeDiagnosticsHttp.path + '?instance_id=I-1',
  })
  assert.equal(expired.statusCode, 401)
  assert.equal(apiErrorSchema.parse(expired.json()).code, 'SESSION_EXPIRED')
})

test('an isolated HTTP route and IPC envelopes agree on v1 acceptance and errors', async t => {
  const ipc = submitTaskRequestSchema.parse(fixtures.submit)
  const bound = submitTaskRequestSchema.parse({
    ...fixtures.submit, input: { ...fixtures.submit.input, model_binding_id: 'binding-2' },
  })
  const { method, path, operation, headers, successStatus } = submitTaskHttp
  let expectedInput = ipc.input
  let result = { status: successStatus, body: fixtures.receipt }
  const app = await createHttpApp({ routes: async routes => {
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
  } })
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

test('desktop dispatch and HTTP routes run the same handler table with matching outcomes', async t => {
  const session = { actorId: 'U-1' }
  const table = createHandlerTable({
    platform: { currentIdentity: () => fixtures.identityCurrent },
    tasks: {
      retryTask: async (_session, input) => {
        if (input.reason === 'conflict') throw new PlatformError('EXECUTION_NOT_RETRYABLE')
        return fixtures.taskRetryReceipt
      },
    },
  })
  const generation = randomUUID()
  const app = await createHttpApp({ table, resolveSession: () => session })
  t.after(() => app.close())
  const dispatch = createDesktopDispatch({
    platform: {}, authorize: () => ({ actorId: session.actorId }), newId: randomUUID, table,
  })
  const desktop = async (operation, input, attempt = {}) => (await dispatch({
    kind: 'desktop.request', version: 1, id: randomUUID(), generation,
    request_id: randomUUID(), operation, input, ...attempt,
  }, session, generation)).response

  const currentHttp = await app.inject({ method: identityCurrentHttp.method, url: identityCurrentHttp.path })
  const currentDesktop = await desktop('identity.current', {})
  assert.equal(currentHttp.statusCode, 200)
  assert.equal(currentDesktop.ok, true)
  assert.deepEqual(currentHttp.json(), fixtures.identityCurrent)
  assert.deepEqual(currentDesktop.data, fixtures.identityCurrent)

  const { taskRetry, taskRetryHttp, taskRetryReceipt } = fixtures
  const url = retryRouteUrl(taskRetry.input)
  const retryHttp = await app.inject({
    method: taskRetryHttp.method, url, headers: taskRetryHttp.headers, payload: taskRetry.input,
  })
  const retryDesktop = await desktop('tasks.retry', taskRetry.input, { idempotency_key: taskRetry.idempotency_key })
  assert.equal(retryHttp.statusCode, 202)
  assert.equal(retryDesktop.ok, true)
  assert.deepEqual(retryTaskReceiptSchema.parse(retryHttp.json()), taskRetryReceipt)
  assert.deepEqual(retryDesktop.data, taskRetryReceipt)

  const conflictHttp = await app.inject({
    method: taskRetryHttp.method, url, headers: taskRetryHttp.headers,
    payload: { ...taskRetry.input, reason: 'conflict' },
  })
  const conflictDesktop = await desktop('tasks.retry', { ...taskRetry.input, reason: 'conflict' },
    { idempotency_key: taskRetry.idempotency_key })
  assert.equal(conflictHttp.statusCode, 409)
  assert.equal(apiErrorSchema.parse(conflictHttp.json()).code, 'EXECUTION_NOT_RETRYABLE')
  assert.equal(conflictDesktop.ok, false)
  assert.equal(conflictDesktop.error.code, 'EXECUTION_NOT_RETRYABLE')

  // The same table without a retry handler fails closed on both transports.
  const unconfigured = createHandlerTable({ platform: { currentIdentity: () => fixtures.identityCurrent } })
  const bareApp = await createHttpApp({ table: unconfigured, resolveSession: () => session })
  t.after(() => bareApp.close())
  const bareDispatch = createDesktopDispatch({
    platform: {}, authorize: () => ({ actorId: session.actorId }), newId: randomUUID, table: unconfigured,
  })
  const missingHttp = await bareApp.inject({
    method: taskRetryHttp.method, url, headers: taskRetryHttp.headers, payload: taskRetry.input,
  })
  const missingDesktop = (await bareDispatch({
    kind: 'desktop.request', version: 1, id: randomUUID(), generation,
    request_id: randomUUID(), operation: 'tasks.retry', input: taskRetry.input,
    idempotency_key: taskRetry.idempotency_key,
  }, session, generation)).response
  assert.equal(missingHttp.statusCode, 403)
  assert.equal(apiErrorSchema.parse(missingHttp.json()).code, 'CAPABILITY_REQUIRED')
  assert.equal(missingDesktop.ok, false)
  assert.equal(missingDesktop.error.code, 'CAPABILITY_REQUIRED')
})
