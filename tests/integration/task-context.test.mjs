import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { createDesktopDispatch } from '../../apps/platform-host/dist/desktop-dispatch.mjs'
import { taskContextResultSchema } from '../../packages/contracts/dist/public/index.js'
import {
  createLocalIdentity, createPiCatalog, createPlatform, createTaskOperations, createTaskQueue, initializePiPreset,
} from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const route = 'agnes-cn/agnes-2.5-flash'
const hash = content => createHash('sha256').update(content).digest('hex')
const digest = letter => letter.repeat(64)
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
}
const readTables = ['requests', 'tasks', 'sessions', 'turns', 'messages', 'executions', 'snapshots', 'commands', 'events', 'runtime_session_bindings']

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-task-context-'))
  const filename = join(folder, 'test.sqlite')
  const closes = []
  let time = Date.UTC(2026, 11, 15, 8, 0, 0)
  let proof
  t.after(async () => {
    for (const close of closes.reverse()) close()
    await rm(folder, { recursive: true, force: true })
  })
  function open({ withTasks = true } = {}) {
    const storage = openStorage(filename, migrations)
    closes.push(storage.close)
    const deps = { transaction: storage.transaction, clock: () => time, newId: randomUUID, hash }
    const identity = createLocalIdentity({ ...deps, read: storage.identity, verify: () => true })
    proof ??= { instanceId: identity.prepare().instanceId, credentialRef: randomUUID(), publicKey: 'P'.repeat(60), signature: '', pending: true }
    const session = identity.authenticate(randomUUID(), proof)
    assert.ok(session)
    initializePiPreset(deps, session)
    const catalog = createPiCatalog({ ...deps, probe: async () => catalogReady })
    const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, deps)
    const task = createTaskOperations({ ...deps, catalog })
    const queue = createTaskQueue({ ...deps, catalog })
    const dispatch = withTasks
      ? createDesktopDispatch({ platform, authorize: identity.authorize, newId: randomUUID, catalog, tasks: task })
      : createDesktopDispatch({ platform, authorize: identity.authorize, newId: randomUUID })
    const generation = randomUUID()
    return {
      storage, session, task, queue, catalog,
      authenticate: () => identity.authenticate(randomUUID(), proof),
      workspace: storage.workspaces.findDefault(session.actorId).id,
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
  const counts = () => sql(db => readTables.map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n))
  return { open, sql, counts, now: () => time, advance: ms => { time += ms } }
}

async function submitInput(host, goal, inputRefs = []) {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  return {
    workspace_id: host.workspace, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal, input_refs: inputRefs,
  }
}

const continueInput = (receipt, message, extra = {}) => ({
  task_id: receipt.task_id, session_id: receipt.session_id, expected_turn_id: receipt.turn_id,
  message, input_refs: [], ...extra,
})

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

function contextSnapshot(sql, executionId) {
  return sql(db => db.prepare("SELECT id, schema_version, content_json, digest, captured_at FROM snapshots WHERE execution_id = ? AND kind = 'context'")
    .get(executionId))
}

test('tasks.context projects per-turn snapshot provenance with a strict whitelist and no writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const start = env.now()
  env.sql(db => db.prepare(`INSERT INTO input_refs
    (id, workspace_id, owner_id, version, name, object_ref, media_type, size_bytes, sha256, created_at, expires_at, purged_at)
    VALUES ('IN-OK', ?, ?, 2, 'report.csv', 'object-secret-ref', 'text/csv', 120, ?, ?, ?, NULL)`)
    .run(host.workspace, host.session.actorId, digest('a'), start - 1000, start + 60_000))

  const first = (await host.call('tasks.submit', await submitInput(host,
    '第一轮目标 BODY-MARKER-1 凭证 sk-test-FIRST123456789 路径 /Users/example/private.csv', ['IN-OK']), metadata('submit'))).data
  assert.ok(first)
  fakeFinish(env.sql, first)
  env.advance(10)
  const beforeRetry = (await host.call('tasks.get', { task_id: first.task_id })).data
  const retried = await host.call('tasks.retry', {
    task_id: beforeRetry.task_id, turn_id: beforeRetry.turn_id, execution_id: beforeRetry.execution_id,
    expected_revision: beforeRetry.revision, reason: '失败后重跑',
  }, metadata('retry'))
  assert.equal(retried.ok, true, JSON.stringify(retried.error))
  const second = retried.data
  assert.equal(second.attempt_no, 2)
  assert.notEqual(second.execution_id, first.execution_id)
  fakeFinish(env.sql, second)
  env.advance(10)

  // Two bindings on the retried execution: rebinding closes the previous row instead of deleting it.
  const firstBoundAt = env.now()
  host.storage.transaction(tx => tx.context.bindNativeSession({
    id: 'B-1', executionId: second.execution_id, runtime: 'pi', nativeSessionId: 'native-SECRET-A', boundAt: firstBoundAt,
  }))
  env.advance(5)
  const secondBoundAt = env.now()
  host.storage.transaction(tx => tx.context.bindNativeSession({
    id: 'B-2', executionId: second.execution_id, runtime: 'pi', nativeSessionId: 'native-SECRET-B', boundAt: secondBoundAt,
  }))

  // A prior-turn artifact reference is part of the next turn's fixed snapshot.
  env.advance(10)
  const thirdResponse = await host.call('tasks.continue', continueInput(second,
    '第二轮补充 BODY-MARKER-2 Bearer token-SECOND123456789'), metadata('turn-2'))
  assert.equal(thirdResponse.ok, true, JSON.stringify(thirdResponse.error))
  const third = thirdResponse.data
  fakeFinish(env.sql, third)
  env.advance(10)
  const fourth = (await host.call('tasks.continue', continueInput(third, '第三轮补充 BODY-MARKER-3'), metadata('turn-3'))).data
  assert.ok(fourth)

  const snapshots = {
    first: contextSnapshot(env.sql, first.execution_id),
    second: contextSnapshot(env.sql, second.execution_id),
    third: contextSnapshot(env.sql, third.execution_id),
    fourth: contextSnapshot(env.sql, fourth.execution_id),
  }
  assert.equal(snapshots.first.digest, snapshots.second.digest)
  const thirdSpec = JSON.parse(snapshots.third.content_json)
  thirdSpec.artifact_refs = [{
    artifact_id: 'AR-1', turn_id: first.turn_id, execution_id: second.execution_id,
    name: 'result.md', sha256: digest('e'), availability: 'available',
  }]
  const thirdJson = JSON.stringify(thirdSpec)
  env.sql(db => db.prepare("UPDATE snapshots SET content_json = ?, digest = ? WHERE execution_id = ? AND kind = 'context'")
    .run(thirdJson, hash(thirdJson), third.execution_id))
  snapshots.third = { ...snapshots.third, content_json: thirdJson, digest: hash(thirdJson) }

  const before = env.counts()
  const response = await host.call('tasks.context', { task_id: first.task_id })
  assert.equal(response.ok, true, JSON.stringify(response.error))
  const result = taskContextResultSchema.parse(response.data)
  assert.deepEqual(env.counts(), before)
  assert.equal(result.task_id, first.task_id)
  assert.deepEqual(result.turns.map(turn => [turn.turn_no, turn.execution_id, turn.attempt_no, turn.schema_version]), [
    [1, second.execution_id, 2, 2], [2, third.execution_id, 1, 2], [3, fourth.execution_id, 1, 2],
  ])

  const [turn1, turn2, turn3] = result.turns
  const firstStored = JSON.parse(snapshots.second.content_json)
  assert.equal(turn1.turn_id, first.turn_id)
  assert.equal(turn1.snapshot_digest, snapshots.second.digest)
  assert.equal(turn1.captured_at, new Date(snapshots.second.captured_at).toISOString())
  assert.deepEqual(turn1.history_messages, [])
  assert.deepEqual(turn1.input_refs, [{
    input_id: 'IN-OK', version: 2, name: 'report.csv', media_type: 'text/csv', size_bytes: 120,
    sha256: digest('a'), expires_at: new Date(start + 60_000).toISOString(), authorization_conclusion: 'allowed',
  }])
  assert.deepEqual(turn1.artifact_refs, [])
  assert.deepEqual(turn1.authorization, {
    basis: 'local_session', auth_version: firstStored.authorization.auth_version, security_epoch: firstStored.authorization.security_epoch,
  })
  assert.deepEqual(turn1.native_bindings, [
    { runtime: 'pi', bound_at: new Date(firstBoundAt).toISOString(), ended_at: new Date(secondBoundAt).toISOString() },
    { runtime: 'pi', bound_at: new Date(secondBoundAt).toISOString(), ended_at: null },
  ])

  const secondStored = JSON.parse(snapshots.third.content_json)
  assert.equal(turn2.snapshot_digest, snapshots.third.digest)
  assert.equal(turn2.captured_at, new Date(snapshots.third.captured_at).toISOString())
  assert.deepEqual(turn2.history_messages, secondStored.history_messages)
  assert.equal(turn2.history_messages.length, 1)
  assert.equal(turn2.history_messages[0].turn_id, first.turn_id)
  assert.deepEqual(turn2.input_refs, [])
  assert.deepEqual(turn2.artifact_refs, [{
    artifact_id: 'AR-1', turn_id: first.turn_id, execution_id: second.execution_id,
    name: 'result.md', sha256: digest('e'), availability: 'available',
  }])
  assert.deepEqual(turn2.native_bindings, [])
  assert.equal(turn3.history_messages.length, 2)
  assert.deepEqual(turn3.artifact_refs, [])

  // Only whitelisted keys leave the service; bodies, credentials, host paths and native handles never do.
  assert.deepEqual(Object.keys(turn1).sort(), [
    'artifact_refs', 'attempt_no', 'authorization', 'captured_at', 'execution_id', 'history_messages',
    'input_refs', 'native_bindings', 'schema_version', 'snapshot_digest', 'turn_id', 'turn_no',
  ])
  assert.deepEqual(Object.keys(turn1.input_refs[0]).sort(), [
    'authorization_conclusion', 'expires_at', 'input_id', 'media_type', 'name', 'sha256', 'size_bytes', 'version',
  ])
  assert.deepEqual(Object.keys(turn2.artifact_refs[0]).sort(), [
    'artifact_id', 'availability', 'execution_id', 'name', 'sha256', 'turn_id',
  ])
  const serialized = JSON.stringify(result)
  for (const marker of [
    'BODY-MARKER-1', 'BODY-MARKER-2', 'BODY-MARKER-3', 'sk-test-', 'token-SECOND', '/Users/example',
    host.session.credentialRef, 'native-SECRET', 'object-secret-ref', 'object-result', 'source-secret-ref',
    'actor_id', 'workspace_id', 'instance_id', 'native_session_id', 'object_ref', 'checked_at', 'authorization_basis',
  ]) {
    assert.equal(serialized.includes(marker), false, marker)
  }

  // Selectors narrow to a single turn or to a specific attempt without losing provenance.
  const byTurn = taskContextResultSchema.parse((await host.call('tasks.context', { task_id: first.task_id, turn_id: third.turn_id })).data)
  assert.deepEqual(byTurn.turns.map(turn => turn.turn_id), [third.turn_id])
  const byExecution = taskContextResultSchema.parse((await host.call('tasks.context', { task_id: first.task_id, execution_id: first.execution_id })).data)
  assert.deepEqual(byExecution.turns.map(turn => [turn.execution_id, turn.attempt_no, turn.captured_at]), [
    [first.execution_id, 1, new Date(snapshots.first.captured_at).toISOString()],
  ])
  assert.equal(byExecution.turns[0].snapshot_digest, snapshots.first.digest)
  for (const selector of [
    { task_id: first.task_id, turn_id: third.turn_id, execution_id: second.execution_id },
    { task_id: first.task_id, turn_id: 'U-missing' },
    { task_id: first.task_id, execution_id: 'E-missing' },
    { task_id: 'T-missing' },
  ]) {
    const failed = await host.call('tasks.context', selector)
    assert.equal(failed.ok, false)
    assert.equal(failed.error.code, 'RESOURCE_NOT_FOUND', JSON.stringify(selector))
  }

  // Another task's execution cannot be read through this task's provenance.
  const otherTask = (await host.call('tasks.submit', await submitInput(host, '另一个任务'), metadata('other-task'))).data
  const crossTask = await host.call('tasks.context', { task_id: first.task_id, execution_id: otherTask.execution_id })
  assert.equal(crossTask.ok, false)
  assert.equal(crossTask.error.code, 'RESOURCE_NOT_FOUND')

  // A second principal cannot read the task even when holding a valid local session.
  const secondActor = randomUUID()
  env.sql(db => db.transaction(() => {
    const account = db.prepare('SELECT credential_ref FROM users LIMIT 1').get()
    db.prepare(`INSERT INTO users (id, login_name, display_name, credential_ref, status, auth_version, revision, created_at)
      VALUES (?, 'second', '第二用户', ?, 'active', 1, 1, ?)`)
      .run(secondActor, account.credential_ref, Date.UTC(2026, 11, 15))
    db.prepare('INSERT INTO user_roles (user_id, role, assigned_by, assigned_at) VALUES (?, ?, ?, ?)')
      .run(secondActor, 'Member', secondActor, Date.UTC(2026, 11, 15))
    db.prepare('UPDATE platform_state SET first_admin_id = ?').run(secondActor)
  })())
  const secondSession = host.authenticate()
  assert.ok(secondSession)
  assert.notEqual(secondSession.actorId, host.session.actorId)
  const foreign = await host.call('tasks.context', { task_id: first.task_id }, {}, secondSession)
  assert.equal(foreign.ok, false)
  assert.equal(foreign.error.code, 'RESOURCE_NOT_FOUND')
})

test('tasks.context keeps v1 snapshots minimal and fails closed when a snapshot digest is tampered', async t => {
  const env = await fixture(t)
  const host = env.open()
  const first = (await host.call('tasks.submit', await submitInput(host, '旧快照任务 BODY-V1-SECRET'), metadata('submit'))).data
  const boundAt = env.now()
  host.storage.transaction(tx => tx.context.bindNativeSession({
    id: 'B-v1', executionId: first.execution_id, runtime: 'codex', nativeSessionId: 'native-V1-SECRET', boundAt,
  }))
  const original = contextSnapshot(env.sql, first.execution_id)
  const originalSpec = JSON.parse(original.content_json)
  // Rewrite the stored context snapshot into the legacy v1 shape to prove old rows still project minimally.
  const v1Spec = {
    actor_id: originalSpec.actor_id, instance_id: originalSpec.instance_id, workspace_id: originalSpec.workspace_id,
    auth_version: originalSpec.auth_version, security_epoch: originalSpec.security_epoch, input_refs: [],
  }
  const v1Json = JSON.stringify(v1Spec)
  env.sql(db => db.prepare("UPDATE snapshots SET schema_version = 1, content_json = ?, digest = ? WHERE execution_id = ? AND kind = 'context'")
    .run(v1Json, hash(v1Json), first.execution_id))

  const response = await host.call('tasks.context', { task_id: first.task_id })
  assert.equal(response.ok, true, JSON.stringify(response.error))
  const result = taskContextResultSchema.parse(response.data)
  assert.equal(result.turns.length, 1)
  const [turn] = result.turns
  assert.equal(turn.schema_version, 1)
  assert.equal(turn.snapshot_digest, hash(v1Json))
  assert.equal(turn.captured_at, new Date(original.captured_at).toISOString())
  assert.deepEqual(turn.history_messages, [])
  assert.deepEqual(turn.input_refs, [])
  assert.deepEqual(turn.artifact_refs, [])
  assert.equal(turn.authorization, null)
  assert.deepEqual(turn.native_bindings, [
    { runtime: 'codex', bound_at: new Date(boundAt).toISOString(), ended_at: null },
  ])
  const serialized = JSON.stringify(result)
  for (const marker of ['BODY-V1-SECRET', 'native-V1-SECRET', 'actor_id', 'instance_id', 'workspace_id']) {
    assert.equal(serialized.includes(marker), false, marker)
  }

  // Content that no longer matches its digest is rejected instead of being projected.
  env.sql(db => db.prepare("UPDATE snapshots SET content_json = ? WHERE execution_id = ? AND kind = 'context'")
    .run(v1Json + ' ', first.execution_id))
  const tampered = await host.call('tasks.context', { task_id: first.task_id })
  assert.equal(tampered.ok, false)
  assert.equal(tampered.error.code, 'INTERNAL_ERROR')
})

test('tasks.context is unavailable when the host does not register task operations', async t => {
  const env = await fixture(t)
  const host = env.open({ withTasks: false })
  const before = env.counts()
  const response = await host.call('tasks.context', { task_id: 'T-17' })
  assert.equal(response.ok, false)
  assert.equal(response.error.code, 'CAPABILITY_REQUIRED')
  assert.deepEqual(env.counts(), before)
})
