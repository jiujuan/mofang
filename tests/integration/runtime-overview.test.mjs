import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  apiErrorSchema, runtimeOverviewResultSchema, runtimeOverviewHttp, runtimeReprobeHttp, runtimeReprobeResultSchema,
} from '@mofang/contracts/public'
import { runtimeMatrixByKind } from '@mofang/contracts/internal'
import { createHttpApp } from '@mofang/platform-host/http'
import { createHostFixture } from '../support/host-fixture.mjs'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

const route = 'agnes-cn/agnes-2.5-flash'
const allRoutes = [
  'deepseek/deepseek-flash', 'deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4-pro',
  'deepseek/deepseek-v4-pro[1M]', 'agnes-cn/agnes-2.5-flash', 'agnes-cn/agnes-3.0-flash', 'agnes/agnes-3.0-flash',
]
const secretGoal = '请处理 BODY-MARKER-99 凭证 sk-live-SECRET99 路径 /Users/admin/private/key.pem'
const secretMarkers = ['BODY-MARKER-99', 'sk-live-SECRET99', '/Users/admin/private/key.pem', 'RAW-STDERR-SECRET']
const forbiddenKeys = ['raw_log', 'stderr', 'credential', 'api_key', 'host_path', 'goal', 'instructions', 'message']

const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })

function engineProbe(runtime, patch = {}) {
  const version = runtime === 'pi' ? '1.10.0' : '0.171.0'
  return {
    status: 'ready', version, engine: runtime === 'pi' ? 'pi_rpc' : 'codex_app_server',
    engine_version: version, adapter_version: '1.0.0', protocol_version: '1',
    capabilities: { ...runtimeMatrixByKind[runtime].capabilities },
    health: 'available', compatible: true, ...patch,
  }
}

function readyProbe(patch = {}) {
  return {
    runtime: engineProbe('pi'),
    gateway: {
      status: 'ready', version: '2.3.4',
      routes: allRoutes.map(item => ({ route: item, routing: 'exact' })),
    },
    engines: { pi: engineProbe('pi'), codex: engineProbe('codex') },
    ...patch,
  }
}

function tableCounts(env) {
  return env.sql(db => {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all()
    const counts = {}
    for (const { name } of tables) counts[name] = db.prepare(`SELECT count(*) AS n FROM "${name}"`).get().n
    return counts
  })
}

async function switchRole(host, role, key) {
  const current = await host.call('identity.current', {})
  assert.ok(current.ok, JSON.stringify(current.error))
  if (current.data.active_role === role) return current.data
  const switched = await host.call('identity.switchRole', {
    role, expected_revision: current.data.revision,
  }, metadata(key))
  assert.ok(switched.ok, JSON.stringify(switched.error))
  return switched.data
}

async function submitTask(host, goal) {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const response = await host.call('tasks.submit', {
    workspace_id: host.workspace, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal, input_refs: [],
  }, metadata('submit-' + randomUUID()))
  assert.ok(response.ok, JSON.stringify(response.error))
  return response.data
}

function findModel(overview, runtime, targetRoute) {
  return overview.models.find(item => item.runtime === runtime && item.route === targetRoute)
}

function findEngine(overview, engine) {
  return overview.engines.find(item => item.engine === engine)
}

test('runtime.overview projects Admin health, model states and redacted diagnostics with zero writes', async t => {
  const env = await createHostFixture(t, {
    prefix: 'mofang-runtime-overview-', role: 'Member', presets: ['pi', 'codex'], probe: readyProbe(),
  })
  const host = env.open()
  const receipt = await submitTask(host, secretGoal)
  await switchRole(host, 'Admin', 'switch-admin-overview')
  const probesBefore = env.probes()
  const outgoingBefore = env.outgoing.length
  const countsBefore = tableCounts(env)

  const first = await host.call('runtime.overview', {})
  assert.ok(first.ok, JSON.stringify(first.error))
  assert.equal(env.probes(), probesBefore + 1, 'first overview runs one read-only probe')
  const overview = runtimeOverviewResultSchema.parse(first.data)

  assert.deepEqual(overview.engines.map(item => item.engine), ['pi', 'codex', 'magpie'])
  assert.deepEqual(overview.engines.map(item => item.status), ['ready', 'ready', 'ready'])
  assert.equal(findEngine(overview, 'pi').version, '1.10.0')
  assert.equal(findEngine(overview, 'codex').version, '0.171.0')
  assert.equal(findEngine(overview, 'magpie').version, '2.3.4')
  assert.equal(overview.probed_at, new Date(env.now()).toISOString())
  for (const engine of overview.engines) {
    assert.equal(engine.probed_at, overview.probed_at)
    assert.equal(engine.can_toggle, false)
    assert.ok(engine.impact.length > 0)
    assert.ok(engine.toggle_note.length > 0)
    assert.deepEqual(Object.keys(engine).sort(), [
      'adapter_version', 'can_toggle', 'diagnostic_id', 'engine', 'impact', 'probed_at',
      'protocol_version', 'status', 'status_reason', 'toggle_note', 'version',
    ])
  }
  assert.equal(findEngine(overview, 'pi').diagnostic_id, receipt.diagnostic_id)
  assert.equal(findEngine(overview, 'magpie').diagnostic_id, receipt.diagnostic_id)
  assert.equal(findEngine(overview, 'codex').diagnostic_id, null)

  assert.equal(overview.models.length, 14)
  assert.ok(overview.models.every(item => item.status === 'catalog_only' && item.reason === null))
  assert.equal(findModel(overview, 'pi', route).diagnostic_id, receipt.diagnostic_id)
  assert.equal(findModel(overview, 'codex', route).diagnostic_id, null)
  for (const model of overview.models) {
    assert.deepEqual(Object.keys(model).sort(), [
      'cooldown_until', 'diagnostic_id', 'model', 'model_label', 'provider', 'provider_label',
      'reason', 'route', 'runtime', 'scope', 'status',
    ])
  }

  // Cached snapshot is reused by subsequent overview reads without re-probing.
  const second = await host.call('runtime.overview', {})
  assert.ok(second.ok)
  assert.deepEqual(second.data, overview)
  assert.equal(env.probes(), probesBefore + 1)

  // Overview itself writes nothing to any table, sends no worker inference commands, and leaks no secrets.
  assert.deepEqual(tableCounts(env), countsBefore)
  assert.equal(env.outgoing.length, outgoingBefore)
  const json = JSON.stringify(overview)
  for (const marker of secretMarkers) assert.equal(json.includes(marker), false, marker)
  for (const key of forbiddenKeys) assert.equal(json.includes(`"${key}":`), false, key)
})

test('non-Admin roles and non-strict inputs fail closed with zero writes and zero probes', async t => {
  const env = await createHostFixture(t, {
    prefix: 'mofang-runtime-forbidden-', role: 'Member', presets: ['pi'], probe: readyProbe(),
  })
  const host = env.open()

  for (const role of ['Member', 'Builder', 'Approver']) {
    const current = await switchRole(host, role, 'switch-' + role)
    assert.equal(current.capabilities.includes('runtime.manage'), false)
    const countsBefore = tableCounts(env)
    const probesBefore = env.probes()
    const outgoingBefore = env.outgoing.length

    const overview = await host.call('runtime.overview', {})
    assert.equal(overview.ok, false)
    assert.equal(overview.error.code, 'ROLE_FORBIDDEN')

    const reprobe = await host.call('runtime.reprobe', {}, metadata('denied-' + role))
    assert.equal(reprobe.ok, false)
    assert.equal(reprobe.error.code, 'ROLE_FORBIDDEN')

    await assert.rejects(host.runtime.overview(host.session, {}), error => error.code === 'ROLE_FORBIDDEN')
    await assert.rejects(
      host.runtime.reprobe(host.session, {}, metadata('direct-' + role)),
      error => error.code === 'ROLE_FORBIDDEN',
    )

    assert.deepEqual(tableCounts(env), countsBefore)
    assert.equal(env.probes(), probesBefore)
    assert.equal(env.outgoing.length, outgoingBefore)
  }

  await switchRole(host, 'Admin', 'switch-back-admin')
  const adminCounts = tableCounts(env)
  const adminProbes = env.probes()
  assert.equal((await host.call('runtime.overview', { refresh: true })).error.code, 'MALFORMED_REQUEST')
  assert.equal((await host.call('runtime.reprobe', { runtime: 'pi' }, metadata('extra-input'))).error.code, 'MALFORMED_REQUEST')
  assert.equal((await host.call('runtime.reprobe', {})).error.code, 'MALFORMED_REQUEST')
  await assert.rejects(
    host.runtime.reprobe(host.session, {}, { request_id: randomUUID(), idempotency_key: '   ' }),
    error => error.code === 'MALFORMED_REQUEST',
  )
  assert.deepEqual(tableCounts(env), adminCounts)
  assert.equal(env.probes(), adminProbes)
})

test('model restrictions project cooldown, shared quota and gateway cooldown with Magpie degradation', async t => {
  const env = await createHostFixture(t, {
    prefix: 'mofang-runtime-cooldown-', role: 'Admin', presets: ['pi'], probe: readyProbe(),
  })
  const host = env.open()

  const initial = runtimeOverviewResultSchema.parse(await host.runtime.overview(host.session, {}))
  assert.ok(initial.models.every(item => item.status === 'catalog_only'))
  const probesAfterInitial = env.probes()

  const routeUntil = env.now() + 60_000
  const sharedUntil = env.now() + 30_000
  env.sql(db => {
    db.prepare('INSERT INTO model_restrictions (scope, target, reason, until_ms) VALUES (?, ?, ?, ?)')
      .run('route', route, 'rate_limited', routeUntil)
    db.prepare('INSERT INTO model_restrictions (scope, target, reason, until_ms) VALUES (?, ?, ?, ?)')
      .run('shared_quota', JSON.stringify(['deepseek/deepseek-flash', 'deepseek/deepseek-v4-flash']), 'quota_exhausted', sharedUntil)
  })

  // Restrictions are read fresh from storage even while the last-good probe snapshot is reused.
  const cooled = await host.runtime.overview(host.session, {})
  assert.equal(env.probes(), probesAfterInitial)
  const cooledRoute = findModel(cooled, 'pi', route)
  assert.equal(cooledRoute.status, 'cooldown')
  assert.equal(cooledRoute.reason, 'rate_limited')
  assert.equal(cooledRoute.scope, 'route')
  assert.equal(cooledRoute.cooldown_until, new Date(routeUntil).toISOString())
  const shared = findModel(cooled, 'pi', 'deepseek/deepseek-v4-flash')
  assert.equal(shared.status, 'restricted')
  assert.equal(shared.reason, 'quota_exhausted')
  assert.equal(shared.scope, 'shared_quota')
  assert.equal(shared.cooldown_until, new Date(sharedUntil).toISOString())
  assert.equal(findEngine(cooled, 'magpie').status, 'ready')

  const gatewayUntil = env.now() + 120_000
  env.sql(db => db.prepare('INSERT INTO model_restrictions (scope, target, reason, until_ms) VALUES (?, ?, ?, ?)')
    .run('gateway', '*', 'rate_limited', gatewayUntil))
  const gatewayCooling = await host.runtime.overview(host.session, {})
  const magpie = findEngine(gatewayCooling, 'magpie')
  assert.equal(magpie.status, 'degraded')
  assert.equal(magpie.status_reason, 'gateway_cooldown')
  const unaffectedRoute = findModel(gatewayCooling, 'pi', 'agnes-cn/agnes-3.0-flash')
  assert.equal(unaffectedRoute.status, 'cooldown')
  assert.equal(unaffectedRoute.scope, 'gateway')
  assert.equal(unaffectedRoute.cooldown_until, new Date(gatewayUntil).toISOString())
})

test('incompatible and degraded components are probe facts (probe_ok true), not probe link failures', async t => {
  const degradedProbe = readyProbe({
    engines: {
      pi: engineProbe('pi', { health: 'degraded' }),
      codex: engineProbe('codex', { compatible: false }),
    },
  })
  const env = await createHostFixture(t, {
    prefix: 'mofang-runtime-incompatible-', role: 'Admin', presets: ['pi', 'codex'], probe: degradedProbe,
  })
  const host = env.open()

  const result = runtimeReprobeResultSchema.parse(
    (await host.call('runtime.reprobe', {}, metadata('incompat-1'))).data,
  )
  assert.equal(result.probe_ok, true)
  assert.equal(result.failure_code, null)
  assert.equal(findEngine(result.overview, 'pi').status, 'degraded')
  assert.equal(findEngine(result.overview, 'pi').status_reason, 'health_degraded')
  assert.equal(findEngine(result.overview, 'codex').status, 'incompatible')
  assert.equal(findEngine(result.overview, 'codex').status_reason, 'incompatible')
  assert.equal(findEngine(result.overview, 'magpie').status, 'ready')
  assert.equal(findModel(result.overview, 'pi', route).status, 'restricted')
  assert.equal(findModel(result.overview, 'pi', route).reason, 'runtime_incompatible')
  assert.equal(findModel(result.overview, 'codex', route).status, 'restricted')
  assert.equal(findModel(result.overview, 'codex', route).reason, 'runtime_incompatible')

  env.setProbe(readyProbe({
    gateway: { status: 'incompatible', reason: 'unsupported_version' },
  }))
  const gatewayMismatch = runtimeReprobeResultSchema.parse(
    (await host.call('runtime.reprobe', {}, metadata('incompat-2'))).data,
  )
  assert.equal(gatewayMismatch.probe_ok, true)
  assert.equal(findEngine(gatewayMismatch.overview, 'magpie').status, 'incompatible')
  assert.equal(findEngine(gatewayMismatch.overview, 'magpie').status_reason, 'unsupported_version')
  assert.equal(findModel(gatewayMismatch.overview, 'pi', route).reason, 'gateway_unavailable')
})

test('reprobe failure retains last-good state and probed_at, writes audit, dedupes keys and sends no inference', async t => {
  const env = await createHostFixture(t, {
    prefix: 'mofang-runtime-reprobe-', role: 'Admin', presets: ['pi'], probe: readyProbe(),
  })
  const host = env.open()
  const outgoingBefore = env.outgoing.length

  const first = runtimeReprobeResultSchema.parse(
    (await host.call('runtime.reprobe', {}, metadata('reprobe-k1'))).data,
  )
  assert.equal(first.probe_ok, true)
  const t0Iso = new Date(env.now()).toISOString()
  assert.equal(first.overview.probed_at, t0Iso)

  env.advance(10_000)
  env.setProbe({ runtime: { status: 'unavailable' }, gateway: { status: 'unavailable', reason: 'worker_unavailable' } })
  const brokenLink = runtimeReprobeResultSchema.parse(
    (await host.call('runtime.reprobe', {}, metadata('reprobe-k2'))).data,
  )
  assert.equal(brokenLink.probe_ok, false)
  assert.equal(brokenLink.failure_code, 'PLATFORM_UNAVAILABLE')
  assert.equal(brokenLink.overview.probed_at, t0Iso)
  assert.deepEqual(brokenLink.overview.engines, first.overview.engines)
  assert.deepEqual(brokenLink.overview.models, first.overview.models)

  env.advance(5_000)
  env.useProbe(async () => { throw new Error('RAW-STDERR-SECRET /host/private stderr') })
  const thrown = runtimeReprobeResultSchema.parse(
    (await host.call('runtime.reprobe', {}, metadata('reprobe-k3'))).data,
  )
  assert.equal(thrown.probe_ok, false)
  assert.equal(thrown.failure_code, 'PLATFORM_UNAVAILABLE')
  assert.equal(thrown.overview.probed_at, t0Iso)
  for (const marker of secretMarkers) assert.equal(JSON.stringify(thrown).includes(marker), false)

  const recovered = readyProbe()
  recovered.gateway.version = '2.4.0'
  env.setProbe(recovered)
  env.advance(5_000)
  const fourth = runtimeReprobeResultSchema.parse(
    (await host.call('runtime.reprobe', {}, metadata('reprobe-k4'))).data,
  )
  assert.equal(fourth.probe_ok, true)
  assert.equal(fourth.failure_code, null)
  assert.equal(fourth.overview.probed_at, new Date(env.now()).toISOString())
  assert.notEqual(fourth.overview.probed_at, t0Iso)
  assert.equal(findEngine(fourth.overview, 'magpie').version, '2.4.0')

  // Same idempotency key with a new request_id replays the receipt without re-probing or rewriting storage.
  env.advance(60_000)
  env.setProbe({ runtime: { status: 'unavailable' }, gateway: { status: 'unavailable', reason: 'worker_unavailable' } })
  const probesBeforeReplay = env.probes()
  const countsBeforeReplay = tableCounts(env)
  const replay = await host.call('runtime.reprobe', {}, metadata('reprobe-k4'))
  assert.ok(replay.ok, JSON.stringify(replay.error))
  assert.deepEqual(replay.data, fourth)
  assert.equal(env.probes(), probesBeforeReplay)
  assert.deepEqual(tableCounts(env), countsBeforeReplay)
  assert.equal(env.outgoing.length, outgoingBefore)

  const audit = env.sql(db => db.prepare(
    "SELECT outcome, reason_code, object_type FROM audit_entries WHERE operation = 'runtime.reprobe' ORDER BY created_at, rowid",
  ).all())
  assert.deepEqual(audit, [
    { outcome: 'succeeded', reason_code: 'read_only_probe', object_type: 'runtime' },
    { outcome: 'failed', reason_code: 'PLATFORM_UNAVAILABLE', object_type: 'runtime' },
    { outcome: 'failed', reason_code: 'PLATFORM_UNAVAILABLE', object_type: 'runtime' },
    { outcome: 'succeeded', reason_code: 'read_only_probe', object_type: 'runtime' },
  ])
  const receipts = env.sql(db => db.prepare(
    "SELECT count(*) AS n FROM requests WHERE operation = 'runtime.reprobe'",
  ).get().n)
  assert.equal(receipts, 4)
})

test('HTTP routes serve Admin overview/reprobe, fail closed when unconfigured and map non-Admin to 403', async t => {
  const env = await createHostFixture(t, {
    prefix: 'mofang-runtime-http-', role: 'Admin', presets: ['pi'], probe: readyProbe(),
  })
  const host = env.open()

  const unconfigured = await createHttpApp()
  t.after(() => unconfigured.close())
  const unconfiguredGet = await unconfigured.inject({ method: runtimeOverviewHttp.method, url: runtimeOverviewHttp.path })
  assert.equal(unconfiguredGet.statusCode, 403)
  assert.equal(apiErrorSchema.parse(unconfiguredGet.json()).code, 'CAPABILITY_REQUIRED')
  const unconfiguredPost = await unconfigured.inject({
    method: runtimeReprobeHttp.method, url: runtimeReprobeHttp.path,
    headers: fixtures.runtimeReprobeHttp.headers, payload: {},
  })
  assert.equal(unconfiguredPost.statusCode, 403)
  assert.equal(apiErrorSchema.parse(unconfiguredPost.json()).code, 'CAPABILITY_REQUIRED')

  const app = await createHttpApp({ resolveSession: () => host.session, runtime: host.runtime })
  t.after(() => app.close())

  const overviewRes = await app.inject({ method: runtimeOverviewHttp.method, url: runtimeOverviewHttp.path })
  assert.equal(overviewRes.statusCode, 200)
  const overview = runtimeOverviewResultSchema.parse(overviewRes.json())
  assert.equal(overview.engines.length, 3)
  assert.notEqual(overview.probed_at, null)

  const headers = { 'x-request-id': randomUUID(), 'idempotency-key': 'http-reprobe-' + randomUUID() }
  const reprobeRes = await app.inject({
    method: runtimeReprobeHttp.method, url: runtimeReprobeHttp.path, headers, payload: {},
  })
  assert.equal(reprobeRes.statusCode, 200)
  assert.equal(runtimeReprobeResultSchema.parse(reprobeRes.json()).probe_ok, true)
  const replayRes = await app.inject({
    method: runtimeReprobeHttp.method, url: runtimeReprobeHttp.path, headers, payload: {},
  })
  assert.deepEqual(replayRes.json(), reprobeRes.json())

  const missingHeaders = await app.inject({
    method: runtimeReprobeHttp.method, url: runtimeReprobeHttp.path, payload: {},
  })
  assert.equal(missingHeaders.statusCode, 400)
  assert.equal(apiErrorSchema.parse(missingHeaders.json()).code, 'MALFORMED_REQUEST')
  const extraBody = await app.inject({
    method: runtimeReprobeHttp.method, url: runtimeReprobeHttp.path,
    headers: { 'x-request-id': randomUUID(), 'idempotency-key': 'http-extra-' + randomUUID() },
    payload: { runtime: 'pi' },
  })
  assert.equal(extraBody.statusCode, 400)

  await switchRole(host, 'Member', 'http-switch-member')
  const probesBeforeDenied = env.probes()
  const forbiddenGet = await app.inject({ method: runtimeOverviewHttp.method, url: runtimeOverviewHttp.path })
  assert.equal(forbiddenGet.statusCode, 403)
  assert.equal(apiErrorSchema.parse(forbiddenGet.json()).code, 'ROLE_FORBIDDEN')
  const forbiddenPost = await app.inject({
    method: runtimeReprobeHttp.method, url: runtimeReprobeHttp.path,
    headers: { 'x-request-id': randomUUID(), 'idempotency-key': 'http-member-' + randomUUID() },
    payload: {},
  })
  assert.equal(forbiddenPost.statusCode, 403)
  assert.equal(apiErrorSchema.parse(forbiddenPost.json()).code, 'ROLE_FORBIDDEN')
  assert.equal(env.probes(), probesBeforeDenied)
})
