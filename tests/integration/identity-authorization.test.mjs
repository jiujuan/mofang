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
  authorizeApprovalDecision, createLocalIdentity, createPiCatalog, createPlatform, createTaskOperations,
  initializePiPreset,
} from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const hash = content => createHash('sha256').update(content).digest('hex')
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route: 'agnes-cn/agnes-2.5-flash', routing: 'exact' }] },
}
const profileSpec = JSON.stringify({
  schema_version: 1, runtime: 'pi', gateway: 'magpie', supports_interrupt: true,
  approval_mode: 'none', allowed_tools: [], network: 'gateway_only', execution_timeout_ms: 120_000,
})
const policySpec = JSON.stringify({
  schema_version: 1, default_binding_id: 'candidate-1',
  candidates: [{ id: 'candidate-1', provider: 'agnes-cn', model: 'agnes-2.5-flash', route: 'agnes-cn/agnes-2.5-flash' }],
})
const publishInput = {
  agent_id: 'researcher',
  name: '研究助手',
  profile_version_id: 'profile-v1',
  model_policy_version_id: 'model-v1',
  delivery_spec: [{ key: 'result', name: 'result.md', required: true }],
}

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-identity-'))
  const filename = join(folder, 'identity.sqlite')
  const closes = []
  let time = Date.UTC(2026, 11, 18, 8, 0, 0)
  let proof
  t.after(async () => {
    for (const close of closes.reverse()) close()
    await rm(folder, { recursive: true, force: true })
  })
  function open() {
    const storage = openStorage(filename, migrations)
    closes.push(storage.close)
    const services = { transaction: storage.transaction, clock: () => time, newId: randomUUID, hash }
    const identity = createLocalIdentity({ ...services, read: storage.identity, verify: () => true })
    proof ??= {
      instanceId: identity.prepare().instanceId, credentialRef: randomUUID(),
      publicKey: 'P'.repeat(60), signature: '', pending: true,
    }
    const session = identity.authenticate(randomUUID(), proof)
    assert.ok(session)
    initializePiPreset(services, session)
    const catalog = createPiCatalog({ ...services, probe: async () => catalogReady })
    const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, services)
    const tasks = createTaskOperations({ ...services, catalog })
    const dispatch = createDesktopDispatch({ platform, authorize: identity.authorize, newId: randomUUID, catalog, tasks })
    const generation = randomUUID()
    return {
      storage, identity, session, catalog, tasks, platform, dispatch,
      now: () => time, advance: ms => { time += ms },
      async call(operation, input, attempt = {}, actor = session) {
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
  const counts = () => sql(db => ['requests', 'agents', 'agent_versions', 'workspaces', 'user_roles']
    .map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n))
  return { open, sql, counts, now: () => time }
}

async function switchRole(host, role, key, expectedRevision) {
  const revision = expectedRevision ?? (await host.call('identity.current', {})).data.revision
  return host.call('identity.switchRole', { role, expected_revision: revision }, metadata(key))
}

function seedCatalog(host, actor) {
  host.sql(db => {
    db.prepare(`INSERT INTO catalog_entries (id, kind, name, status, revision, created_at)
      VALUES (?, ?, ?, 'enabled', 1, ?)`).run('profile-entry', 'profile', 'Pi Profile', host.now())
    db.prepare(`INSERT INTO catalog_entries (id, kind, name, status, revision, created_at)
      VALUES (?, ?, ?, 'enabled', 1, ?)`).run('model-entry', 'model', 'Pi Model', host.now())
    db.prepare(`INSERT INTO catalog_versions (id, entry_id, kind, version_no, spec_json, digest, created_by, created_at)
      VALUES (?, ?, 'profile', 1, ?, ?, ?, ?)`).run('profile-v1', 'profile-entry', profileSpec, hash(profileSpec), actor, host.now())
    db.prepare(`INSERT INTO catalog_versions (id, entry_id, kind, version_no, spec_json, digest, created_by, created_at)
      VALUES (?, ?, 'model', 1, ?, ?, ?, ?)`).run('model-v1', 'model-entry', policySpec, hash(policySpec), actor, host.now())
  })
}

test('a new account holds all four roles with Member active, switches with revision CAS and keeps the active role across restarts', async t => {
  const env = await fixture(t)
  const first = env.open()
  const current = await first.call('identity.current', {})
  assert.equal(current.ok, true, JSON.stringify(current.error))
  assert.deepEqual(current.data, {
    account_id: first.session.actorId,
    roles: ['Admin', 'Builder', 'Member', 'Approver'],
    active_role: 'Member',
    capabilities: ['workbench.use', 'agents.read', 'approval.confirm', 'identity.switch'],
    revision: 1,
  })
  const switched = await switchRole(first, 'Admin', 'switch-admin')
  assert.equal(switched.ok, true, JSON.stringify(switched.error))
  assert.equal(switched.data.active_role, 'Admin')
  assert.equal(switched.data.revision, 2)
  assert.ok(switched.data.capabilities.includes('runtime.manage'))
  assert.ok(switched.data.capabilities.includes('identity.manage'))
  assert.equal(switched.data.capabilities.includes('workbench.use'), false)
  assert.deepEqual(switched.data.roles, ['Admin', 'Builder', 'Member', 'Approver'])

  // A restart keeps the same account identity and active role.
  first.storage.close()
  const second = env.open()
  const resumed = await second.call('identity.current', {})
  assert.equal(resumed.ok, true, JSON.stringify(resumed.error))
  assert.equal(resumed.data.account_id, first.session.actorId)
  assert.equal(resumed.data.active_role, 'Admin')
  assert.equal(resumed.data.revision, 2)
  assert.equal(env.sql(db => db.prepare('SELECT active_role, revision FROM users').get().active_role), 'Admin')
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM user_roles').get().n), 4)
})

test('switching to a role the account does not hold is rejected with zero writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  env.sql(db => db.prepare("DELETE FROM user_roles WHERE role = 'Approver'").run())
  const before = env.counts()
  const revisionBefore = env.sql(db => db.prepare('SELECT active_role, revision FROM users').get())

  const rejected = await switchRole(host, 'Approver', 'switch-approver')
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error.code, 'ROLE_NOT_HELD')
  assert.ok(rejected.error.field_errors.some(error => error.field === 'role' && error.code === 'not_held'))

  // Invalid role values are rejected by the strict contract before the platform runs.
  const malformed = await host.call('identity.switchRole', { role: 'Owner', expected_revision: 1 }, metadata('switch-owner'))
  assert.equal(malformed.ok, false)
  assert.equal(malformed.error.code, 'MALFORMED_REQUEST')

  assert.deepEqual(env.counts(), before)
  assert.deepEqual(env.sql(db => db.prepare('SELECT active_role, revision FROM users').get()), revisionBefore)
  const current = await host.call('identity.current', {})
  assert.equal(current.data.active_role, 'Member')
  assert.equal(current.data.revision, 1)
  assert.equal(current.data.roles.includes('Approver'), false)
})

test('each active role is adjudicated by its own capabilities with zero writes on denial', async t => {
  const env = await fixture(t)
  const host = env.open()
  seedCatalog(env, host.session.actorId)
  const workspace = env.sql(db => db.prepare('SELECT id FROM workspaces').get().id)

  // Member: workbench capabilities only.
  assert.equal((await host.call('workspaces.list', {})).ok, true)
  assert.equal((await host.call('agents.list', {})).ok, true)
  const memberDiagnostics = await host.call('runtime.diagnostics', { instance_id: host.session.instanceId })
  assert.equal(memberDiagnostics.ok, false)
  assert.equal(memberDiagnostics.error.code, 'ROLE_FORBIDDEN')
  const beforeDenied = env.counts()
  const memberPublish = await host.call('agents.publish', publishInput, metadata('member-publish'))
  assert.equal(memberPublish.ok, false)
  assert.equal(memberPublish.error.code, 'ROLE_FORBIDDEN')
  assert.deepEqual(env.counts(), beforeDenied)

  // Builder: workbench plus Agent publication, still no runtime diagnostics.
  const builder = await switchRole(host, 'Builder', 'to-builder')
  assert.equal(builder.ok, true, JSON.stringify(builder.error))
  assert.ok(builder.data.capabilities.includes('agents.manage'))
  assert.equal(builder.data.capabilities.includes('runtime.manage'), false)
  const published = await host.call('agents.publish', publishInput, metadata('builder-publish'))
  assert.equal(published.ok, true, JSON.stringify(published.error))
  assert.equal(published.data.published_by, host.session.actorId)
  const builderDiagnostics = await host.call('runtime.diagnostics', { instance_id: host.session.instanceId })
  assert.equal(builderDiagnostics.error.code, 'ROLE_FORBIDDEN')
  assert.equal((await host.call('workspaces.list', {})).ok, true)

  // Approver: approval capabilities only; workbench, agents and diagnostics are all denied.
  const approver = await switchRole(host, 'Approver', 'to-approver')
  assert.equal(approver.ok, true, JSON.stringify(approver.error))
  assert.deepEqual(approver.data.capabilities, ['approval.confirm', 'approval.review', 'identity.switch'])
  assert.equal((await host.call('workspaces.list', {})).error.code, 'ROLE_FORBIDDEN')
  assert.equal((await host.call('agents.list', {})).error.code, 'ROLE_FORBIDDEN')
  assert.equal((await host.call('runtime.diagnostics', { instance_id: host.session.instanceId })).error.code, 'ROLE_FORBIDDEN')
  assert.equal((await host.call('identity.current', {})).ok, true)

  // Admin: runtime diagnostics, agents and identity management; workbench operations need the Member role.
  const admin = await switchRole(host, 'Admin', 'to-admin')
  assert.equal(admin.ok, true, JSON.stringify(admin.error))
  assert.ok(admin.data.capabilities.includes('runtime.manage'))
  assert.ok(admin.data.capabilities.includes('audit.read'))
  assert.ok(admin.data.capabilities.includes('identity.manage'))
  assert.ok(admin.data.capabilities.includes('agents.manage'))
  const diagnostics = await host.call('runtime.diagnostics', { instance_id: host.session.instanceId })
  assert.equal(diagnostics.ok, true, JSON.stringify(diagnostics.error))
  assert.deepEqual(diagnostics.data, { entries: [] })
  assert.equal((await host.call('agents.list', {})).ok, true)
  assert.equal((await host.call('workspaces.list', {})).error.code, 'ROLE_FORBIDDEN')
  assert.equal((await host.call('tasks.list', { workspace_id: workspace })).error.code, 'ROLE_FORBIDDEN')
  const adminPublish = await host.call('agents.publish', { ...publishInput, name: '管理员发布' }, metadata('admin-publish'))
  assert.equal(adminPublish.ok, true, JSON.stringify(adminPublish.error))
  assert.equal(adminPublish.data.version_no, 2)
})

test('role switching uses revision CAS, replays the same key and serializes concurrent switches', async t => {
  const env = await fixture(t)
  const host = env.open()

  // Two different intents against the same revision: only one wins and the loser writes nothing.
  const [left, right] = await Promise.all([
    host.call('identity.switchRole', { role: 'Admin', expected_revision: 1 }, metadata('race-admin')),
    host.call('identity.switchRole', { role: 'Builder', expected_revision: 1 }, metadata('race-builder')),
  ])
  const outcomes = [left, right]
  assert.equal(outcomes.filter(outcome => outcome.ok).length, 1)
  const conflict = outcomes.find(outcome => !outcome.ok)
  assert.equal(conflict.error.code, 'REVISION_CONFLICT')
  const winner = outcomes.find(outcome => outcome.ok)
  assert.equal(winner.data.revision, 2)
  assert.equal(env.sql(db => db.prepare("SELECT count(*) AS n FROM requests WHERE operation = 'identity.switchRole'").get().n), 1)
  assert.equal(env.sql(db => db.prepare('SELECT active_role, revision FROM users').get()).revision, 2)

  // Replaying the winning key returns the original receipt without another write or state change.
  const winningRole = winner.data.active_role
  const replay = await host.call('identity.switchRole', { role: winningRole, expected_revision: 1 }, metadata('race-' + (winningRole === 'Admin' ? 'admin' : 'builder')))
  assert.equal(replay.ok, true, JSON.stringify(replay.error))
  assert.deepEqual(replay.data, winner.data)
  assert.equal(env.sql(db => db.prepare("SELECT count(*) AS n FROM requests WHERE operation = 'identity.switchRole'").get().n), 1)
  const keyConflict = await host.call('identity.switchRole', {
    role: winningRole === 'Admin' ? 'Builder' : 'Admin', expected_revision: 1,
  }, metadata('race-' + (winningRole === 'Admin' ? 'admin' : 'builder')))
  assert.equal(keyConflict.error.code, 'KEY_CONFLICT')

  // The same key sent twice returns the same result even though the revision has moved on.
  const sameKey = await Promise.all([
    host.call('identity.switchRole', { role: 'Member', expected_revision: 2 }, metadata('same-key')),
    host.call('identity.switchRole', { role: 'Member', expected_revision: 2 }, metadata('same-key')),
  ])
  assert.deepEqual(sameKey.map(response => response.ok), [true, true])
  assert.deepEqual(sameKey[0].data, sameKey[1].data)
  assert.equal(sameKey[0].data.active_role, 'Member')
  assert.equal(sameKey[0].data.revision, 3)
  assert.equal(env.sql(db => db.prepare("SELECT count(*) AS n FROM requests WHERE operation = 'identity.switchRole'").get().n), 2)

  // A stale revision with a fresh key is rejected without changing state.
  const stale = await host.call('identity.switchRole', { role: 'Admin', expected_revision: 1 }, metadata('stale-key'))
  assert.equal(stale.error.code, 'REVISION_CONFLICT')
  assert.equal(env.sql(db => db.prepare('SELECT active_role, revision FROM users').get()).revision, 3)
})

test('accepted commands record the operator and the active role at acceptance time', async t => {
  const env = await fixture(t)
  const host = env.open()
  seedCatalog(env, host.session.actorId)
  const actor = host.session.actorId

  const created = await host.call('workspaces.create', { name: '审计空间' }, metadata('audit-workspace'))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const memberRow = env.sql(db => db.prepare("SELECT actor_id, role FROM requests WHERE operation = 'workspaces.create'").get())
  assert.deepEqual(memberRow, { actor_id: actor, role: 'Member' })

  const builder = await switchRole(host, 'Builder', 'audit-builder')
  assert.equal(builder.ok, true, JSON.stringify(builder.error))
  const switchRow = env.sql(db => db.prepare("SELECT actor_id, role FROM requests WHERE operation = 'identity.switchRole' AND idempotency_key = 'audit-builder'").get())
  assert.deepEqual(switchRow, { actor_id: actor, role: 'Member' })

  const published = await host.call('agents.publish', publishInput, metadata('audit-publish'))
  assert.equal(published.ok, true, JSON.stringify(published.error))
  assert.deepEqual(
    env.sql(db => db.prepare("SELECT actor_id, role FROM requests WHERE operation = 'agents.publish'").get()),
    { actor_id: actor, role: 'Builder' },
  )

  const admin = await switchRole(host, 'Admin', 'audit-admin')
  assert.equal(admin.ok, true, JSON.stringify(admin.error))
  assert.deepEqual(
    env.sql(db => db.prepare("SELECT actor_id, role FROM requests WHERE idempotency_key = 'audit-admin'").get()),
    { actor_id: actor, role: 'Builder' },
  )
})

test('high-risk self approval is always rejected regardless of the active role', async t => {
  const env = await fixture(t)
  const host = env.open()
  const actorId = host.session.actorId
  const roles = ['Member', 'Builder', 'Approver', 'Admin']

  for (const role of roles) {
    const actor = { actorId, instanceId: host.session.instanceId, activeRole: role }
    assert.throws(
      () => authorizeApprovalDecision({ actor, requesterId: actorId, risk: 'high' }),
      error => error.code === 'SELF_APPROVAL_FORBIDDEN',
      `high-risk self approval must be forbidden for ${role}`,
    )
    assert.doesNotThrow(() => authorizeApprovalDecision({ actor, requesterId: actorId, risk: 'low' }))
  }
  // Switching the active role through the platform does not relax the same-account rule.
  const approver = await switchRole(host, 'Approver', 'self-approver')
  assert.equal(approver.ok, true, JSON.stringify(approver.error))
  assert.throws(
    () => authorizeApprovalDecision({
      actor: { actorId, instanceId: host.session.instanceId, activeRole: approver.data.active_role },
      requesterId: actorId, risk: 'high',
    }),
    error => error.code === 'SELF_APPROVAL_FORBIDDEN',
  )
  // Independent reviewers (future multi-account) need approval.review; low-risk self confirmation stays open.
  for (const role of roles) {
    const actor = { actorId: 'U-OTHER', instanceId: host.session.instanceId, activeRole: role }
    if (role === 'Approver' || role === 'Admin') {
      assert.doesNotThrow(() => authorizeApprovalDecision({ actor, requesterId: actorId, risk: 'high' }))
      assert.doesNotThrow(() => authorizeApprovalDecision({ actor, requesterId: actorId, risk: 'low' }))
    } else {
      assert.throws(
        () => authorizeApprovalDecision({ actor, requesterId: actorId, risk: 'high' }),
        error => error.code === 'ROLE_FORBIDDEN',
      )
    }
  }
})
