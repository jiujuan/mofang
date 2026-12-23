// Contract tests for runtime.overview / runtime.reprobe whitelist DTOs, enums, consistency and HTTP mappings.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as api from '@mofang/contracts/public'
import v1 from '../fixtures/contracts/v1.json' with { type: 'json' }

const engine = v1.runtimeOverview.engines[0]
const model = v1.runtimeOverview.models[0]

test('runtime overview v1 fixtures round-trip without dropping or adding fields', () => {
  assert.deepEqual(api.runtimeOverviewResultSchema.parse(v1.runtimeOverview), v1.runtimeOverview)
  assert.deepEqual(api.runtimeOverviewOperation.output.parse(v1.runtimeOverview), v1.runtimeOverview)
  assert.deepEqual(api.runtimeReprobeResultSchema.parse(v1.runtimeReprobe), v1.runtimeReprobe)
  assert.deepEqual(api.runtimeReprobeResultSchema.parse(v1.runtimeReprobeFailed), v1.runtimeReprobeFailed)
  assert.deepEqual(api.runtimeReprobeHttp.headers.parse(v1.runtimeReprobeHttp.headers), v1.runtimeReprobeHttp.headers)
  assert.deepEqual(api.runtimeOverviewOperation.input.parse({}), {})
  assert.deepEqual(api.runtimeReprobeOperation.input.parse({}), {})
})

test('operation and HTTP mappings expose Admin overview query and idempotent reprobe command', () => {
  assert.equal(api.runtimeOverviewOperation.name, 'runtime.overview')
  assert.equal(api.runtimeOverviewOperation.kind, 'query')
  assert.equal(api.runtimeOverviewOperation.idempotency, 'none')
  assert.equal(api.runtimeOverviewOperation.output, api.runtimeOverviewResultSchema)
  assert.equal(api.runtimeOverviewHttp.operation, api.runtimeOverviewOperation)
  assert.equal(api.runtimeOverviewHttp.method, 'GET')
  assert.equal(api.runtimeOverviewHttp.path, '/api/v1/runtime/overview')
  assert.equal(api.runtimeOverviewHttp.successStatus, 200)

  assert.equal(api.runtimeReprobeOperation.name, 'runtime.reprobe')
  assert.equal(api.runtimeReprobeOperation.kind, 'command')
  assert.equal(api.runtimeReprobeOperation.idempotency, 'required')
  assert.equal(api.runtimeReprobeOperation.error, api.runtimeOverviewOperation.error)
  assert.equal(api.runtimeReprobeHttp.operation, api.runtimeReprobeOperation)
  assert.equal(api.runtimeReprobeHttp.method, 'POST')
  assert.equal(api.runtimeReprobeHttp.path, '/api/v1/runtime/reprobe')
  assert.equal(api.runtimeReprobeHttp.successStatus, 200)
  assert.notEqual(api.runtimeOverviewHttp.path, api.runtimeReprobeHttp.path)
  assert.equal(api.runtimeReprobeHttp.headers.safeParse({ 'x-request-id': 'req-1' }).success, false)
  assert.equal(api.runtimeReprobeHttp.headers.safeParse({
    'x-request-id': 'req-1', 'idempotency-key': 'bad key',
  }).success, false)

  for (const code of [
    'MALFORMED_REQUEST', 'SESSION_EXPIRED', 'ACCESS_DENIED', 'ROLE_FORBIDDEN', 'CAPABILITY_REQUIRED',
    'KEY_CONFLICT', 'PLATFORM_UNAVAILABLE', 'PLATFORM_TIMEOUT', 'INTERNAL_ERROR',
  ]) {
    assert.ok(api.operationErrorCodes.includes(code), code)
  }
  assert.equal(api.operationHttpStatus.ROLE_FORBIDDEN, 403)
  assert.equal(api.operationHttpStatus.KEY_CONFLICT, 409)
  assert.equal(api.operationHttpStatus.PLATFORM_UNAVAILABLE, 503)
})

test('inputs are strict empty objects and reject role or target overrides', () => {
  for (const bad of [{ engine: 'pi' }, { refresh: true }, { actor_id: 'U-1' }, { path: '/tmp' }, null, []]) {
    assert.equal(api.runtimeOverviewOperation.input.safeParse(bad).success, false)
    assert.equal(api.runtimeReprobeOperation.input.safeParse(bad).success, false)
  }
  assert.equal(api.runtimeOverviewHttp.query.safeParse({}).success, true)
  assert.equal(api.runtimeOverviewHttp.query.safeParse({ engine: 'pi' }).success, false)
})

test('engine and model schemas reject raw logs, credentials, host paths, prompt bodies and other extra keys', () => {
  for (const extra of [
    { raw_log: 'stderr text' }, { stderr: 'boom' }, { credential: 'token-secret' }, { api_key: 'sk-live' },
    { host_path: '/Users/me/.local/share/magpie' }, { origin: 'http://127.0.0.1:8080' }, { accountPin: 'deepseek/u1' },
    { capabilities: { input: 'native' } }, { goal: 'private task body' },
  ]) {
    assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, ...extra }).success, false, JSON.stringify(extra))
  }
  for (const extra of [
    { raw_log: 'stderr' }, { credential: 'secret' }, { token: 'secret' }, { host_path: 'D:/work/repo' },
    { goal: 'secret task goal' }, { instructions: 'system prompt' }, { message: 'user body' }, { accountPin: 'pin' },
  ]) {
    assert.equal(api.runtimeModelReferenceSchema.safeParse({ ...model, ...extra }).success, false, JSON.stringify(extra))
  }
  for (const extra of [{ raw_logs: [] }, { credential: 'x' }, { host_path: '/tmp' }, { goal: 'x' }]) {
    assert.equal(api.runtimeOverviewResultSchema.safeParse({ ...v1.runtimeOverview, ...extra }).success, false)
  }

  // Exact key sets document the public whitelist.
  assert.deepEqual(Object.keys(engine).sort(), [
    'adapter_version', 'can_toggle', 'diagnostic_id', 'engine', 'impact', 'probed_at',
    'protocol_version', 'status', 'status_reason', 'toggle_note', 'version',
  ].sort())
  assert.deepEqual(Object.keys(model).sort(), [
    'cooldown_until', 'diagnostic_id', 'model', 'model_label', 'provider', 'provider_label',
    'reason', 'route', 'runtime', 'scope', 'status',
  ].sort())
})

test('engine and model status vocabularies accept only contract values', () => {
  for (const status of ['ready', 'degraded', 'unavailable', 'incompatible']) {
    assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, status }).success, true, status)
  }
  for (const status of ['active', 'degraded_engine', 'healthy', 'disabled']) {
    assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, status }).success, false)
  }
  for (const engineName of ['pi', 'codex', 'magpie']) {
    assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, engine: engineName }).success, true)
  }
  assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, engine: 'ollama' }).success, false)

  const validByStatus = {
    available: { ...model, status: 'available' },
    catalog_only: { ...model, status: 'catalog_only' },
    inference_verified: { ...model, status: 'inference_verified' },
    cooldown: v1.runtimeOverview.models[1],
    restricted: { ...model, status: 'restricted', reason: 'permission_denied', scope: 'route' },
  }
  for (const [status, sample] of Object.entries(validByStatus)) {
    assert.equal(api.runtimeModelReferenceSchema.safeParse(sample).success, true, status)
  }
  for (const status of ['ok', 'cooling', 'unavailable', 'verified']) {
    assert.equal(api.runtimeModelReferenceSchema.safeParse({ ...model, status }).success, false)
  }
})

test('version, timestamp, route and cross-field consistency constraints are enforced', () => {
  for (const version of ['1.10', 'v1.10.0', '1.10.0\n', '1.10.0-rc.1', '1.10.0;rm']) {
    assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, version }).success, false, version)
  }
  assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, version: null }).success, true)
  assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, probed_at: 'yesterday' }).success, false)
  assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, status_reason: 'stderr: boom' }).success, false)
  assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, impact: '' }).success, false)
  assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, impact: 'x'.repeat(201) }).success, false)
  assert.equal(api.runtimeEngineOverviewSchema.safeParse({ ...engine, toggle_note: '' }).success, false)

  assert.equal(api.runtimeModelReferenceSchema.safeParse({ ...model, route: 'auto/agnes-2.5-flash' }).success, false)
  assert.equal(api.runtimeModelReferenceSchema.safeParse({ ...model, route: 'other/agnes-2.5-flash' }).success, false)
  assert.equal(api.runtimeModelReferenceSchema.safeParse({ ...model, runtime: 'magpie' }).success, false)
  assert.equal(api.runtimeModelReferenceSchema.safeParse({
    ...v1.runtimeOverview.models[1], cooldown_until: null,
  }).success, false)
  assert.equal(api.runtimeModelReferenceSchema.safeParse({ ...model, status: 'restricted' }).success, false)

  const overview = v1.runtimeOverview
  assert.equal(api.runtimeOverviewResultSchema.safeParse({ ...overview, engines: overview.engines.slice(0, 2) }).success, false)
  assert.equal(api.runtimeOverviewResultSchema.safeParse({
    ...overview, engines: [overview.engines[0], overview.engines[0], overview.engines[2]],
  }).success, false)
  assert.equal(api.runtimeOverviewResultSchema.safeParse({
    ...overview, models: [model, model],
  }).success, false)
  assert.equal(api.runtimeOverviewResultSchema.safeParse({
    ...overview, models: [model, { ...model, runtime: 'codex' }],
  }).success, true)
  assert.equal(api.runtimeOverviewResultSchema.safeParse({ ...overview, probed_at: null }).success, true)

  for (const bad of [
    { ...v1.runtimeReprobe, probe_ok: false, failure_code: null },
    { ...v1.runtimeReprobe, probe_ok: true, failure_code: 'PLATFORM_UNAVAILABLE' },
    { ...v1.runtimeReprobeFailed, failure_code: 'MODEL_ACCESS_RESTRICTED' },
    { ...v1.runtimeReprobe, extra: true },
  ]) {
    assert.equal(api.runtimeReprobeResultSchema.safeParse(bad).success, false)
  }
})
