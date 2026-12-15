import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { createDesktopDispatch } from '../../apps/platform-host/src/desktop-dispatch.ts'
import { createLocalIdentity, createPiCatalog, createPlatform, createTaskOperations, createTaskQueue, initializePiPreset } from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const cn25 = 'agnes-cn/agnes-2.5-flash'
const cn30 = 'agnes-cn/agnes-3.0-flash'
const only30 = { schema_version: 1, default_binding_id: null, candidates: [
  { id: 'agnes-cn-30-flash', provider: 'agnes-cn', model: 'agnes-3.0-flash', route: cn30 },
] }
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [cn25, cn30].map(route => ({ route, routing: 'exact' })) },
}
const hash = content => createHash('sha256').update(content).digest('hex')
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })
const requestTableNames = ['requests', 'tasks', 'sessions', 'executions', 'snapshots', 'commands', 'events', 'delivery_items']

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-task-acceptance-'))
  const filename = join(folder, 'test.sqlite')
  const closes = []
  let time = Date.UTC(2026, 11, 14)
  let proof
  let probe = async () => catalogReady
  let lookups = 0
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
    const authenticate = () => identity.authenticate(randomUUID(), proof)
    const session = authenticate()
    assert.ok(session)
    const publish = policy => initializePiPreset(deps, session, policy)
    publish()
    const catalog = createPiCatalog({ ...deps, probe: () => { lookups++; return probe() } })
    const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, deps)
    const task = createTaskOperations({ ...deps, catalog })
    const queue = createTaskQueue({ ...deps, catalog })
    const dispatch = createDesktopDispatch(platform, identity.authorize, randomUUID, catalog, task)
    const generation = randomUUID()
    const call = async (operation, input, attempt, actor = session) => (await dispatch({
      kind: 'desktop.request', version: 1, id: randomUUID(), generation,
      request_id: randomUUID(), operation, input, ...attempt,
    }, actor, generation)).response
    return { storage, session, catalog, task, queue, call, publish, authenticate,
      workspace: storage.workspaces.findDefault(session.actorId).id }
  }
  function sql(run) {
    const db = new Database(filename)
    db.pragma('foreign_keys = ON')
    try { return run(db) } finally { db.close() }
  }
  const counts = () => sql(db => requestTableNames.map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n))
  return {
    open, sql, counts, lookups: () => lookups, advance: ms => { time += ms },
    useProbe: fn => { probe = fn },
  }
}

async function taskInput(host, route = cn25, goal = '原始目标') {
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  return { workspace_id: host.workspace, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates.find(entry => entry.selection.route === route).model_binding_id, goal, input_refs: [] }
}

function receiver() {
  const sent = []
  return { generation: randomUUID(), isCurrent: () => true, send: command => { sent.push(command) }, sent }
}

function fakeFinish(sql, receipt) {
  // Simulate T08 committing terminal evidence to release the slot.
  sql(db => db.transaction(() => {
    db.prepare("UPDATE executions SET state = 'Failed', failure_phase = 'execution' WHERE id = ?").run(receipt.execution_id)
    db.prepare("UPDATE tasks SET result = 'execution_failed' WHERE id = ?").run(receipt.task_id)
    db.prepare("UPDATE commands SET phase = 'settled' WHERE execution_id = ?").run(receipt.execution_id)
  })())
}

test('parallel same-key requests share one graph and reconcile a lost receipt after restart and republish', async t => {
  const env = await fixture(t)
  const host = env.open()
  const secondHost = env.open()
  const input = await taskInput(host)
  const [first, second] = await Promise.all([
    host.call('tasks.submit', { ...input, goal: '  原始目标  ' }, metadata('intent')),
    secondHost.call('tasks.submit', input, metadata('intent')),
  ])
  assert.equal(first.ok, true, JSON.stringify(first.error))
  assert.deepEqual(first.data, second.data)
  assert.notEqual(first.request_id, second.request_id)
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])
  const receipt = first.data
  assert.equal(receipt.execution_state, 'Queued')
  assert.equal(receipt.event_cursor.sequence, 1)
  assert.equal(receipt.turn_no, 1)
  assert.ok(receipt.turn_id)
  assert.deepEqual(receipt.delivery_items, [{ key: 'result', required: true, status: 'pending' }])
  const view = (await host.call('tasks.get', { task_id: receipt.task_id })).data
  assert.equal(view.workspace_id, host.workspace)
  assert.equal(view.session_id, receipt.session_id)
  assert.equal(view.execution_id, receipt.execution_id)
  assert.equal(view.diagnostic_id, receipt.diagnostic_id)
  assert.equal(view.turn_id, receipt.turn_id)
  assert.equal(view.turn_no, 1)
  assert.equal(view.turn_summaries.length, 1)
  assert.deepEqual({
    turn_id: view.turn_summaries[0].turn_id, turn_no: view.turn_summaries[0].turn_no,
    status: view.turn_summaries[0].status, execution_id: view.turn_summaries[0].execution_id,
  }, { turn_id: receipt.turn_id, turn_no: 1, status: 'pending', execution_id: receipt.execution_id })
  assert.equal(view.selected_model.requested_route.route, cn25)
  assert.equal(view.selected_model.actual_route, null)
  assert.equal(view.goal, '原始目标')
  env.sql(db => {
    const rows = db.prepare('SELECT kind, schema_version, content_json, digest FROM snapshots').all()
    const fixed = Object.fromEntries(rows.map(row => {
      assert.equal(row.digest, hash(row.content_json))
      return [row.kind, JSON.parse(row.content_json)]
    }))
    assert.equal(rows.find(row => row.kind === 'context').schema_version, 2)
    assert.deepEqual(fixed.policy.profile.allowed_tools, [])
    assert.equal(fixed.policy.profile.execution_timeout_ms, 120_000)
    assert.equal(fixed.policy.deliveries[0].name, 'result.md')
    assert.equal(fixed.context.schema_version, 2)
    assert.equal(fixed.context.actor_id, host.session.actorId)
    assert.equal(fixed.context.authorization.basis, 'local_session')
    assert.equal(fixed.context.authorization.actor_id, host.session.actorId)
    assert.deepEqual(fixed.context.history_messages, [])
    assert.deepEqual(fixed.context.input_refs, [])
    assert.deepEqual(fixed.context.artifact_refs, [])
    assert.equal(Object.hasOwn(fixed.context, 'credentialRef'), false)
    assert.equal(db.prepare('SELECT event_type, turn_id FROM events WHERE id = ?').get(receipt.event_cursor.event_id).event_type, 'task.accepted')
    assert.equal(db.prepare('SELECT turn_id FROM events WHERE id = ?').get(receipt.event_cursor.event_id).turn_id, receipt.turn_id)
    assert.deepEqual(db.prepare('SELECT id, turn_no, status FROM turns').all(),
      [{ id: receipt.turn_id, turn_no: 1, status: 'pending' }])
    assert.deepEqual(db.prepare('SELECT turn_id, role, content, sequence FROM messages').all(),
      [{ turn_id: receipt.turn_id, role: 'user', content: '原始目标', sequence: 1 }])
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  })
  assert.equal((await host.call('tasks.submit', { ...input, goal: '不同目标' }, metadata('intent'))).error.code, 'KEY_CONFLICT')
  const otherModel = await taskInput(host, cn30)
  assert.equal((await host.call('tasks.submit', otherModel, metadata('intent'))).error.code, 'KEY_CONFLICT')
  host.storage.close()
  secondHost.storage.close()
  const restarted = env.open()
  const changed = restarted.publish(only30)
  assert.notEqual(changed, receipt.agent_version_id)
  env.useProbe(async () => { assert.fail('Replays must not probe') })
  const probes = env.lookups()
  assert.deepEqual((await restarted.call('requests.lookup', { operation: 'tasks.submit', idempotency_key: 'intent' })).data,
    { status: 'found', resource: { operation: 'tasks.submit', task_id: receipt.task_id } })
  assert.deepEqual((await restarted.call('tasks.submit', input, metadata('intent'))).data, receipt)
  assert.equal((await restarted.call('tasks.submit', input, metadata('new-intent'))).error.code, 'VERSION_CHANGED')
  assert.equal(env.lookups(), probes)
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])
})

test('publication changes during the probe reject a new acceptance and preserve the pinned queued route', async t => {
  const env = await fixture(t)
  const host = env.open()
  const publisher = env.open()
  const input = await taskInput(host)
  const queued = await host.task.submitTask(host.session, input, metadata('pinned'))
  env.useProbe(async () => {
    assert.notEqual(publisher.publish(only30), queued.agent_version_id)
    return catalogReady
  })
  const rejected = await host.call('tasks.submit', input, metadata('race'))
  assert.equal(rejected.error.code, 'VERSION_CHANGED')
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])
  env.useProbe(async () => catalogReady)
  const sink = receiver()
  await host.queue.dispatchNext(host.session, sink)
  assert.equal(sink.sent.length, 1)
  assert.equal(sink.sent[0].execution_id, queued.execution_id)
  assert.equal(sink.sent[0].plan.route, cn25)
  assert.equal(sink.sent[0].plan.model_binding_id, input.model_binding_id)
})

test('last-step storage failure rolls back the entire graph and the original intent can be retried', async t => {
  const env = await fixture(t)
  const host = env.open()
  const input = await taskInput(host)
  env.sql(db => db.exec("CREATE TRIGGER reject_start BEFORE INSERT ON commands BEGIN SELECT RAISE(ABORT, 'private data'); END"))
  const response = await host.call('tasks.submit', input, metadata('rollback'))
  assert.equal(response.error.code, 'INTERNAL_ERROR')
  assert.equal(response.error.next_action, 'lookup_request')
  assert.doesNotMatch(JSON.stringify(response), /private data/)
  assert.deepEqual(env.counts(), [0, 0, 0, 0, 0, 0, 0, 0])
  const sink = receiver()
  assert.equal(await host.queue.dispatchNext(host.session, sink), undefined)
  assert.equal(sink.sent.length, 0)
  env.sql(db => db.exec('DROP TRIGGER reject_start'))
  assert.equal((await host.call('tasks.submit', input, metadata('rollback'))).ok, true)
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])
})

test('task selectors are workspace-scoped and invalid requests never reach the probe or acceptance database', async t => {
  const env = await fixture(t)
  const host = env.open()
  const own = await taskInput(host)
  const created = await host.call('workspaces.create', { name: '第二空间' }, metadata('space-two'))
  const other = created.data.workspace_id
  const [a, b, cross] = await Promise.all([
    host.task.submitTask(host.session, own, metadata('first')),
    host.task.submitTask(host.session, { ...own, goal: '第二问题' }, metadata('second')),
    host.task.submitTask(host.session, { ...own, workspace_id: other }, metadata('other')),
  ])
  const first = (await host.call('tasks.list', { workspace_id: host.workspace, limit: 1 })).data
  const second = (await host.call('tasks.list', { workspace_id: host.workspace, cursor: first.next_cursor })).data
  assert.deepEqual([...first.items, ...second.items].map(item => item.task_id), [a.task_id, b.task_id].sort().reverse())
  assert.equal(second.next_cursor, null)
  assert.deepEqual((await host.call('tasks.list', { workspace_id: other })).data.items.map(item => item.task_id), [cross.task_id])
  assert.equal((await host.call('tasks.list', { workspace_id: other, cursor: a.task_id })).error.code, 'INVALID_CURSOR')
  const recent = (await host.call('tasks.recent', { limit: 2 })).data
  assert.equal(recent.items.length, 2)
  const recentRest = (await host.call('tasks.recent', { limit: 2, cursor: recent.next_cursor })).data
  assert.equal(recentRest.next_cursor, null)
  assert.deepEqual([...recent.items, ...recentRest.items].map(item => item.task_id), [a.task_id, b.task_id, cross.task_id].sort().reverse())
  assert.equal((await host.call('tasks.recent', { cursor: 'missing' })).error.code, 'INVALID_CURSOR')
  assert.equal((await host.call('tasks.get', { task_id: a.task_id }, undefined, null)).error.code, 'SESSION_EXPIRED')
  assert.equal((await host.call('tasks.get', { task_id: 'guessed' })).error.code, 'RESOURCE_NOT_FOUND')
  assert.equal((await host.call('tasks.submit', { ...own, workspace_id: 'foreign' }, metadata('first'))).error.code, 'RESOURCE_NOT_FOUND')
  const probes = env.lookups()
  for (const forged of [{ route: cn30 }, { owner_id: 'other' }, { input_refs: ['attachment'] }, { goal: '  ' }]) {
    assert.equal((await host.call('tasks.submit', { ...own, ...forged }, metadata('invalid'))).error.code, 'MALFORMED_REQUEST')
  }
  for (const id of ['bogus', undefined]) {
    assert.equal((await host.call('tasks.submit', { ...own, model_binding_id: id }, metadata('forged'))).error.code, 'INVALID_MODEL_BINDING')
  }
  assert.equal(env.lookups(), probes)
  assert.deepEqual(env.counts(), [4, 3, 3, 3, 12, 3, 3, 3])
})

test('single slot spans workspaces and queued cancellation permanently prevents B from reaching the receiver', async t => {
  const env = await fixture(t)
  const host = env.open()
  const base = await taskInput(host)
  const a = await host.task.submitTask(host.session, { ...base, goal: 'A' }, metadata('A'))
  env.advance(10)
  const workspace = (await host.call('workspaces.create', { name: '另一个执行空间' }, metadata('space'))).data.workspace_id
  const b = await host.task.submitTask(host.session, { ...base, workspace_id: workspace, goal: 'B' }, metadata('B'))
  env.advance(10)
  const c = await host.task.submitTask(host.session, { ...base, goal: 'C' }, metadata('C'))
  const sink = receiver()
  const another = env.open()
  await Promise.all([host.queue.dispatchNext(host.session, sink), another.queue.dispatchNext(another.session, sink)])
  assert.deepEqual(sink.sent.map(command => command.execution_id), [a.execution_id])
  const aView = host.task.getTask(host.session, { task_id: a.task_id })
  assert.equal(aView.execution_state, 'Starting')
  assert.equal(aView.runtime_outcome, null)
  const cancel = { task_id: b.task_id, expected_revision: 1 }
  const stopped = await host.call('tasks.cancel', cancel, metadata('cancel-B'))
  assert.equal(stopped.data.confirmed_stopped, true)
  assert.deepEqual((await host.call('tasks.cancel', cancel, metadata('cancel-B'))).data, stopped.data)
  assert.deepEqual((await host.call('requests.lookup', { operation: 'tasks.cancel', idempotency_key: 'cancel-B' })).data,
    { status: 'found', resource: { operation: 'tasks.cancel', task_id: b.task_id } })
  assert.equal((await host.call('tasks.cancel', { task_id: a.task_id, expected_revision: aView.revision }, metadata('cancel-A'))).error.code,
    'CAPABILITY_REQUIRED')
  fakeFinish(env.sql, a)
  await host.queue.dispatchNext(host.session, sink)
  assert.deepEqual(sink.sent.map(command => command.execution_id), [a.execution_id, c.execution_id])
  const timeline = env.sql(db => db.prepare(`SELECT sequence, json_extract(payload_json,'$.execution_state') AS state
    FROM events WHERE execution_id = ? ORDER BY sequence`).all(b.execution_id))
  assert.deepEqual(timeline, [{ sequence: 1, state: 'Queued' }, { sequence: 2, state: 'Cancelled' }])
  assert.equal(env.sql(db => db.prepare('SELECT phase FROM commands WHERE execution_id = ?').get(b.execution_id).phase), 'voided')
})

test('a cancel during Preparing wins before durable send and a receiver failure never replays Sending', async t => {
  const env = await fixture(t)
  const host = env.open()
  const base = await taskInput(host)
  const first = await host.task.submitTask(host.session, base, metadata('before'))
  const sink = receiver()
  let release
  let entered
  const preparing = new Promise(resolve => { entered = resolve })
  env.useProbe(() => new Promise(resolve => { release = resolve; entered() }))
  const pending = host.queue.dispatchNext(host.session, sink)
  await preparing
  assert.equal((await host.call('tasks.cancel', { task_id: first.task_id, expected_revision: 1 }, metadata('stale'))).error.code, 'REVISION_CONFLICT')
  const detail = host.task.getTask(host.session, { task_id: first.task_id })
  assert.equal(detail.execution_state, 'Preparing')
  assert.equal((await host.call('tasks.cancel', { task_id: first.task_id, expected_revision: detail.revision }, metadata('won'))).ok, true)
  release(catalogReady)
  assert.equal(await pending, undefined)
  assert.equal(sink.sent.length, 0)
  env.useProbe(async () => catalogReady)
  const next = await host.task.submitTask(host.session, { ...base, goal: '发送意图先写入' }, metadata('sending'))
  await assert.rejects(host.queue.dispatchNext(host.session, { ...sink, send: command => {
    assert.equal(command.execution_id, next.execution_id)
    assert.equal(env.sql(db => db.prepare('SELECT phase FROM commands WHERE id = ?').get(command.command_id).phase), 'sending')
    throw new Error('receiver disconnected')
  } }), /receiver disconnected/)
  host.storage.close()
  const restarted = env.open()
  assert.equal(await restarted.queue.dispatchNext(restarted.session, sink), undefined)
  assert.equal(sink.sent.length, 0)
  assert.equal(restarted.task.getTask(restarted.session, { task_id: next.task_id }).execution_state, 'Starting')
})

test('cooldown holds a queued task while another route proceeds; expired and revoked work is rechecked', async t => {
  const env = await fixture(t)
  const host = env.open()
  const cool = await taskInput(host)
  const other = await taskInput(host, cn30)
  const a = await host.task.submitTask(host.session, cool, metadata('cool'))
  env.advance(10)
  const b = await host.task.submitTask(host.session, other, metadata('ready'))
  host.catalog.recordAccessFailure(cn25, { source: 'gateway_http', status: 429, retryAfter: '2', scope: { kind: 'route' } })
  assert.equal((await host.call('tasks.submit', cool, metadata('new-cool'))).error.code, 'MODEL_ACCESS_RESTRICTED')
  let probeCount = 0
  env.useProbe(async () => ++probeCount === 1
    ? { ...catalogReady, gateway: { status: 'unavailable', reason: 'status_unavailable' } } : catalogReady)
  const sink = receiver()
  await host.queue.dispatchNext(host.session, sink)
  assert.deepEqual(sink.sent.map(command => command.execution_id), [b.execution_id])
  const queued = host.task.getTask(host.session, { task_id: a.task_id })
  assert.equal(queued.execution_state, 'Queued')
  assert.equal(queued.queue_wait.reason, 'rate_limited')
  assert.equal(queued.queue_wait.scope, 'route')
  assert.equal(queued.queue_wait.cooldown_until, '2026-12-14T00:00:02.010Z')
  assert.equal((await host.call('tasks.list', { workspace_id: host.workspace })).data.items
    .find(item => item.task_id === a.task_id).queue_wait.cooldown_until, queued.queue_wait.cooldown_until)
  fakeFinish(env.sql, b)
  host.storage.close()
  const restarted = env.open()
  assert.equal(await restarted.queue.dispatchNext(restarted.session, sink), undefined)
  env.advance(2000)
  await restarted.queue.dispatchNext(restarted.session, sink)
  assert.deepEqual(sink.sent.map(command => command.execution_id), [b.execution_id, a.execution_id])
  assert.equal(sink.sent[1].plan.route, cn25)
  fakeFinish(env.sql, a)
  const revoked = await restarted.task.submitTask(restarted.session, other, metadata('revoked'))
  env.sql(db => db.exec('UPDATE platform_state SET security_epoch = security_epoch + 1'))
  const newSession = restarted.authenticate()
  assert.ok(newSession)
  assert.equal(await restarted.queue.dispatchNext(newSession, sink), undefined)
  assert.equal(sink.sent.length, 2)
  const failed = restarted.task.getTask(newSession, { task_id: revoked.task_id })
  assert.equal(failed.execution_state, 'Failed')
  assert.equal(failed.failure_phase, 'preparation')
})
