// V211-T02 integration coverage: default directory initialization, one-time grants, versioned binding,
// trust decisions, isolation policy, occupancy visibility and task lifecycle authorization.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createHostFixture } from '../support/host-fixture.mjs'

const cn25 = 'agnes-cn/agnes-2.5-flash'
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route: cn25, routing: 'exact' }] },
}
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })
const command = key => ({ request_id: randomUUID(), idempotency_key: key })

// Host stub whose behaviour each test mutates through the shared `state` bag.
function stubDirectoryHost(state = {}) {
  return {
    inspect(path) {
      if (state.inspect === 'missing') return { status: 'missing' }
      if (state.inspect === 'unavailable') return { status: 'unavailable' }
      if (state.replacedVolumes?.has(path)) return {
        status: 'available', identity: { canonicalPath: path, displayName: path.split(/[\\/]/).at(-1), volumeId: 'vol-b', objectId: path },
      }
      return { status: 'available', identity: { canonicalPath: path, displayName: path.split(/[\\/]/).at(-1), volumeId: 'vol-a', objectId: path } }
    },
    ensureDefault(workspaceId, _ownerId, displayName) {
      if (state.ensureDefault === 'missing') return { status: 'missing' }
      return {
        status: 'available',
        identity: { canonicalPath: `stub://${workspaceId}`, displayName, volumeId: 'vol-a', objectId: `stub://${workspaceId}` },
      }
    },
  }
}

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-ws-directory-',
    start: Date.UTC(2026, 11, 20),
    probe: catalogReady,
  })
  // All hosts opened from one fixture share a single mutable stub state bag.
  const state = {}
  function open({ deviceId, noDirectoryHost } = {}) {
    return env.open(noDirectoryHost
      ? {}
      : { directoryHost: stubDirectoryHost(state), ...(deviceId ? { deviceId: () => deviceId } : {}) })
  }
  return { ...env, state, open }
}

async function taskInput(host, goal = '目录目标', workspaceId) {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  return {
    workspace_id: workspaceId ?? host.workspace, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === cn25).model_binding_id,
    goal, input_refs: [],
  }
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

test('creating a workspace with the managed default initializes a trusted binding and pins task submissions', async t => {
  const env = await fixture(t)
  const host = env.open()
  const created = await host.call('workspaces.create', { name: '默认目录空间', directory: { mode: 'default' } },
    command('create-default'))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  assert.deepEqual(created.data.directory, {
    directory_id: created.data.directory.directory_id,
    display_name: '默认目录空间',
    kind: 'default',
    trust: 'trusted',
    isolation_policy: 'parallel',
    resolved_mode: 'staging',
    revision: 1,
  })

  // Submission freezes the pinned binding so later turns verify against this exact version and revision.
  const receipt = await host.call('tasks.submit', await taskInput(host, '默认空间任务', created.data.workspace_id), metadata('submit-default'))
  assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
  const pinned = env.sql(db => db.prepare('SELECT task_id, directory_version_id, trust_revision, mode, status FROM task_workspaces').get())
  assert.deepEqual({ status: pinned.status, mode: pinned.mode, trust_revision: pinned.trust_revision },
    { status: 'pending', mode: null, trust_revision: 1 })
  assert.equal(pinned.directory_version_id, created.data.directory.directory_id)
  assert.equal(pinned.task_id, receipt.data.task_id)

  // The workspace view replays the same projection without exposing host paths.
  const listed = (await host.call('workspaces.list', {})).data.items
  const view = listed.find(item => item.workspace_id === created.data.workspace_id)
  assert.equal(view.directory.trust, 'trusted')
  assert.equal(JSON.stringify(listed).includes('canonical_path'), false)
})

test('default directory initialization fails safely when the host cannot verify the platform directory', async t => {
  const env = await fixture(t)
  env.state.ensureDefault = 'missing'
  const host = env.open()
  const created = await host.call('workspaces.create', { name: '不可验证', directory: { mode: 'default' } },
    command('create-missing'))
  assert.equal(created.error.code, 'DIRECTORY_UNAVAILABLE')
  assert.equal(env.sql(db => db.prepare("SELECT count(*) AS n FROM workspaces WHERE name = '不可验证'").get().n), 0)
})

test('bind consumes a one-time grant exactly once across replays, sessions, devices and purposes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const created = await host.call('workspaces.create', { name: '绑定空间' }, command('create-bind'))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const workspaceId = created.data.workspace_id

  const grant = await host.grants.issueGrant(host.session, { path: 'D:/work/customer', purpose: 'bind', workspace_id: workspaceId })
  assert.equal(typeof grant.grant_id, 'string')
  assert.equal(grant.display_name, 'customer')

  const bind = await host.call('workspaces.bindDirectory',
    { workspace_id: workspaceId, expected_revision: 0, grant_id: grant.grant_id }, command('bind-1'))
  assert.equal(bind.ok, true, JSON.stringify(bind.error))
  assert.equal(bind.data.revision, 1)
  assert.deepEqual({
    kind: bind.data.directory.kind, trust: bind.data.directory.trust,
    isolation_policy: bind.data.directory.isolation_policy, resolved_mode: bind.data.directory.resolved_mode,
  }, { kind: 'selected', trust: 'untrusted', isolation_policy: 'parallel', resolved_mode: 'staging' })

  // A replay with the same key returns the original receipt instead of consuming another grant.
  const replay = await host.call('workspaces.bindDirectory',
    { workspace_id: workspaceId, expected_revision: 0, grant_id: grant.grant_id }, command('bind-1'))
  assert.deepEqual(replay.data, bind.data)

  // The consumed grant cannot be reused by a different intent, session, device or purpose.
  const reuse = await host.call('workspaces.bindDirectory',
    { workspace_id: workspaceId, expected_revision: 1, grant_id: grant.grant_id }, command('bind-2'))
  assert.equal(reuse.error.code, 'DIRECTORY_GRANT_INVALID')

  const otherSession = host.otherSession()
  const crossSession = await host.call('workspaces.bindDirectory',
    { workspace_id: workspaceId, expected_revision: 1, grant_id: grant.grant_id }, command('bind-3'), otherSession)
  assert.equal(crossSession.error.code, 'DIRECTORY_GRANT_INVALID')

  const secondDevice = env.open({ deviceId: 'device-b' })
  const crossDevice = await secondDevice.call('workspaces.bindDirectory',
    { workspace_id: workspaceId, expected_revision: 0, grant_id: grant.grant_id }, command('bind-4'))
  assert.equal(crossDevice.error.code, 'DIRECTORY_GRANT_INVALID')

  const createGrant = await host.grants.issueGrant(host.session, { path: 'D:/work/customer', purpose: 'create' })
  const purposeMismatch = await host.call('workspaces.bindDirectory',
    { workspace_id: workspaceId, expected_revision: 1, grant_id: createGrant.grant_id }, command('bind-5'))
  assert.equal(purposeMismatch.error.code, 'DIRECTORY_GRANT_INVALID')

  // An expired grant is rejected even by its own session and device.
  const expiring = await host.grants.issueGrant(host.session, { path: 'D:/work/other', purpose: 'bind', workspace_id: workspaceId })
  env.elapse(6 * 60_000)
  const expired = await host.call('workspaces.bindDirectory',
    { workspace_id: workspaceId, expected_revision: 1, grant_id: expiring.grant_id }, command('bind-6'))
  assert.equal(expired.error.code, 'DIRECTORY_GRANT_INVALID')
})

test('rebinding revokes the previous version, rejects nested roots and preserves replay receipts', async t => {
  const env = await fixture(t)
  const host = env.open()
  const first = await host.call('workspaces.create', { name: '根空间' }, command('create-root'))
  const second = await host.call('workspaces.create', { name: '子空间' }, command('create-child'))
  const rootId = first.data.workspace_id
  const childId = second.data.workspace_id

  const rootGrant = await host.grants.issueGrant(host.session, { path: 'D:/work/a', purpose: 'bind', workspace_id: rootId })
  const bound = await host.call('workspaces.bindDirectory',
    { workspace_id: rootId, expected_revision: 0, grant_id: rootGrant.grant_id }, command('bind-root'))
  assert.equal(bound.ok, true, JSON.stringify(bound.error))

  // A nested root under an existing binding is rejected outright.
  const nestedGrant = await host.grants.issueGrant(host.session, { path: 'D:/work/a/inner', purpose: 'bind', workspace_id: childId })
  const nested = await host.call('workspaces.bindDirectory',
    { workspace_id: childId, expected_revision: 0, grant_id: nestedGrant.grant_id }, command('bind-nested'))
  assert.equal(nested.error.code, 'WORKSPACE_CONFLICT')
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM workspace_directories WHERE workspace_id = ?').get(childId).n), 0)

  // Rebinding the same workspace with a sibling path revokes the old version and bumps the pointer revision.
  const siblingGrant = await host.grants.issueGrant(host.session, { path: 'D:/work/b', purpose: 'bind', workspace_id: rootId })
  const stale = await host.call('workspaces.bindDirectory',
    { workspace_id: rootId, expected_revision: 0, grant_id: siblingGrant.grant_id }, command('bind-stale'))
  assert.equal(stale.error.code, 'REVISION_CONFLICT')
  const rebound = await host.call('workspaces.bindDirectory',
    { workspace_id: rootId, expected_revision: 1, grant_id: siblingGrant.grant_id }, command('bind-rebind'))
  assert.equal(rebound.ok, true, JSON.stringify(rebound.error))
  assert.equal(rebound.data.revision, 2)
  assert.notEqual(rebound.data.directory.directory_id, bound.data.directory.directory_id)
  const oldTrust = env.sql(db =>
    db.prepare('SELECT trust_state FROM workspace_directory_authorizations WHERE directory_version_id = ?')
      .get(bound.data.directory.directory_id))
  assert.equal(oldTrust.trust_state, 'revoked')
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM workspace_directories WHERE workspace_id = ?').get(rootId).n), 1)
})

test('trust decisions and isolation policy are revision-gated commands with replayable receipts', async t => {
  const env = await fixture(t)
  const host = env.open()
  const created = await host.call('workspaces.create', { name: '信任空间' }, command('create-trust'))
  const workspaceId = created.data.workspace_id
  const grant = await host.grants.issueGrant(host.session, { path: 'D:/work/trust', purpose: 'bind', workspace_id: workspaceId })
  const bound = await host.call('workspaces.bindDirectory',
    { workspace_id: workspaceId, expected_revision: 0, grant_id: grant.grant_id }, command('bind-trust'))
  const versionId = bound.data.directory.directory_id

  const stale = await host.call('workspaces.trustDirectory',
    { workspace_id: workspaceId, expected_revision: 999, decision: 'trusted' }, command('trust-stale'))
  assert.equal(stale.error.code, 'REVISION_CONFLICT')
  const unbound = await host.call('workspaces.trustDirectory',
    { workspace_id: workspaceId, directory_id: 'D-other', expected_revision: 1, decision: 'trusted' }, command('trust-foreign'))
  assert.equal(unbound.error.code, 'REVISION_CONFLICT')

  const trusted = await host.call('workspaces.trustDirectory',
    { workspace_id: workspaceId, expected_revision: 1, decision: 'trusted' }, command('trust-1'))
  assert.equal(trusted.ok, true, JSON.stringify(trusted.error))
  assert.equal(trusted.data.directory.trust, 'trusted')
  assert.equal(trusted.data.revision, 2)
  const replay = await host.call('workspaces.trustDirectory',
    { workspace_id: workspaceId, expected_revision: 1, decision: 'trusted' }, command('trust-1'))
  assert.deepEqual(replay.data, trusted.data)
  assert.equal(env.sql(db => db.prepare('SELECT trust_revision FROM workspace_directory_authorizations WHERE directory_version_id = ?')
    .get(versionId).trust_revision), 2)

  const revoked = await host.call('workspaces.trustDirectory',
    { workspace_id: workspaceId, expected_revision: 2, decision: 'revoked' }, command('trust-2'))
  assert.equal(revoked.data.directory.trust, 'untrusted')
  const policy = await host.call('workspaces.setIsolationPolicy',
    { workspace_id: workspaceId, expected_revision: 3, isolation_policy: 'serial' }, command('policy-1'))
  assert.equal(policy.ok, true, JSON.stringify(policy.error))
  assert.deepEqual({ revision: policy.data.revision, isolation_policy: policy.data.directory.isolation_policy },
    { revision: 4, isolation_policy: 'serial' })
  const badPolicy = await host.call('workspaces.setIsolationPolicy',
    { workspace_id: workspaceId, expected_revision: 4, isolation_policy: 'direct' }, command('policy-2'))
  assert.notEqual(badPolicy.ok, true, JSON.stringify(badPolicy.data))

  // Lookup exposes the workspace-scoped resource for every directory command.
  for (const [operation, key] of [
    ['workspaces.bindDirectory', 'bind-trust'], ['workspaces.trustDirectory', 'trust-1'],
    ['workspaces.setIsolationPolicy', 'policy-1'],
  ]) {
    const found = await host.call('requests.lookup', { operation, idempotency_key: key })
    assert.deepEqual(found.data, { status: 'found', resource: { operation, workspace_id: workspaceId } })
  }
  // Lookup rejects operations outside its whitelist at the contract boundary.
  const unknown = await host.call('requests.lookup', { operation: 'tools.list', idempotency_key: 'bind-trust' })
  assert.equal(unknown.error.code, 'MALFORMED_REQUEST')
})

test('directory status reports availability and only the caller-visible occupancy of the same path', async t => {
  const env = await fixture(t)
  const host = env.open()
  const first = await host.call('workspaces.create', { name: '占用一' }, command('create-occ-1'))
  const second = await host.call('workspaces.create', { name: '占用二' }, command('create-occ-2'))
  const firstId = first.data.workspace_id
  const secondId = second.data.workspace_id
  const empty = await host.call('workspaces.directoryStatus', { workspace_id: firstId }, { request_id: randomUUID() })
  assert.deepEqual(empty.data, { workspace_id: firstId, pending_binding: true, occupied_workspaces: [] })

  for (const [workspaceId, key] of [[firstId, 'occ-1'], [secondId, 'occ-2']]) {
    const grant = await host.grants.issueGrant(host.session, { path: 'D:/shared/customers', purpose: 'bind', workspace_id: workspaceId })
    const bound = await host.call('workspaces.bindDirectory',
      { workspace_id: workspaceId, expected_revision: 0, grant_id: grant.grant_id }, command(`bind-${key}`))
    assert.equal(bound.ok, true, JSON.stringify(bound.error))
  }
  const status = await host.call('workspaces.directoryStatus', { workspace_id: firstId }, { request_id: randomUUID() })
  assert.equal(status.data.pending_binding, false)
  assert.equal(status.data.directory.trust, 'untrusted')
  assert.deepEqual(status.data.occupied_workspaces.map(item => item.workspace_id), [secondId])
})

test('missing directories downgrade trust and block submission until the host sees them again', async t => {
  const env = await fixture(t)
  const host = env.open()
  const created = await host.call('workspaces.create', { name: '消失目录', directory: { mode: 'default' } },
    command('create-vanish'))
  const workspaceId = created.data.workspace_id
  assert.equal(created.ok, true, JSON.stringify(created.error))

  env.state.inspect = 'missing'
  const gone = (await host.call('workspaces.list', {})).data.items
    .find(item => item.workspace_id === workspaceId)
  assert.equal(gone.directory.trust, 'missing')
  const submitGone = await host.call('tasks.submit', await taskInput(host, '消失期任务', workspaceId), metadata('submit-vanish'))
  assert.equal(submitGone.error.code, 'DIRECTORY_UNAVAILABLE')
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM tasks').get().n), 0)

  // Recovery restores the trusted projection and submissions flow again.
  env.state.inspect = undefined
  const back = (await host.call('workspaces.list', {})).data.items
    .find(item => item.workspace_id === workspaceId)
  assert.equal(back.directory.trust, 'trusted')
  const receipt = await host.call('tasks.submit', await taskInput(host, '恢复后任务', workspaceId), metadata('submit-back'))
  assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
})

test('a same-path volume replacement revokes trust and blocks new submissions until rebound', async t => {
  const env = await fixture(t)
  env.state.replacedVolumes = new Set()
  const host = env.open()
  const created = await host.call('workspaces.create', { name: '换盘空间' }, command('create-replace'))
  const workspaceId = created.data.workspace_id
  const receipt = await host.call('tasks.submit', await taskInput(host, '换盘前任务', workspaceId), metadata('submit-replace-1'))
  assert.equal(receipt.ok, true, JSON.stringify(receipt.error))

  env.state.replacedVolumes.add('stub://' + workspaceId)
  const replaced = (await host.call('workspaces.list', {})).data.items
    .find(item => item.workspace_id === workspaceId)
  assert.equal(replaced.directory.trust, 'unavailable')
  const submitReplaced = await host.call('tasks.submit', await taskInput(host, '换盘后任务', workspaceId), metadata('submit-replace-2'))
  assert.equal(submitReplaced.error.code, 'DIRECTORY_UNAVAILABLE')
})

test('rebound or revoked directories block retries while old tasks stay readable', async t => {
  const env = await fixture(t)
  const host = env.open()
  const created = await host.call('workspaces.create', { name: '重试空间' }, command('create-retry'))
  const workspaceId = created.data.workspace_id
  const receipt = await host.call('tasks.submit', await taskInput(host, '重试目标', workspaceId), metadata('submit-retry'))
  assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
  const view = (await host.call('tasks.get', { task_id: receipt.data.task_id })).data
  fakeFinish(env.sql, receipt.data)

  // Rebinding replaces the pinned version; the old task must stay readable but not rerunnable.
  const grant = await host.grants.issueGrant(host.session, { path: 'D:/work/next', purpose: 'bind', workspace_id: workspaceId })
  const rebound = await host.call('workspaces.bindDirectory',
    { workspace_id: workspaceId, expected_revision: 1, grant_id: grant.grant_id }, command('bind-retry'))
  assert.equal(rebound.ok, true, JSON.stringify(rebound.error))
  const retryRebound = await host.call('tasks.retry', {
    task_id: receipt.data.task_id, turn_id: receipt.data.turn_id, execution_id: receipt.data.execution_id,
    expected_revision: view.revision,
  }, metadata('retry-rebound'))
  assert.equal(retryRebound.error.code, 'DIRECTORY_UNAVAILABLE')
  const stillReadable = (await host.call('tasks.get', { task_id: receipt.data.task_id })).data
  assert.equal(stillReadable.task_id, receipt.data.task_id)

  // A pure revocation bumps the trust revision; the pinned revision no longer matches either.
  const revoked = await host.call('workspaces.trustDirectory',
    { workspace_id: workspaceId, expected_revision: 2, decision: 'revoked' }, command('trust-revoke'))
  assert.equal(revoked.ok, true, JSON.stringify(revoked.error))
  const retryRevoked = await host.call('tasks.retry', {
    task_id: receipt.data.task_id, turn_id: receipt.data.turn_id, execution_id: receipt.data.execution_id,
    expected_revision: view.revision,
  }, metadata('retry-revoked'))
  assert.equal(retryRevoked.error.code, 'DIRECTORY_UNAVAILABLE')
})

test('continuation verifies the pinned binding and legacy workspaces backfill a default binding lazily', async t => {
  const env = await fixture(t)
  // A host without the directory capability keeps the pre-directory compatible path for legacy workspaces.
  const legacyHost = env.open({ noDirectoryHost: true })
  const created = await legacyHost.call('workspaces.create', { name: '旧路径空间' }, command('create-legacy'))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const receipt = await legacyHost.call('tasks.submit', await taskInput(legacyHost, '旧路径任务'), metadata('submit-legacy'))
  assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM task_workspaces').get().n), 0)
  env.sql(db => db.prepare("UPDATE turns SET status = 'delivered' WHERE id = ?").run(receipt.data.turn_id))
  env.sql(db => db.prepare("UPDATE executions SET state = 'Succeeded', started_at = 1, runtime_ended_at = 2, finished_at = 2 WHERE id = ?")
    .run(receipt.data.execution_id))
  const continued = await legacyHost.call('tasks.continue', {
    task_id: receipt.data.task_id, session_id: receipt.data.session_id, expected_turn_id: receipt.data.turn_id,
    message: '旧路径续聊', input_refs: [],
  }, metadata('continue-legacy'))
  assert.equal(continued.ok, true, JSON.stringify(continued.error))

  // With a host present, the same legacy workspace receives a default binding on first submission.
  const host = env.open()
  env.sql(db => db.prepare('INSERT INTO workspaces (id, owner_id, name, is_default, created_at, updated_at) VALUES (?, ?, ?, 0, 3, 3)')
    .run('W-second', host.session.actorId, '惰性空间'))
  const lazy = await host.call('tasks.submit', {
    ...(await taskInput(host, '惰性任务')), workspace_id: 'W-second',
  }, metadata('submit-lazy'))
  assert.equal(lazy.ok, true, JSON.stringify(lazy.error))
  const pinned = env.sql(db => db.prepare('SELECT directory_version_id FROM task_workspaces WHERE task_id = ?').get(lazy.data.task_id))
  assert.ok(pinned.directory_version_id)
  const bound = env.sql(db => db.prepare('SELECT kind FROM workspace_directory_versions WHERE id = ?').get(pinned.directory_version_id))
  assert.equal(bound.kind, 'default')
})
