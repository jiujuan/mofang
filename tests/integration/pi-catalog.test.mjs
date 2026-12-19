import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { agentRunSummaryOperation, listAgentsOperation } from '../../packages/contracts/dist/public/index.js'
import { createLocalIdentity, createPiCatalog, createPlatform, initializePiPreset } from '../../packages/platform-core/dist/index.js'
import { probePiCatalog } from '../../packages/runtime/dist/runner/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'
import { createDesktopDispatch } from '../../apps/platform-host/dist/desktop-dispatch.mjs'

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const cn25 = 'agnes-cn/agnes-2.5-flash'
const cn30 = 'agnes-cn/agnes-3.0-flash'
const agnes30 = 'agnes/agnes-3.0-flash'
const plugin25 = 'agnes-plugin/agnes-2.5-flash'
const plugin30 = 'agnes-plugin/agnes-3.0-flash'
const ds41 = 'deepseek/deepseek-flash'
const dsFlash = 'deepseek/deepseek-v4-flash'
const dsPro = 'deepseek/deepseek-v4-pro'
const dsPro1m = 'deepseek/deepseek-v4-pro[1M]'
const ready = (routes = [cn25, cn30, agnes30, plugin25, plugin30], routing = 'exact') => ({
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: routes.map(route => ({ route, routing })) },
})
const http = (status, fields) => ({ source: 'gateway_http', status, ...fields })
const hash = value => createHash('sha256').update(value).digest('hex')

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-pi-catalog-'))
  const filename = join(folder, 'catalog.sqlite')
  let now = Date.UTC(2026, 11, 14)
  let storage
  let state = ready()
  let probes = 0
  // Apply the two T04 migrations first, then reopen with T05.
  const journal = JSON.parse(await readFile(join(migrations, 'meta', '_journal.json'), 'utf8'))
  const old = join(folder, 'old')
  await mkdir(join(old, 'meta'), { recursive: true })
  journal.entries = journal.entries.slice(0, 2)
  await Promise.all([
    ...journal.entries.map(({ tag }) => cp(join(migrations, tag + '.sql'), join(old, tag + '.sql'))),
    writeFile(join(old, 'meta', '_journal.json'), JSON.stringify(journal)),
  ])
  const control = {
    advance: ms => { now += ms },
    setProbe(value) { state = value },
    probes: () => probes,
    now: () => now,
  }
  t.after(async () => {
    storage?.close()
    await rm(folder, { recursive: true, force: true })
  })
  const identityFor = current => createLocalIdentity({
    read: current.identity, transaction: current.transaction, clock: control.now, newId: randomUUID, verify: () => true,
  })
  const previousStorage = openStorage(filename, old)
  const previousIdentity = identityFor(previousStorage)
  const instanceId = previousIdentity.prepare().instanceId
  const actorId = randomUUID()
  const credentialRef = randomUUID()
  const proof = { instanceId, credentialRef, publicKey: 'P'.repeat(60), signature: '', pending: true }
  previousStorage.close()
  // The T04 schema predates active_role, so bind the legacy account with raw SQL instead of current code.
  const legacy = new Database(filename)
  legacy.pragma('foreign_keys = ON')
  const legacyNow = control.now()
  legacy.transaction(() => {
    legacy.prepare('UPDATE local_identity SET credential_ref = ?, public_key = ? WHERE singleton = 1')
      .run(credentialRef, proof.publicKey)
    legacy.prepare(`INSERT INTO users (id, login_name, display_name, credential_ref, status, auth_version, revision, created_at)
      VALUES (?, 'local', '本机用户', ?, 'active', 1, 1, ?)`).run(actorId, credentialRef, legacyNow)
    legacy.prepare(`INSERT INTO user_roles (user_id, role, assigned_by, assigned_at) VALUES (?, 'Admin', ?, ?)`)
      .run(actorId, actorId, legacyNow)
    legacy.prepare(`INSERT INTO platform_state (singleton, instance_id, first_admin_id, initialized_at, security_epoch)
      VALUES (1, ?, ?, ?, 1)`).run(instanceId, actorId, legacyNow)
    legacy.prepare(`INSERT INTO workspaces (id, owner_id, name, is_default, revision, created_at, updated_at)
      VALUES (?, ?, '默认空间', 1, 1, ?, ?)`).run(randomUUID(), actorId, legacyNow, legacyNow)
  })()
  legacy.close()
  const previousSession = { instanceId, actorId, credentialRef, authVersion: 1, securityEpoch: 1 }
  function open(policy) {
    storage?.close()
    storage = openStorage(filename, migrations)
    const deps = { transaction: storage.transaction, clock: control.now, newId: randomUUID, hash }
    const identity = identityFor(storage)
    const session = identity.authenticate(randomUUID(), proof)
    assert.deepEqual(session, previousSession)
    const version = initializePiPreset(deps, session, policy)
    const catalog = createPiCatalog({
      ...deps, probe: async () => { probes++; return typeof state === 'function' ? state() : state },
    })
    const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, deps)
    const dispatch = createDesktopDispatch({ platform, authorize: identity.authorize, newId: randomUUID, catalog })
    const generation = randomUUID()
    const send = async (operation, input, actor = session) => (await dispatch({
      version: 1, generation, id: randomUUID(), request_id: randomUUID(),
      kind: 'desktop.request', operation, input,
    }, actor, generation)).response
    return {
      version, catalog, session, send,
      summary: (refresh = false) => catalog.getAgentRunSummary(session, { agent_id: 'pi', refresh }),
    }
  }
  function inspect(fn) {
    const db = new Database(filename)
    db.pragma('foreign_keys = ON')
    try { return fn(db) } finally { db.close() }
  }
  return { open, control, inspect }
}

const byRoute = (summary, route) => summary.model_candidates.find(item => item.selection.route === route)
const selection = (summary, route) => ({
  agent_id: summary.agent_id, agent_version_id: summary.agent_version_id, model_binding_id: byRoute(summary, route).model_binding_id,
})

test('T04 migration upgrades, preset is idempotent and a policy change retains pinned routes and task references', async t => {
  const { open, inspect, control } = await fixture(t)
  const first = open()
  const summary = await first.summary()
  const original = selection(summary, cn25)
  const pin = await first.catalog.resolveBinding(first.session, original)
  assert.equal(pin.route, cn25)
  assert.equal(pin.provider, 'agnes-cn')
  assert.equal(pin.model, 'agnes-2.5-flash')
  assert.deepEqual(summary.required_deliveries, [{ key: 'result', name: 'result.md' }])
  assert.deepEqual(summary.capabilities.allowed_tools, [])
  const saved = inspect(db => {
    const owner = first.session.actorId
    const workspace = db.prepare('SELECT id FROM workspaces').get().id
    db.prepare(`INSERT INTO requests (id, actor_id, operation, idempotency_key, request_hash, resource_id, receipt_json, accepted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run('req-1', owner, 'tasks.submit', 'key', 'hash', 'task-1', '{}', control.now())
    db.prepare(`INSERT INTO tasks (id, request_id, owner_id, workspace_id, agent_version_id, goal, diagnostic_id, accepted_at, updated_at)
      VALUES ('task-1', 'req-1', ?, ?, ?, 'goal', 'diag-1', ?, ?)`).run(owner, workspace, first.version, control.now(), control.now())
    return db.prepare('SELECT * FROM agent_versions WHERE id = ?').get(first.version)
  })
  assert.equal(open().version, first.version)
  const policy = { schema_version: 1, default_binding_id: null, candidates: [
    { id: 'agnes-cn-25-flash', provider: 'agnes-cn', model: 'agnes-2.5-flash', route: cn25 },
    { id: 'plugin-25-flash', provider: 'agnes-plugin', model: 'agnes-2.5-flash', route: plugin25 },
  ] }
  const revised = open(policy)
  assert.notEqual(revised.version, first.version)
  const current = await revised.summary()
  assert.deepEqual(current.model_candidates.map(candidate => candidate.selection.route), [cn25, plugin25])
  await assert.rejects(revised.catalog.resolveBinding(revised.session, original), { code: 'VERSION_CHANGED' })
  await assert.rejects(revised.catalog.resolveBinding(revised.session, {
    ...original, agent_version_id: revised.version,
  }), { code: 'INVALID_MODEL_BINDING' })
  await assert.rejects(revised.catalog.resolveBinding(revised.session, {
    ...selection(current, cn25), model_binding_id: agnes30,
  }), { code: 'INVALID_MODEL_BINDING' })
  assert.deepEqual(await revised.catalog.recheckPinnedBinding(revised.session, pin), pin)
  await assert.rejects(revised.catalog.recheckPinnedBinding(revised.session, { ...pin, route: cn30 }), { code: 'INVALID_MODEL_BINDING' })
  control.setProbe(ready([cn30]))
  await assert.rejects(revised.catalog.recheckPinnedBinding(revised.session, pin), { access: {
    state: 'unavailable', reason: 'model_unavailable', scope: 'route', cooldown_until: null,
  } })
  inspect(db => {
    assert.deepEqual(db.prepare('SELECT * FROM agent_versions WHERE id = ?').get(first.version), saved)
    assert.equal(db.prepare("SELECT agent_version_id FROM tasks WHERE id = 'task-1'").get().agent_version_id, first.version)
    assert.deepEqual(db.prepare('SELECT kind, count(*) AS n FROM catalog_versions GROUP BY kind ORDER BY kind').all(),
      [{ kind: 'model', n: 2 }, { kind: 'profile', n: 1 }])
    assert.equal(db.prepare("SELECT count(*) AS n FROM agent_bindings WHERE kind = 'model'").get().n, 2)
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  })
  assert.equal(open(policy).version, revised.version)
  assert.throws(() => open({ ...policy, candidates: [
    { id: 'auto', provider: 'auto', model: 'agnes-2.5-flash', route: 'auto/agnes-2.5-flash' },
  ] }))
})

test('DeepSeek candidates lead the catalog with V4.1 Flash first, including the bracketed 1M route', async t => {
  const { open, control } = await fixture(t)
  const host = open()
  control.setProbe(ready([ds41, dsFlash, dsPro, dsPro1m, cn25, cn30, agnes30]))
  const summary = await host.summary(true)
  assert.deepEqual(summary.model_candidates.map(candidate => candidate.selection.route),
    [ds41, dsFlash, dsPro, dsPro1m, cn25, cn30, agnes30])
  assert.deepEqual(summary.model_candidates.slice(0, 4).map(candidate => candidate.selection.model_label),
    ['DeepSeek-V4.1-Flash', 'DeepSeek V4 Flash', 'DeepSeek V4 Pro', 'DeepSeek V4 Pro [1M]'])
  assert.deepEqual(summary.providers.map(provider => provider.label), ['DeepSeek', 'agnes-cn', 'agnes'])
  assert.equal(summary.model_candidates[0].model_binding_id, summary.default_model_binding_id)
  assert.equal(byRoute(summary, dsPro1m).selection.model, 'deepseek-v4-pro[1M]')
  const pin = await host.catalog.resolveBinding(host.session, selection(summary, dsPro1m))
  assert.equal(pin.route, dsPro1m)
})

test('authenticated IPC groups the visible allowlist, merges refreshes and expires the cache', async t => {
  const { open, control } = await fixture(t)
  const host = open()
  const list = await host.send(listAgentsOperation.name, {})
  assert.deepEqual(list.data, { items: [{ agent_id: 'pi', agent_version_id: host.version, label: 'Pi' }], next_cursor: null })
  assert.equal((await host.send('models.list', {})).error.code, 'CAPABILITY_REQUIRED')
  const args = { agent_id: 'pi', refresh: true }
  assert.equal((await host.send(agentRunSummaryOperation.name, args, null)).error.code, 'SESSION_EXPIRED')
  assert.equal((await host.send(agentRunSummaryOperation.name, { ...args, route: cn25 })).error.code, 'MALFORMED_REQUEST')
  assert.equal((await host.send(agentRunSummaryOperation.name, { agent_id: 'codex' })).error.code, 'RESOURCE_NOT_FOUND')
  assert.equal(control.probes(), 0)
  const [first, second] = await Promise.all([host.send(agentRunSummaryOperation.name, args), host.send(agentRunSummaryOperation.name, args)])
  assert.equal(control.probes(), 1)
  assert.deepEqual(first.data, second.data)
  assert.deepEqual(first.data.providers.map(p => [p.provider, p.model_binding_ids.length]), [['agnes-cn', 2], ['agnes', 1]])
  assert.deepEqual(first.data.model_candidates.map(c => c.selection.route), [cn25, cn30, agnes30])
  assert.ok(first.data.model_candidates.every(c => c.access.verification === 'catalog_only'))
  assert.equal(first.data.default_model_binding_id, null)
  control.setProbe(ready([agnes30, agnes30]))
  assert.equal((await host.summary()).model_candidates.length, 3)
  control.advance(60_000)
  assert.deepEqual((await host.summary()).model_candidates.map(c => c.selection.route), [agnes30])
  control.setProbe(ready([]))
  assert.deepEqual((await host.summary(true)).model_candidates, [])
  control.setProbe({ ...ready(), gateway: { status: 'unavailable', reason: 'catalog_unavailable' } })
  assert.deepEqual((await host.summary(true)).environment,
    { runtime: 'ready', gateway: 'unavailable', gateway_reason: 'catalog_unavailable' })
  control.setProbe({ ...ready(), runtime: { status: 'incompatible' } })
  assert.equal(byRoute(await host.summary(true), cn25).access.reason, 'runtime_incompatible')
  for (const routing of ['unsafe', 'unverified']) {
    control.setProbe(ready([cn25], routing))
    const model = await host.summary(true)
    assert.equal(byRoute(model, cn25).access.reason, 'routing_' + routing)
    await assert.rejects(host.catalog.resolveBinding(host.session, selection(model, cn25)), { code: 'MODEL_ACCESS_RESTRICTED' })
  }
})

test('trusted failures and time evidence drive persisted route, group and gateway restrictions', async t => {
  const { open, control, inspect } = await fixture(t)
  let host = open()
  const summary = await host.summary()
  const pin = await host.catalog.resolveBinding(host.session, selection(summary, cn25))
  const record = (route, evidence) => host.catalog.recordAccessFailure(route, evidence)
  const access = async route => byRoute(await host.summary(true), route).access
  for (const [status, reason] of [[401, 'authentication_failed'], [403, 'permission_denied'], [404, 'model_unavailable']]) {
    assert.equal(record(agnes30, http(status)), reason)
    assert.deepEqual(await access(agnes30), { state: 'unavailable', scope: 'route', reason, cooldown_until: null })
    assert.equal((await access(cn25)).state, 'available')
    host.catalog.recordVerifiedAccess(agnes30)
    assert.equal((await access(agnes30)).verification, 'inference_verified')
  }
  assert.equal(record(agnes30, http(503, { retryAfter: '7200' })), 'request_failed')
  assert.equal(record(agnes30, { source: 'unstructured', status: 429, retryAfter: '7200' }), 'request_failed')
  assert.equal((await access(agnes30)).verification, 'catalog_only')
  assert.equal(record(agnes30, http(402, { quotaResetAt: 'tomorrow' })), 'quota_exhausted')
  assert.equal((await access(agnes30)).cooldown_until, null)
  host.catalog.recordVerifiedAccess(agnes30)
  const reset = new Date(control.now() + 40_000).toISOString()
  assert.equal(record(agnes30, http(429, { errorCode: 'insufficient_quota', quotaResetAt: reset })), 'quota_exhausted')
  assert.equal((await access(agnes30)).cooldown_until, reset)
  const until = new Date(control.now() + 90_000).toISOString()
  record(cn25, http(429, { retryAfter: '90', scope: { kind: 'shared_quota', routes: [cn30, cn25] } }))
  record(cn30, http(429, { retryAfter: '80', scope: { kind: 'shared_quota', routes: [cn25, cn30] } }))
  const group = { state: 'cooldown', reason: 'rate_limited', scope: 'shared_quota', cooldown_until: until }
  assert.deepEqual(await access(cn25), group)
  assert.deepEqual(await access(cn30), group)
  await assert.rejects(host.catalog.resolveBinding(host.session, selection(summary, cn25)), { access: group })
  host = open()
  assert.deepEqual(await access(cn30), group)
  await assert.rejects(host.catalog.recheckPinnedBinding(host.session, pin), { access: group })
  control.advance(40_000)
  assert.equal((await access(agnes30)).state, 'available')
  control.advance(50_000)
  assert.deepEqual(await host.catalog.recheckPinnedBinding(host.session, pin), pin)
  assert.equal((await access(cn30)).state, 'available')
  assert.equal(inspect(db => db.prepare('SELECT count(*) AS n FROM model_restrictions').get().n), 0)
  const retryDate = new Date(control.now() + 25_000)
  record(cn25, http(429, { retryAfter: retryDate.toUTCString(), scope: { kind: 'route' } }))
  assert.equal((await access(cn25)).cooldown_until, retryDate.toISOString())
  assert.equal((await access(cn30)).state, 'available')
  record(cn25, http(429, { retryAfter: '9999999999' }))
  assert.deepEqual(await access(agnes30), { state: 'cooldown', reason: 'rate_limited', scope: 'gateway',
    cooldown_until: new Date(control.now() + 60_000).toISOString() })
})

test('Worker read-only discovery follows port changes, keeps a distinct routing state and sends zero inference requests', async t => {
  let modelIds = [cn25, cn30, agnes30, plugin25, plugin30, cn25, 'auto/agnes-3.0-flash', 'agnes/agnes-2.5-flash', 'a/?b']
  const methods = []
  let version = '0.1.6465'
  let rewrite = false
  let fallback = false
  let accountCount = 1
  let missing = false
  let redirect = false
  let oversized = false
  const originFor = async () => {
    const server = createServer((request, response) => {
      const url = new URL(request.url, 'http://127.0.0.1')
      methods.push([request.method, url.pathname])
      response.setHeader('content-type', 'application/json')
      if (url.pathname === '/api/hello') response.end(JSON.stringify({ name: 'magpie', version }))
      else if (url.pathname === '/v1/models' && missing) response.writeHead(404).end()
      else if (url.pathname === '/v1/models' && redirect) response.writeHead(302, { location: '/must-not-follow' }).end()
      else if (url.pathname === '/v1/models' && oversized) response.end(' '.repeat(2 * 1024 * 1024 + 1))
      else if (url.pathname === '/v1/models') response.end(JSON.stringify({ data: modelIds.map(id => ({ id })) }))
      else if (url.pathname === '/v1/magpie/accounts') {
        const provider = url.searchParams.get('provider')
        response.end(JSON.stringify({ data: Array.from({ length: accountCount }, () => ({ provider, on: true, pin: provider + '/private' })) }))
      } else response.writeHead(500).end()
    }).listen(0, '127.0.0.1')
    t.after(() => server.close())
    await once(server, 'listening')
    return 'http://127.0.0.1:' + server.address().port
  }
  let origin = await originFor()
  const options = {
    run: async ([cmd, flag, value]) => {
      if (cmd === '--version') return 'magpie ' + version
      if (cmd === 'status' && flag === '--json') return JSON.stringify({ running: true, version, url: origin })
      if (cmd === 'provider' && flag === 'fallback') return value === 'agnes' && fallback
        ? 'Agnes falls back to agnes-cn/agnes-3.0-flash' : 'Agnes has no fallback · command'
      if (cmd === 'model' && flag === 'wire') return (rewrite && value === cn25 ? 'different-model' : value.split('/')[1]) + ' · what the provider is asked for'
      assert.fail('Unexpected command')
    },
    find: async () => ({ version: '1.10.0', entry: 'pi-cli-entry' }),
    check: async (_pi, args) => { assert.equal(args.onRequest, undefined); assert.notEqual(args.origin, origin) },
  }
  const probe = () => probePiCatalog(options)
  const first = await probe()
  assert.deepEqual(first.gateway.routes, ready().gateway.routes)
  assert.doesNotMatch(JSON.stringify(first), /private|127\.0\.0\.1|pi-cli-entry/)
  rewrite = fallback = true
  const altered = await probe()
  assert.deepEqual(altered.gateway.routes.filter(entry => entry.routing === 'unsafe').map(entry => entry.route), [cn25, agnes30])
  accountCount = 2
  assert.ok((await probe()).gateway.routes.every(entry => entry.routing === 'unsafe'))
  origin = await originFor()
  modelIds = [cn30]
  assert.deepEqual((await probe()).gateway.routes.map(entry => entry.route), [cn30])
  modelIds = []
  assert.deepEqual((await probe()).gateway.routes, [])
  missing = true
  assert.equal((await probe()).gateway.reason, 'catalog_unavailable')
  missing = false
  redirect = true
  assert.equal((await probe()).gateway.status, 'unavailable')
  redirect = false
  oversized = true
  assert.equal((await probe()).gateway.reason, 'catalog_unavailable')
  oversized = false
  // 契约制：高于下限的未知新版本无需改代码即自动放行，身份/目录契约仍由探测判定。
  version = '0.1.9999'
  assert.equal((await probe()).gateway.status, 'ready')
  // 低于下限或缺省版本仍被拒绝，保留兼容性边界。
  version = '0.1.6377'
  assert.equal((await probe()).gateway.reason, 'unsupported_version')
  version = '0.1.6465'
  const contacted = methods.length
  origin = 'http://127.0.0.1@outside.invalid:3425'
  assert.equal((await probe()).gateway.reason, 'unsafe_address')
  assert.equal(methods.length, contacted)
  assert.ok(methods.every(([method, path]) => method === 'GET' &&
    ['/api/hello', '/v1/models', '/v1/magpie/accounts'].includes(path)))
  assert.equal((await probePiCatalog({ ...options, find: async () => null })).runtime.status, 'missing')
  // 契约制：高于下限的未知新版本自动 ready，低于下限仍 incompatible。
  assert.equal((await probePiCatalog({ ...options, find: async () => ({ version: '1.11.0' }) })).runtime.status, 'ready')
  assert.equal((await probePiCatalog({ ...options, find: async () => ({ version: '1.9.0' }) })).runtime.status, 'incompatible')
  assert.equal((await probePiCatalog({ ...options, check: async () => { throw new Error('rpc rejected') } })).runtime.status, 'unavailable')
})
