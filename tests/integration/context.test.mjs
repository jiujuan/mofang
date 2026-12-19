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
  assembleTurnContext, CONTEXT_LIMITS, createLocalIdentity, createPiCatalog, createPlatform,
  createTaskOperations, createTaskQueue, initializePiPreset, loadTurnContextView,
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
const graphTables = ['requests', 'tasks', 'sessions', 'turns', 'messages', 'executions', 'snapshots', 'commands', 'events']

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-context-'))
  const filename = join(folder, 'test.sqlite')
  const closes = []
  let time = Date.UTC(2026, 11, 15, 8, 0, 0)
  let proof
  let probe = async () => catalogReady
  t.after(async () => {
    for (const close of closes.reverse()) close()
    await rm(folder, { recursive: true, force: true })
  })
  function open() {
    const storage = openStorage(filename, migrations)
    closes.push(storage.close)
    const deps = { transaction: storage.transaction, clock: () => time, newId: randomUUID, hash }
    const identity = createLocalIdentity({ ...deps, read: storage.identity, verify: () => true })
    proof ??= { instanceId: identity.prepare().instanceId, credentialRef: randomUUID(), publicKey: 'P'.repeat(60), signature: '', pending: true }
    const session = identity.authenticate(randomUUID(), proof)
    assert.ok(session)
    initializePiPreset(deps, session)
    const catalog = createPiCatalog({ ...deps, probe: () => probe() })
    const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, deps)
    const task = createTaskOperations({ ...deps, catalog })
    const queue = createTaskQueue({ ...deps, catalog })
    const dispatch = createDesktopDispatch({ platform, authorize: identity.authorize, newId: randomUUID, catalog, tasks: task })
    const generation = randomUUID()
    return {
      storage, session, task, queue, catalog,
      authenticate: () => identity.authenticate(randomUUID(), proof),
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
  const counts = () => sql(db => graphTables.map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n))
  return { open, sql, counts, now: () => time, advance: ms => { time += ms }, useProbe: fn => { probe = fn } }
}

async function submitInput(host, goal) {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  return {
    workspace_id: host.workspace, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id,
    goal, input_refs: [],
  }
}

const continueInput = (receipt, message, extra = {}) => ({
  task_id: receipt.task_id, session_id: receipt.session_id, expected_turn_id: receipt.turn_id,
  message, input_refs: [], ...extra,
})

function receiver() {
  const sent = []
  return { generation: randomUUID(), isCurrent: () => true, send: command => { sent.push(command) }, sent }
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

test('per-turn context snapshots stay isolated, ordered, digestable and readable after restart', async t => {
  const env = await fixture(t)
  const host = env.open()
  const first = (await host.call('tasks.submit', await submitInput(host,
    '第一轮目标 BODY-MARKER-1 凭证 sk-test-FIRST123456789 路径 /Users/example/private.csv'), metadata('submit'))).data
  assert.ok(first)
  fakeFinish(env.sql, first)
  env.advance(10)
  const second = (await host.call('tasks.continue', continueInput(first,
    '第二轮补充 BODY-MARKER-2 Bearer token-SECOND123456789'), metadata('turn-2'))).data
  assert.ok(second)
  fakeFinish(env.sql, second)
  env.advance(10)
  const third = (await host.call('tasks.continue', continueInput(second, '第三轮补充 BODY-MARKER-3'), metadata('turn-3'))).data
  assert.ok(third)

  const stored = env.sql(db => ({
    messages: db.prepare('SELECT id, turn_id, role, content, sequence FROM messages ORDER BY sequence').all(),
    snapshots: Object.fromEntries(db.prepare("SELECT execution_id, id, schema_version, content_json, digest FROM snapshots WHERE kind = 'context'")
      .all().map(row => [row.execution_id, row])),
  }))
  assert.deepEqual(stored.messages.map(message => [message.turn_id, message.role, message.sequence]), [
    [first.turn_id, 'user', 1], [second.turn_id, 'user', 3], [third.turn_id, 'user', 5],
  ])
  const firstSnapshot = stored.snapshots[first.execution_id]
  const secondSnapshot = stored.snapshots[second.execution_id]
  const thirdSnapshot = stored.snapshots[third.execution_id]
  assert.equal(new Set([firstSnapshot.id, secondSnapshot.id, thirdSnapshot.id]).size, 3)
  for (const row of [firstSnapshot, secondSnapshot, thirdSnapshot]) {
    assert.equal(row.schema_version, 2)
    assert.equal(row.digest, hash(row.content_json))
    const content = JSON.parse(row.content_json)
    assert.equal(content.authorization.basis, 'local_session')
    assert.equal(content.authorization.actor_id, host.session.actorId)
    assert.equal(content.authorization.workspace_id, host.workspace)
    for (const marker of ['BODY-MARKER-1', 'BODY-MARKER-2', 'BODY-MARKER-3', 'sk-test-', 'token-SECOND', '/Users/example', proofCredential(host)]) {
      assert.equal(row.content_json.includes(marker), false, marker)
    }
  }
  const [message1, message2] = stored.messages
  const context1 = JSON.parse(firstSnapshot.content_json)
  const context2 = JSON.parse(secondSnapshot.content_json)
  const context3 = JSON.parse(thirdSnapshot.content_json)
  assert.deepEqual(context1.history_messages, [])
  assert.deepEqual(context2.history_messages, [
    { message_id: message1.id, turn_id: first.turn_id, role: 'user', sequence: 1 },
  ])
  assert.deepEqual(context3.history_messages, [
    { message_id: message1.id, turn_id: first.turn_id, role: 'user', sequence: 1 },
    { message_id: message2.id, turn_id: second.turn_id, role: 'user', sequence: 3 },
  ])
  assert.deepEqual(context1.input_refs, [])
  assert.deepEqual(context1.artifact_refs, [])

  host.storage.close()
  const restarted = env.open()
  const views = restarted.storage.transaction(tx => ({
    first: loadTurnContextView(tx, first.execution_id, hash),
    second: loadTurnContextView(tx, second.execution_id, hash),
    third: loadTurnContextView(tx, third.execution_id, hash),
  }))
  assert.equal(views.first.schema_version, 2)
  assert.equal(views.first.snapshot_digest, firstSnapshot.digest)
  assert.equal(views.first.current_message_id, message1.id)
  assert.deepEqual(views.first.messages.map(message => message.message_id), [message1.id])
  assert.deepEqual(views.second.messages.map(message => message.message_id), [message1.id, message2.id])
  assert.deepEqual(views.third.messages.map(message => [message.message_id, message.sequence]),
    [[message1.id, 1], [message2.id, 3], [stored.messages[2].id, 5]])
  assert.equal(views.third.current_message_id, stored.messages[2].id)
  assert.equal(Object.isFrozen(views.third), true)
  assert.equal(Object.isFrozen(views.third.messages), true)
  const firstContent = views.first.messages[0].content
  assert.equal(firstContent.includes('sk-test-FIRST123456789'), false)
  assert.equal(firstContent.includes('/Users/example/private.csv'), false)
  assert.match(firstContent, /\[REDACTED\]/)
  assert.match(firstContent, /\[REDACTED_PATH\]/)
  assert.match(firstContent, /BODY-MARKER-1/)
  const secondContent = views.second.messages[1].content
  assert.equal(secondContent.includes('token-SECOND123456789'), false)
  assert.match(secondContent, /BODY-MARKER-2/)
  assert.equal(views.second.authorization.basis, 'local_session')
  assert.equal(JSON.stringify(views.second.snapshot).includes('BODY-MARKER'), false)

  env.sql(db => db.prepare("UPDATE snapshots SET digest = ? WHERE execution_id = ? AND kind = 'context'")
    .run('0'.repeat(64), first.execution_id))
  assert.throws(() => restarted.storage.transaction(tx => loadTurnContextView(tx, first.execution_id, hash)),
    error => error.code === 'INTERNAL_ERROR')
})

function proofCredential(host) {
  // The session carries an opaque credential reference that must never leak into context snapshots.
  return host.session.credentialRef
}

test('over-limit context rejects continuation with an explicit error and no writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const first = (await host.call('tasks.submit', await submitInput(host, '原始目标'), metadata('submit'))).data
  fakeFinish(env.sql, first)
  env.advance(10)
  env.sql(db => db.prepare('UPDATE messages SET content = ? WHERE turn_id = ?')
    .run('x'.repeat(CONTEXT_LIMITS.messageBytes + 1), first.turn_id))
  const before = env.counts()
  const response = await host.call('tasks.continue', continueInput(first, '超限续聊'), metadata('over-limit'))
  assert.equal(response.ok, false)
  assert.equal(response.error.code, 'CONTEXT_LIMIT_EXCEEDED')
  assert.deepEqual(env.counts(), before)
  assert.deepEqual((await host.call('requests.lookup', { operation: 'tasks.continue', idempotency_key: 'over-limit' })).data,
    { status: 'not_found' })
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM executions').get().n), 1)
})

test('expired, purged, cross-owner and unavailable references are rejected and never enter context', async t => {
  const env = await fixture(t)
  const host = env.open()
  const now = env.now()
  env.sql(db => db.transaction(() => {
    db.prepare(`INSERT INTO users (id, login_name, display_name, credential_ref, status, created_at)
      VALUES ('U-other', 'other', 'Other', 'other-credential', 'active', ?)`).run(now)
    db.prepare(`INSERT INTO workspaces (id, owner_id, name, created_at, updated_at)
      VALUES ('W-other', 'U-other', 'Other', ?, ?)`).run(now, now)
    const addRef = db.prepare(`INSERT INTO input_refs
      (id, workspace_id, owner_id, version, name, object_ref, media_type, size_bytes, sha256, created_at, expires_at, purged_at)
      VALUES (?, ?, ?, ?, ?, ?, 'text/csv', 120, ?, ?, ?, ?)`)
    addRef.run('IN-OK', host.workspace, host.session.actorId, 2, 'report.csv', 'object-ok', digest('a'), now - 1000, now + 60_000, null)
    addRef.run('IN-EXPIRED', host.workspace, host.session.actorId, 1, 'old.csv', 'object-expired', digest('b'), now - 2000, now - 1000, null)
    addRef.run('IN-PURGED', host.workspace, host.session.actorId, 1, 'purged.csv', 'object-purged', digest('c'), now - 2000, now + 60_000, now - 100)
    addRef.run('IN-FOREIGN', 'W-other', 'U-other', 1, 'foreign.csv', 'object-foreign', digest('d'), now - 1000, now + 60_000, null)
  })())
  const request = (inputRefs, artifactRefs = [], sessionId = 'S-context', taskId = 'T-context') => ({
    actorId: host.session.actorId, session: host.session, sessionId, workspaceId: host.workspace,
    taskId, turnId: 'U-context-2', turnNo: 2, message: { id: 'M-context-2', role: 'user', content: '继续', sequence: 3, createdAt: now },
    inputRefs, artifactRefs, now,
  })
  const valid = host.storage.transaction(tx => assembleTurnContext(tx, request(['IN-OK']), hash))
  assert.deepEqual(valid.snapshot.input_refs, [{
    input_id: 'IN-OK', version: 2, name: 'report.csv', media_type: 'text/csv', size_bytes: 120,
    sha256: digest('a'), expires_at: new Date(now + 60_000).toISOString(),
  }])
  for (const ids of [['IN-EXPIRED'], ['IN-PURGED'], ['IN-FOREIGN'], ['IN-MISSING']]) {
    assert.throws(() => host.storage.transaction(tx => assembleTurnContext(tx, request(ids), hash)),
      error => error.code === 'INPUT_REF_UNAVAILABLE', ids[0])
  }
  assert.equal(JSON.stringify(valid.snapshot).includes('IN-EXPIRED'), false)

  // A real prior-turn artifact enters context only while available, unexpired and inside the same task.
  const first = (await host.call('tasks.submit', await submitInput(host, '生成结果'), metadata('submit'))).data
  fakeFinish(env.sql, first)
  env.advance(10)
  env.sql(db => db.transaction(() => {
    const item = db.prepare("SELECT id FROM delivery_items WHERE task_id = ? AND item_key = 'result'").get(first.task_id)
    const event = db.prepare('SELECT id FROM events WHERE execution_id = ?').get(first.execution_id)
    db.prepare(`INSERT INTO delivery_attempts
      (id, task_id, item_id, execution_id, source_event_id, source_file_id, source_ref, sha256, attempt_no,
        trigger_kind, status, created_at, finished_at)
      VALUES ('DA-1', ?, ?, ?, ?, 'FILE-1', 'source-ref', ?, 1, 'initial', 'verified', ?, ?)`)
      .run(first.task_id, item.id, first.execution_id, event.id, digest('e'), now, now)
    db.prepare(`INSERT INTO artifacts
      (id, attempt_id, execution_id, item_id, source_file_id, source_event_id, sha256, name, media_type,
        size_bytes, object_ref, validation_json, availability, registered_at)
      VALUES ('AR-1', 'DA-1', ?, ?, 'FILE-1', ?, ?, 'result.md', 'text/markdown', 12, 'object-result', '{}', 'available', ?)`)
      .run(first.execution_id, item.id, event.id, digest('e'), now)
  })())
  const artifactRequest = {
    actorId: host.session.actorId, session: host.session, sessionId: first.session_id, workspaceId: host.workspace,
    taskId: first.task_id, turnId: 'U-next', turnNo: 2,
    message: { id: 'M-next', role: 'user', content: '继续基于结果', sequence: 3, createdAt: env.now() },
    inputRefs: [], artifactRefs: ['AR-1'], now: env.now(),
  }
  const withArtifact = host.storage.transaction(tx => assembleTurnContext(tx, artifactRequest, hash))
  assert.deepEqual(withArtifact.snapshot.artifact_refs, [{
    artifact_id: 'AR-1', turn_id: first.turn_id, execution_id: first.execution_id,
    name: 'result.md', sha256: digest('e'), availability: 'available',
  }])
  assert.equal(withArtifact.snapshot.history_messages.length, 1)
  assert.equal(withArtifact.snapshot.history_messages[0].turn_id, first.turn_id)
  for (const mutation of [
    "UPDATE artifacts SET availability = 'quarantined' WHERE id = 'AR-1'",
    "UPDATE artifacts SET availability = 'expired' WHERE id = 'AR-1'",
    "UPDATE artifacts SET availability = 'available', purged_at = 1 WHERE id = 'AR-1'",
    "UPDATE artifacts SET purged_at = NULL, expires_at = 1 WHERE id = 'AR-1'",
  ]) {
    env.sql(db => db.exec(mutation))
    assert.throws(() => host.storage.transaction(tx => assembleTurnContext(tx, artifactRequest, hash)),
      error => error.code === 'ARTIFACT_UNAVAILABLE', mutation)
  }
})

test('runtime session bindings keep platform task identity and enforce one active native binding', async t => {
  const env = await fixture(t)
  const host = env.open()
  const first = (await host.call('tasks.submit', await submitInput(host, '绑定测试一'), metadata('one'))).data
  const initialTask = env.sql(db => db.prepare('SELECT id, revision, result FROM tasks WHERE id = ?').get(first.task_id))
  const initialSession = env.sql(db => db.prepare('SELECT id, last_sequence FROM sessions WHERE id = ?').get(first.session_id))

  const firstBinding = host.storage.transaction(tx => tx.context.bindNativeSession({
    id: 'B-1', executionId: first.execution_id, runtime: 'pi', nativeSessionId: 'native-A', boundAt: env.now(),
  }))
  assert.deepEqual(firstBinding, {
    id: 'B-1', executionId: first.execution_id, runtime: 'pi', nativeSessionId: 'native-A', boundAt: env.now(), endedAt: null,
  })
  assert.equal(host.storage.transaction(tx => tx.context.currentBinding(first.execution_id)).nativeSessionId, 'native-A')
  assert.equal(host.storage.transaction(tx => tx.context.bindingByNative('pi', 'native-A')).executionId, first.execution_id)

  env.advance(100)
  const secondBinding = host.storage.transaction(tx => tx.context.bindNativeSession({
    id: 'B-2', executionId: first.execution_id, runtime: 'pi', nativeSessionId: 'native-B', boundAt: env.now(),
  }))
  assert.equal(secondBinding.nativeSessionId, 'native-B')
  const history = host.storage.transaction(tx => tx.context.bindings(first.execution_id))
  assert.deepEqual(history.map(binding => [binding.id, binding.nativeSessionId, binding.endedAt]), [
    ['B-1', 'native-A', env.now()], ['B-2', 'native-B', null],
  ])
  assert.equal(host.storage.transaction(tx => tx.context.bindingByNative('pi', 'native-A')), undefined)
  // Changing the native identifier never rewrites the platform task, session or execution identity.
  assert.deepEqual(env.sql(db => db.prepare('SELECT id, revision, result FROM tasks WHERE id = ?').get(first.task_id)), initialTask)
  assert.deepEqual(env.sql(db => db.prepare('SELECT id, last_sequence FROM sessions WHERE id = ?').get(first.session_id)), initialSession)
  const view = (await host.call('tasks.get', { task_id: first.task_id })).data
  assert.equal(view.task_id, first.task_id)
  assert.equal(view.session_id, first.session_id)
  assert.equal(view.execution_id, first.execution_id)

  const repeated = host.storage.transaction(tx => tx.context.bindNativeSession({
    id: 'B-3', executionId: first.execution_id, runtime: 'pi', nativeSessionId: 'native-B', boundAt: env.now() + 10,
  }))
  assert.equal(repeated.id, 'B-2')
  assert.equal(host.storage.transaction(tx => tx.context.bindings(first.execution_id)).length, 2)

  env.advance(10)
  const secondTask = (await host.call('tasks.submit', await submitInput(host, '绑定测试二'), metadata('two'))).data
  assert.throws(() => host.storage.transaction(tx => tx.context.bindNativeSession({
    id: 'B-conflict', executionId: secondTask.execution_id, runtime: 'pi', nativeSessionId: 'native-B', boundAt: env.now(),
  })), /Native session already bound/)
  env.advance(10)
  host.storage.transaction(tx => tx.context.bindNativeSession({
    id: 'B-4', executionId: first.execution_id, runtime: 'pi', nativeSessionId: 'native-C', boundAt: env.now(),
  }))
  const reassigned = host.storage.transaction(tx => tx.context.bindNativeSession({
    id: 'B-5', executionId: secondTask.execution_id, runtime: 'pi', nativeSessionId: 'native-B', boundAt: env.now() + 10,
  }))
  assert.equal(reassigned.executionId, secondTask.execution_id)
  assert.equal(host.storage.transaction(tx => tx.context.currentBinding(first.execution_id)).nativeSessionId, 'native-C')
  assert.equal(host.storage.transaction(tx => tx.context.currentBinding(secondTask.execution_id)).nativeSessionId, 'native-B')
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM tasks').get().n), 2)
})

test('dispatch authorization rechecks the persisted context through the context module', async t => {
  const env = await fixture(t)
  const host = env.open()
  const first = (await host.call('tasks.submit', await submitInput(host, '授权校验'), metadata('auth'))).data
  const original = env.sql(db => db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'context'")
    .get(first.execution_id)).content_json
  const tampered = JSON.parse(original)
  tampered.authorization.basis = 'grant'
  env.sql(db => db.prepare("UPDATE snapshots SET content_json = ? WHERE execution_id = ? AND kind = 'context'")
    .run(JSON.stringify(tampered), first.execution_id))
  const sink = receiver()
  assert.equal(await host.queue.dispatchNext(host.session, sink), undefined)
  assert.equal(sink.sent.length, 0)
  const failed = env.sql(db => db.prepare('SELECT state, failure_phase, error_code FROM executions WHERE id = ?')
    .get(first.execution_id))
  assert.deepEqual(failed, { state: 'Failed', failure_phase: 'preparation', error_code: 'ACCESS_DENIED' })
  assert.equal(env.sql(db => db.prepare('SELECT phase FROM commands WHERE execution_id = ?').get(first.execution_id)).phase, 'voided')
})
