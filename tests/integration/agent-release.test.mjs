import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { createDesktopDispatch } from '../../apps/platform-host/dist/desktop-dispatch.mjs'
import {
  createLocalIdentity, createPiCatalog, createPlatform, createTaskOperations, initializePiPreset, initializeToolCatalog,
} from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const route = 'agnes-cn/agnes-2.5-flash'
const hash = content => createHash('sha256').update(content).digest('hex')
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}
const profileSpec = timeout => JSON.stringify({
  schema_version: 1, runtime: 'pi', gateway: 'magpie', supports_interrupt: true,
  approval_mode: 'none', allowed_tools: [], network: 'gateway_only', execution_timeout_ms: timeout,
})
const policySpec = ({ id = 'candidate-1', provider = 'agnes-cn', model = 'agnes-2.5-flash', route: selectedRoute = route } = {}) =>
  JSON.stringify({ schema_version: 1, default_binding_id: id, candidates: [{ id, provider, model, route: selectedRoute }] })
const deliverySpec = [{ key: 'result', name: 'result.md', required: true }]

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-agent-release-'))
  const filename = join(folder, 'agent-release.sqlite')
  const openStorages = []
  let time = Date.UTC(2026, 11, 15, 1, 0, 0)
  let proof
  let probes = 0
  t.after(async () => {
    for (const storage of openStorages.reverse()) storage.close()
    await rm(folder, { recursive: true, force: true })
  })
  function open() {
    const storage = openStorage(filename, migrations)
    openStorages.push(storage)
    const deps = { transaction: storage.transaction, clock: () => time, newId: randomUUID, hash }
    const identity = createLocalIdentity({ ...deps, read: storage.identity, verify: () => true })
    proof ??= {
      instanceId: identity.prepare().instanceId, credentialRef: randomUUID(),
      publicKey: 'P'.repeat(60), signature: '', pending: true,
    }
    const session = identity.authenticate(randomUUID(), proof)
    assert.ok(session)
    initializePiPreset(deps, session)
    initializeToolCatalog(deps, session)
    const catalog = createPiCatalog({ ...deps, probe: async () => { probes++; return catalogReady } })
    const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, deps)
    const task = createTaskOperations({ ...deps, catalog })
    const dispatch = createDesktopDispatch({ platform, authorize: identity.authorize, newId: randomUUID, catalog, tasks: task })
    const generation = randomUUID()
    // Publishing requires the Builder or Admin active role; start each host in Builder.
    const account = storage.identity.account()
    if (account && account.activeRole !== 'Builder') {
      storage.transaction(tx => tx.identity.switchActiveRole({
        actorId: session.actorId, role: 'Builder', expectedRevision: account.revision,
      }))
    }
    return {
      storage, session, catalog, task,
      now: () => time, sql,
      workspace: storage.workspaces.findDefault(session.actorId).id,
      async call(operation, input, attempt, actor = session) {
        return (await dispatch({
          kind: 'desktop.request', version: 1, id: randomUUID(), generation,
          request_id: randomUUID(), operation, input, ...attempt,
        }, actor, generation)).response
      },
    }
  }
  function sql(run) {
    const db = new Database(filename)
    db.pragma('foreign_keys = ON')
    try { return run(db) } finally { db.close() }
  }
  const counts = () => sql(db => ['agents', 'catalog_entries', 'catalog_versions', 'agent_versions',
    'agent_bindings', 'requests', 'tasks'].map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n))
  return {
    open, sql, counts, probes: () => probes,
    now: () => time, advance: ms => { time += ms },
  }
}

function seedCatalog(host, {
  entryId, versionId, kind, label = entryId, status = 'enabled', spec, createdBy, createdAt = host.now(),
}) {
  host.sql(db => {
    db.prepare(`INSERT INTO catalog_entries (id, kind, name, status, revision, created_at)
      VALUES (?, ?, ?, ?, 1, ?)`).run(entryId, kind, label, status, createdAt)
    db.prepare(`INSERT INTO catalog_versions (id, entry_id, kind, version_no, spec_json, digest, created_by, created_at)
      VALUES (?, ?, ?, 1, ?, ?, ?, ?)`).run(versionId, entryId, kind, spec, hash(spec), createdBy, createdAt)
  })
}

function publishInput(profileVersionId, modelPolicyVersionId, overrides = {}) {
  return {
    agent_id: 'researcher',
    name: '研究助手',
    profile_version_id: profileVersionId,
    model_policy_version_id: modelPolicyVersionId,
    delivery_spec: deliverySpec,
    ...overrides,
  }
}

function seedAgentCatalog(host, { timeout = 120_000, profileEntry = 'profile-custom', profileVersion = 'profile-v1',
  modelEntry = 'model-custom', modelVersion = 'model-v1', profileSpecValue = profileSpec(timeout),
  policySpecValue = policySpec(), profileStatus = 'enabled', modelStatus = 'enabled',
} = {}) {
  const actor = host.session.actorId
  seedCatalog(host, {
    entryId: profileEntry, versionId: profileVersion, kind: 'profile', label: '自定义 Profile',
    status: profileStatus, spec: profileSpecValue, createdBy: actor,
  })
  seedCatalog(host, {
    entryId: modelEntry, versionId: modelVersion, kind: 'model', label: '自定义模型策略',
    status: modelStatus, spec: policySpecValue, createdBy: actor,
  })
  return { profileId: profileVersion, modelPolicyId: modelVersion }
}

function fakeFinish(sql, receipt) {
  sql(db => db.transaction(() => {
    const lease = db.prepare('SELECT id, claimed_at FROM leases WHERE execution_id = ? AND released_at IS NULL').get(receipt.execution_id)
    if (lease) {
      db.prepare('UPDATE leases SET released_at = claimed_at WHERE id = ?').run(lease.id)
      db.prepare('UPDATE slot_holds SET released_at = ? WHERE lease_id = ?').run(lease.claimed_at, lease.id)
    }
    db.prepare("UPDATE executions SET state = 'Failed', failure_phase = 'execution' WHERE id = ?").run(receipt.execution_id)
    db.prepare("UPDATE tasks SET result = 'execution_failed' WHERE id = ?").run(receipt.task_id)
    db.prepare("UPDATE turns SET status = 'execution_failed' WHERE id = ?").run(receipt.turn_id)
    db.prepare("UPDATE commands SET phase = 'settled' WHERE execution_id = ?").run(receipt.execution_id)
  })())
}

test('publish validation locates invalid profile, model reference, capability and delivery spec without writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const ids = seedAgentCatalog(host)
  const actor = host.session.actorId
  const baseline = env.counts()

  seedCatalog(host, {
    entryId: 'disabled-profile', versionId: 'disabled-profile-v1', kind: 'profile', status: 'disabled',
    spec: profileSpec(120_000), createdBy: actor,
  })
  seedCatalog(host, {
    entryId: 'bad-interrupt', versionId: 'bad-interrupt-v1', kind: 'profile',
    spec: profileSpec(120_000).replace('"supports_interrupt":true', '"supports_interrupt":false'), createdBy: actor,
  })
  seedCatalog(host, {
    entryId: 'bad-timeout', versionId: 'bad-timeout-v1', kind: 'profile',
    spec: profileSpec(0), createdBy: actor,
  })
  seedCatalog(host, {
    entryId: 'bad-route', versionId: 'bad-route-v1', kind: 'model',
    spec: policySpec({ route: 'other/agnes-2.5-flash' }), createdBy: actor,
  })
  seedCatalog(host, {
    entryId: 'bad-default', versionId: 'bad-default-v1', kind: 'model',
    spec: JSON.stringify({ schema_version: 1, default_binding_id: 'missing', candidates: [
      { id: 'candidate-1', provider: 'agnes-cn', model: 'agnes-2.5-flash', route },
    ] }), createdBy: actor,
  })
  const beforeInvalid = env.counts()

  const cases = [
    [{ profile_version_id: 'missing-profile', model_policy_version_id: 'missing-model' }, [
      ['profile_version_id', 'profile_not_found'], ['model_policy_version_id', 'model_policy_not_found'],
    ]],
    [{ profile_version_id: ids.modelPolicyId, model_policy_version_id: ids.profileId }, [
      ['profile_version_id', 'profile_kind_mismatch'], ['model_policy_version_id', 'model_policy_kind_mismatch'],
    ]],
    [{ profile_version_id: 'disabled-profile-v1' }, [['profile_version_id', 'profile_disabled']]],
    [{ profile_version_id: 'bad-interrupt-v1' }, [['profile.supports_interrupt', 'supports_interrupt_required']]],
    [{ profile_version_id: 'bad-timeout-v1' }, [['profile.execution_timeout_ms', 'invalid_execution_timeout']]],
    [{ model_policy_version_id: 'bad-route-v1' }, [['model_policy.candidates.0.route', 'route_provider_model_mismatch']]],
    [{ model_policy_version_id: 'bad-default-v1' }, [['model_policy.default_binding_id', 'unknown_default_binding']]],
    [{ delivery_spec: [] }, [['delivery_spec', 'required_delivery_missing']]],
    [{ delivery_spec: [{ key: 'result', name: 'result.md', required: false }] }, [['delivery_spec', 'invalid_delivery_spec']]],
    [{ delivery_spec: [{ key: 'result', name: '../other.md', required: true }] }, [['delivery_spec', 'invalid_delivery_spec']]],
    [{ delivery_spec: [{ key: 'result', name: 'result.md', required: true }, { key: 'result', name: 'other.md', required: true }] }, [['delivery_spec', 'duplicate_delivery_key']]],
  ]
  for (const [index, [overrides, expected]] of cases.entries()) {
    const response = await host.call('agents.publish',
      publishInput(ids.profileId, ids.modelPolicyId, overrides), metadata('invalid-' + index))
    assert.equal(response.ok, false)
    assert.equal(response.error.code, 'INVALID_AGENT_RELEASE')
    for (const [field, code] of expected) {
      assert.ok(response.error.field_errors.some(error => error.field === field && error.code === code) ||
        response.error.field_errors.some(error => error.field === field),
      JSON.stringify({ field, code, errors: response.error.field_errors }))
    }
  }
  // Seeding added two catalog rows/entries; failed publish attempts added no agents, versions, bindings or requests.
  assert.deepEqual(env.counts(), beforeInvalid)
  assert.equal(beforeInvalid[0], baseline[0])
  assert.equal(beforeInvalid[3], baseline[3])
  assert.equal(beforeInvalid[4], baseline[4])
  assert.equal(beforeInvalid[5], baseline[5])
})

test('publish creates immutable versions, replays the same intent and keeps concurrent versions distinct', async t => {
  const env = await fixture(t)
  const host = env.open()
  const secondHost = env.open()
  const ids = seedAgentCatalog(host)
  const actor = host.session.actorId
  const input = publishInput(ids.profileId, ids.modelPolicyId)

  const first = await host.call('agents.publish', input, metadata('publish-1'))
  assert.equal(first.ok, true, JSON.stringify(first.error))
  assert.equal(first.data.agent_id, 'researcher')
  assert.equal(first.data.version_no, 1)
  assert.equal(first.data.published_by, actor)
  assert.equal(first.data.profile.execution_timeout_ms, 120_000)
  assert.deepEqual(first.data.delivery_spec, deliverySpec)
  assert.equal(first.data.model_policy.candidates[0].selection.route, route)
  assert.equal(first.data.model_policy.default_binding_id, 'candidate-1')

  const replay = await host.call('agents.publish', input, metadata('publish-1'))
  assert.deepEqual(replay.data, first.data)
  assert.equal((await host.call('agents.publish', { ...input, name: '另一个名字' }, metadata('publish-1'))).error.code, 'KEY_CONFLICT')

  env.sql(db => {
    const version = db.prepare('SELECT * FROM agent_versions WHERE id = ?').get(first.data.agent_version_id)
    assert.equal(version.published_by, actor)
    assert.equal(version.published_at, env.now())
    assert.equal(db.prepare("SELECT count(*) AS n FROM agent_bindings WHERE agent_version_id = ?").get(first.data.agent_version_id).n, 2)
    assert.throws(() => db.prepare("UPDATE agent_versions SET name = 'tampered' WHERE id = ?").run(first.data.agent_version_id),
      /immutable agent version/)
    assert.throws(() => db.prepare("UPDATE catalog_versions SET spec_json = '{}' WHERE id = ?").run(ids.profileId),
      /immutable catalog version/)
  })

  const [left, right] = await Promise.all([
    host.call('agents.publish', { ...input, name: '并发 A' }, metadata('publish-a')),
    secondHost.call('agents.publish', { ...input, name: '并发 B' }, metadata('publish-b')),
  ])
  assert.equal(left.ok, true, JSON.stringify(left.error))
  assert.equal(right.ok, true, JSON.stringify(right.error))
  assert.notEqual(left.data.agent_version_id, right.data.agent_version_id)
  assert.deepEqual([left.data.version_no, right.data.version_no].sort(), [2, 3])
  assert.deepEqual([left.data.label, right.data.label].sort(), ['并发 A', '并发 B'])

  env.sql(db => {
    const rows = db.prepare("SELECT id, version_no FROM agent_versions WHERE agent_id = 'researcher' ORDER BY version_no").all()
    assert.deepEqual(rows.map(row => row.version_no), [1, 2, 3])
    const agent = db.prepare("SELECT status, current_version_id, revision FROM agents WHERE id = 'researcher'").get()
    assert.equal(agent.status, 'active')
    assert.equal(agent.current_version_id, rows.at(-1).id)
    assert.equal(agent.revision, 4)
    assert.equal(db.prepare('SELECT count(*) AS n FROM requests WHERE operation = ?').get('agents.publish').n, 3)
  })

  const latest = await host.call('agents.get', { agent_id: 'researcher' })
  assert.equal(latest.data.agent_version_id, left.data.version_no > right.data.version_no
    ? left.data.agent_version_id : right.data.agent_version_id)
  const old = await host.call('agents.get', { agent_id: 'researcher', agent_version_id: first.data.agent_version_id })
  assert.deepEqual(old.data, first.data)
  assert.equal((await host.call('agents.get', { agent_id: 'missing' })).error.code, 'RESOURCE_NOT_FOUND')

  const versions = await host.call('agents.versions', { agent_id: 'researcher', limit: 2 })
  assert.equal(versions.data.items.length, 2)
  assert.equal(versions.data.items[0].version_no, 3)
  assert.equal(versions.data.items[0].current, true)
  assert.equal(versions.data.items[1].current, false)
  const rest = await host.call('agents.versions', { agent_id: 'researcher', cursor: versions.data.next_cursor })
  assert.deepEqual(rest.data.items.map(item => item.version_no), [1])
  assert.equal(rest.data.next_cursor, null)
  assert.equal((await host.call('agents.versions', { agent_id: 'researcher', cursor: 'missing' })).error.code, 'INVALID_CURSOR')

  // Switching the active role to Member blocks new publications without writes; Builder allows them again.
  const current = await host.call('identity.current', {})
  assert.equal(current.ok, true, JSON.stringify(current.error))
  assert.equal(current.data.active_role, 'Builder')
  const toMember = await host.call('identity.switchRole', {
    role: 'Member', expected_revision: current.data.revision,
  }, metadata('switch-member'))
  assert.equal(toMember.ok, true, JSON.stringify(toMember.error))
  assert.equal(toMember.data.active_role, 'Member')
  const beforeDenied = env.counts()
  const denied = await host.call('agents.publish', { ...input, name: '越权发布' }, metadata('denied'))
  assert.equal(denied.error.code, 'ROLE_FORBIDDEN')
  assert.deepEqual(env.counts(), beforeDenied)
  const toBuilder = await host.call('identity.switchRole', {
    role: 'Builder', expected_revision: toMember.data.revision,
  }, metadata('switch-builder'))
  assert.equal(toBuilder.ok, true, JSON.stringify(toBuilder.error))
  const allowed = await host.call('agents.publish', { ...input, name: '恢复权限' }, metadata('allowed'))
  assert.equal(allowed.ok, true)
  assert.equal(allowed.data.version_no, 4)
})

test('submit and continuation pin the release, snapshots restore it after restart and broken references block acceptance', async t => {
  const env = await fixture(t)
  let host = env.open()
  const actor = host.session.actorId
  const firstCatalog = seedAgentCatalog(host, { timeout: 120_000 })
  const published = await host.call('agents.publish', publishInput(firstCatalog.profileId, firstCatalog.modelPolicyId),
    metadata('publish-v1'))
  assert.equal(published.ok, true, JSON.stringify(published.error))
  const v1 = published.data
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'researcher' })
  assert.equal(summary.label, '研究助手')
  const modelBindingId = summary.model_candidates[0].model_binding_id

  const submit = {
    workspace_id: host.workspace, agent_id: 'researcher', expected_agent_version_id: v1.agent_version_id,
    model_binding_id: modelBindingId, goal: '生成研究摘要', input_refs: [],
  }
  for (const override of [{ runtime: 'codex' }, { profile_version_id: firstCatalog.profileId }, { profile_id: 'other' }]) {
    const rejected = await host.call('tasks.submit', { ...submit, ...override }, metadata('override'))
    assert.equal(rejected.ok, false)
    assert.equal(rejected.error.code, 'MALFORMED_REQUEST')
  }
  assert.deepEqual(env.counts().slice(-2), [1, 0])

  const invalidBinding = await host.call('tasks.submit', { ...submit, model_binding_id: 'bogus' }, metadata('bad-binding'))
  assert.equal(invalidBinding.error.code, 'INVALID_MODEL_BINDING')
  assert.equal(invalidBinding.error.field_errors[0].field, 'model_binding_id')
  assert.deepEqual(env.counts().slice(-2), [1, 0])

  const accepted = await host.call('tasks.submit', submit, metadata('submit-v1'))
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  assert.equal(accepted.data.agent_version_id, v1.agent_version_id)
  const taskId = accepted.data.task_id
  env.sql(db => {
    const rows = db.prepare('SELECT kind, content_json FROM snapshots WHERE execution_id = ?').all(accepted.data.execution_id)
    const policy = JSON.parse(rows.find(row => row.kind === 'policy').content_json)
    assert.equal(policy.profile_version_id, firstCatalog.profileId)
    assert.equal(policy.model_policy_version_id, firstCatalog.modelPolicyId)
    assert.equal(policy.profile.execution_timeout_ms, 120_000)
    assert.equal(policy.model_policy.candidates[0].route, route)
    assert.equal(policy.deliveries[0].name, 'result.md')
  })

  // Editing a published configuration creates a new immutable version instead of overwriting v1.
  const secondCatalog = seedAgentCatalog(host, {
    timeout: 180_000, profileEntry: 'profile-v2-entry', profileVersion: 'profile-v2',
    modelEntry: 'model-v2-entry', modelVersion: 'model-v2',
    policySpecValue: policySpec({ id: 'candidate-2' }),
  })
  const v2 = await host.call('agents.publish',
    publishInput(secondCatalog.profileId, secondCatalog.modelPolicyId, { name: '研究助手 v2' }), metadata('publish-v2'))
  assert.equal(v2.ok, true, JSON.stringify(v2.error))
  assert.equal(v2.data.version_no, 2)
  assert.equal(v2.data.profile.execution_timeout_ms, 180_000)
  const v1Again = await host.call('agents.get', { agent_id: 'researcher', agent_version_id: v1.agent_version_id })
  assert.deepEqual(v1Again.data, v1)
  env.sql(db => {
    const oldRow = db.prepare('SELECT name, delivery_spec_json, published_at FROM agent_versions WHERE id = ?').get(v1.agent_version_id)
    assert.equal(oldRow.name, '研究助手')
    assert.equal(oldRow.name, '研究助手')
  })

  host.storage.close()
  host = env.open()
  assert.equal((await host.call('tasks.get', { task_id: taskId })).data.agent_version_id, v1.agent_version_id)
  const restored = await host.call('agents.get', { agent_id: 'researcher', agent_version_id: v1.agent_version_id })
  assert.equal(restored.data.profile.execution_timeout_ms, 120_000)
  assert.equal(restored.data.profile.profile_version_id, firstCatalog.profileId)
  assert.deepEqual(restored.data.delivery_spec, deliverySpec)
  env.sql(db => {
    const row = db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'").get(accepted.data.execution_id)
    const policy = JSON.parse(row.content_json)
    assert.equal(policy.profile.execution_timeout_ms, 120_000)
    assert.equal(policy.model_policy.candidates[0].id, 'candidate-1')
  })

  // New tasks use the new version, and continuation snapshots keep the pinned version's policy.
  const newSummary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'researcher' })
  assert.equal(newSummary.agent_version_id, v2.data.agent_version_id)
  const v2Submit = {
    ...submit, expected_agent_version_id: v2.data.agent_version_id,
    model_binding_id: newSummary.model_candidates[0].model_binding_id, goal: '第二轮研究',
  }
  const secondTask = await host.call('tasks.submit', v2Submit, metadata('submit-v2'))
  assert.equal(secondTask.ok, true, JSON.stringify(secondTask.error))
  fakeFinish(env.sql, secondTask.data)
  env.advance(10)
  const continued = await host.call('tasks.continue', {
    task_id: secondTask.data.task_id, session_id: secondTask.data.session_id,
    expected_turn_id: secondTask.data.turn_id, message: '补充研究范围', input_refs: [],
  }, metadata('continue-v2'))
  assert.equal(continued.ok, true, JSON.stringify(continued.error))
  assert.equal(continued.data.agent_version_id, v2.data.agent_version_id)
  env.sql(db => {
    const row = db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'").get(continued.data.execution_id)
    const policy = JSON.parse(row.content_json)
    assert.equal(policy.profile.execution_timeout_ms, 180_000)
    assert.equal(policy.model_policy.candidates[0].id, 'candidate-2')
  })

  // A stored release with an invalid delivery reference is rejected at acceptance with a located field error.
  env.sql(db => db.transaction(() => {
    const now = env.now()
    db.prepare(`INSERT INTO agents (id, owner_id, status, current_version_id, revision, created_at)
      VALUES ('broken-agent', ?, 'draft', NULL, 1, ?)`).run(actor, now)
    db.prepare(`INSERT INTO agent_versions
      (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES ('broken-v1', 'broken-agent', 1, 'Broken', '{"schema_version":1,"runtime":"pi"}', '{}', ?, ?, ?)`)
      .run(hash('broken'), actor, now)
    db.prepare(`INSERT INTO agent_bindings (agent_version_id, kind, catalog_version_id)
      VALUES ('broken-v1', 'profile', ?), ('broken-v1', 'model', ?)`)
      .run(secondCatalog.profileId, secondCatalog.modelPolicyId)
    db.prepare("UPDATE agents SET status = 'active', current_version_id = 'broken-v1' WHERE id = 'broken-agent'").run()
  })())
  const beforeBroken = env.counts()
  const broken = await host.call('tasks.submit', {
    workspace_id: host.workspace, agent_id: 'broken-agent', expected_agent_version_id: 'broken-v1',
    model_binding_id: 'any', goal: '坏引用', input_refs: [],
  }, metadata('broken'))
  assert.equal(broken.ok, false)
  assert.equal(broken.error.code, 'INVALID_AGENT_RELEASE')
  assert.ok(broken.error.field_errors.some(error => error.field === 'delivery_spec'))
  assert.deepEqual(env.counts(), beforeBroken)
})

function toolProfileSpec({ tools = [], approvalMode = 'none', timeout = 120_000 } = {}) {
  return JSON.stringify({
    schema_version: 1, runtime: 'pi', gateway: 'magpie', supports_interrupt: true,
    approval_mode: approvalMode, allowed_tools: tools, network: 'gateway_only', execution_timeout_ms: timeout,
  })
}

function seedToolProfile(host, suffix, options) {
  seedCatalog(host, {
    entryId: `profile-tools-${suffix}`, versionId: `profile-tools-${suffix}-v1`, kind: 'profile',
    label: `工具 Profile ${suffix}`, spec: toolProfileSpec(options), createdBy: host.session.actorId,
  })
  return `profile-tools-${suffix}-v1`
}

test('agent publication validates tool bindings and approval mode without writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const base = seedAgentCatalog(host)
  const modelPolicyId = base.modelPolicyId
  const unregistered = seedToolProfile(host, 'unregistered', { tools: ['missing.tool'] })
  const duplicate = seedToolProfile(host, 'duplicate', { tools: ['fs.read', 'fs.read'] })
  const emptyRequired = seedToolProfile(host, 'empty-required', { approvalMode: 'required' })
  const shellNoApproval = seedToolProfile(host, 'shell-none', { tools: ['shell.exec'] })
  const shellRequired = seedToolProfile(host, 'shell-required', { tools: ['shell.exec'], approvalMode: 'required' })
  const lowNoApproval = seedToolProfile(host, 'low-none', { tools: ['fs.read'] })
  const lowRequired = seedToolProfile(host, 'low-required', { tools: ['fs.read'], approvalMode: 'required' })
  const disabledWrite = seedToolProfile(host, 'disabled-write', { tools: ['fs.write'] })
  env.sql(db => db.prepare("UPDATE catalog_entries SET status = 'disabled', revision = revision + 1 WHERE id = 'fs.write'").run())

  const baseline = env.counts()
  const cases = [
    [unregistered, publishInput(unregistered, modelPolicyId), [['profile.allowed_tools.0', 'tool_not_registered']]],
    [duplicate, publishInput(duplicate, modelPolicyId), [['profile.allowed_tools.1', 'duplicate_tool']]],
    [emptyRequired, publishInput(emptyRequired, modelPolicyId), [['profile.approval_mode', 'approval_mode_not_allowed']]],
    [shellNoApproval, publishInput(shellNoApproval, modelPolicyId), [['profile.approval_mode', 'approval_required_for_high_risk']]],
    [disabledWrite, publishInput(disabledWrite, modelPolicyId), [['profile.allowed_tools.0', 'tool_disabled']]],
  ]
  for (const [index, [, input, expected]] of cases.entries()) {
    const response = await host.call('agents.publish', input, metadata('tool-invalid-' + index))
    assert.equal(response.ok, false, JSON.stringify(response))
    assert.equal(response.error.code, 'INVALID_AGENT_RELEASE')
    for (const [field, code] of expected) {
      assert.ok(response.error.field_errors.some(error => error.field === field && error.code === code),
        JSON.stringify({ field, code, errors: response.error.field_errors }))
    }
  }
  assert.deepEqual(env.counts(), baseline)

  // Low-risk tools accept both approval modes; high-risk shell.exec requires approval.
  const lowNone = await host.call('agents.publish', publishInput(lowNoApproval, modelPolicyId), metadata('low-none'))
  assert.equal(lowNone.ok, true, JSON.stringify(lowNone.error))
  assert.deepEqual(lowNone.data.profile.allowed_tools, ['fs.read'])
  const lowReq = await host.call('agents.publish', {
    ...publishInput(lowRequired, modelPolicyId), agent_id: 'low-required-agent',
  }, metadata('low-required'))
  assert.equal(lowReq.ok, true, JSON.stringify(lowReq.error))
  const shell = await host.call('agents.publish', {
    ...publishInput(shellRequired, modelPolicyId), agent_id: 'shell-agent',
  }, metadata('shell-required'))
  assert.equal(shell.ok, true, JSON.stringify(shell.error))
  assert.deepEqual(shell.data.profile.allowed_tools, ['shell.exec'])
  assert.equal(shell.data.profile.approval_mode, 'required')

  env.sql(db => {
    const fsV1 = db.prepare("SELECT id FROM catalog_versions WHERE entry_id = 'fs.read' AND kind = 'tool' ORDER BY version_no DESC").get()
    const bindings = db.prepare(
      "SELECT kind, catalog_version_id FROM agent_bindings WHERE agent_version_id = ? ORDER BY kind, catalog_version_id",
    ).all(lowNone.data.agent_version_id)
    assert.equal(bindings.filter(row => row.kind === 'tool').length, 1)
    assert.equal(bindings.find(row => row.kind === 'tool').catalog_version_id, fsV1.id)
    assert.equal(bindings.length, 3)
  })

  // Tool catalog version changes feed the publication digest and bindings without rewriting old versions.
  const before = await host.call('agents.publish', {
    ...publishInput(lowNoApproval, modelPolicyId), agent_id: 'digest-agent',
  }, metadata('digest-before'))
  assert.equal(before.ok, true, JSON.stringify(before.error))
  env.sql(db => {
    const spec = db.prepare("SELECT spec_json, digest FROM catalog_versions WHERE entry_id = 'fs.read' AND kind = 'tool' AND version_no = 1").get()
    db.prepare(`INSERT INTO catalog_versions (id, entry_id, kind, version_no, spec_json, digest, created_by, created_at)
      VALUES ('tool-fs-read-v2', 'fs.read', 'tool', 2, ?, ?, ?, ?)`).run(spec.spec_json, spec.digest, host.session.actorId, host.now())
  })
  const after = await host.call('agents.publish', {
    ...publishInput(lowNoApproval, modelPolicyId), agent_id: 'digest-agent',
  }, metadata('digest-after'))
  assert.equal(after.ok, true, JSON.stringify(after.error))
  assert.notEqual(after.data.digest, before.data.digest)
  env.sql(db => {
    const bound = db.prepare(
      "SELECT catalog_version_id FROM agent_bindings WHERE agent_version_id = ? AND kind = 'tool'",
    ).get(after.data.agent_version_id)
    assert.equal(bound.catalog_version_id, 'tool-fs-read-v2')
    const oldBound = db.prepare(
      "SELECT catalog_version_id FROM agent_bindings WHERE agent_version_id = ? AND kind = 'tool'",
    ).get(before.data.agent_version_id)
    assert.notEqual(oldBound.catalog_version_id, 'tool-fs-read-v2')
  })
})

test('accepted tasks and continuations fix the published tool policy snapshot across catalog changes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const base = seedAgentCatalog(host)
  const profile = seedToolProfile(host, 'snapshot', { tools: ['fs.read', 'shell.exec'], approvalMode: 'required' })
  const published = await host.call('agents.publish', publishInput(profile, base.modelPolicyId), metadata('publish-tools'))
  assert.equal(published.ok, true, JSON.stringify(published.error))
  const release = published.data
  assert.deepEqual(release.profile.allowed_tools, ['fs.read', 'shell.exec'])
  assert.equal(release.profile.approval_mode, 'required')

  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'researcher' })
  assert.deepEqual(summary.capabilities.allowed_tools, ['fs.read', 'shell.exec'])
  assert.equal(summary.capabilities.approval_mode, 'required')
  const submit = {
    workspace_id: host.workspace, agent_id: 'researcher', expected_agent_version_id: release.agent_version_id,
    model_binding_id: summary.model_candidates[0].model_binding_id, goal: '工具快照任务', input_refs: [],
  }
  const first = await host.call('tasks.submit', submit, metadata('tool-submit'))
  assert.equal(first.ok, true, JSON.stringify(first.error))
  const second = await host.call('tasks.submit', { ...submit, goal: '续接任务' }, metadata('tool-submit-2'))
  assert.equal(second.ok, true, JSON.stringify(second.error))

  const readPolicy = executionId => env.sql(db => {
    const row = db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'").get(executionId)
    return JSON.parse(row.content_json)
  })
  const original = readPolicy(first.data.execution_id)
  assert.deepEqual(original.tool_policy.allowed_tools, ['fs.read', 'shell.exec'])
  assert.equal(original.tool_policy.approval_mode, 'required')
  assert.equal(original.tool_policy.policy_rules_version, 1)
  assert.equal(original.tool_policy.tools.length, 2)
  const shellBinding = original.tool_policy.tools.find(tool => tool.tool_id === 'shell.exec')
  assert.equal(shellBinding.status, 'enabled')
  assert.equal(shellBinding.risk_level, 'high')
  assert.ok(shellBinding.rules.command_whitelist.includes('node'))
  assert.ok(shellBinding.catalog_version_id)
  assert.deepEqual(original.tool_policy.tools.map(tool => tool.tool_id), ['fs.read', 'shell.exec'])

  // Disabling the tool after publication must not change in-flight retries or continuations.
  env.sql(db => db.prepare("UPDATE catalog_entries SET status = 'disabled', revision = revision + 1 WHERE id = 'shell.exec'").run())
  fakeFinish(env.sql, first.data)
  fakeFinish(env.sql, second.data)
  env.advance(10)
  const retried = await host.call('tasks.retry', {
    task_id: first.data.task_id, turn_id: first.data.turn_id, execution_id: first.data.execution_id,
    expected_revision: first.data.revision,
  }, metadata('tool-retry'))
  assert.equal(retried.ok, true, JSON.stringify(retried.error))
  assert.deepEqual(readPolicy(retried.data.execution_id).tool_policy, original.tool_policy)

  const continued = await host.call('tasks.continue', {
    task_id: second.data.task_id, session_id: second.data.session_id,
    expected_turn_id: second.data.turn_id, message: '继续读取文件', input_refs: [],
  }, metadata('tool-continue'))
  assert.equal(continued.ok, true, JSON.stringify(continued.error))
  const continuedPolicy = readPolicy(continued.data.execution_id)
  assert.deepEqual(continuedPolicy.tool_policy, original.tool_policy)
  assert.equal(continuedPolicy.profile.allowed_tools.includes('shell.exec'), true)

  // Stored old policy snapshots without tool_policy stay valid JSON and readable by task views.
  env.sql(db => {
    const row = db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'policy'").get(first.data.execution_id)
    const old = JSON.parse(row.content_json)
    delete old.tool_policy
    db.prepare("UPDATE snapshots SET content_json = ?, digest = ? WHERE execution_id = ? AND kind = 'policy'")
      .run(JSON.stringify(old), hash(JSON.stringify(old)), first.data.execution_id)
  })
  const view = await host.call('tasks.get', { task_id: first.data.task_id })
  assert.equal(view.ok, true, JSON.stringify(view.error))
  assert.equal(view.data.task_id, first.data.task_id)
})
