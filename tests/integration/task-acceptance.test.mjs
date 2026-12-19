import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { createDesktopDispatch } from '../../apps/platform-host/dist/desktop-dispatch.mjs'
import { createInputObjects } from '../../apps/platform-host/src/input-objects.ts'
import {
  acquireSlots, createInputOperations, createLocalIdentity, createPiCatalog, createPlatform, createTaskOperations, createTaskQueue,
  defaultInputRefTtlMs, initializePiPreset, reclaimOrphanedSlots, releaseSlots,
} from '../../packages/platform-core/dist/index.js'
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
    const objects = createInputObjects(join(folder, 'inputs'))
    const inputs = createInputOperations({
      ...deps, objects, hashBytes: bytes => createHash('sha256').update(bytes).digest('hex'),
    })
    const dispatch = createDesktopDispatch({ platform, authorize: identity.authorize, newId: randomUUID, catalog, tasks: task, inputs })
    const generation = randomUUID()
    const call = async (operation, input, attempt, actor = session) => (await dispatch({
      kind: 'desktop.request', version: 1, id: randomUUID(), generation,
      request_id: randomUUID(), operation, input, ...attempt,
    }, actor, generation)).response
    return { storage, session, catalog, task, queue, call, publish, authenticate, inputs, objects,
      workspace: storage.workspaces.findDefault(session.actorId).id }
  }
  function sql(run) {
    const db = new Database(filename)
    db.pragma('foreign_keys = ON')
    try { return run(db) } finally { db.close() }
  }
  const counts = () => sql(db => requestTableNames.map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n))
  return {
    open, sql, counts, lookups: () => lookups, now: () => time, advance: ms => { time += ms },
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
  // Simulate T08 committing terminal evidence and returning the execution's slots.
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

const continueInput = (receipt, message, extra = {}) => ({
  task_id: receipt.task_id, session_id: receipt.session_id, expected_turn_id: receipt.turn_id,
  message, input_refs: [], ...extra,
})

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
  assert.equal(view.agent_id, 'pi')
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
    assert.equal(fixed.policy.profile.execution_timeout_ms, 300_000)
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
  for (const forged of [{ route: cn30 }, { owner_id: 'other' }, { input_refs: ['C:/secret.txt'] }, { goal: '  ' }]) {
    assert.equal((await host.call('tasks.submit', { ...own, ...forged }, metadata('invalid'))).error.code, 'MALFORMED_REQUEST')
  }
  const missingInput = await host.call('tasks.submit', { ...own, input_refs: ['input-missing'] }, metadata('invalid'))
  assert.equal(missingInput.error.code, 'INPUT_REF_UNAVAILABLE')
  assert.deepEqual(missingInput.error.field_errors, [{ field: 'input_refs[0]', code: 'not_found' }])
  for (const id of ['bogus', undefined]) {
    assert.equal((await host.call('tasks.submit', { ...own, model_binding_id: id }, metadata('forged'))).error.code, 'INVALID_MODEL_BINDING')
  }
  assert.equal(env.lookups(), probes)
  assert.deepEqual(env.counts(), [4, 3, 3, 3, 12, 3, 3, 3])
})

test('multi-slot scheduler fills default and custom workspaces, queues overflow and cancels without dispatch', async t => {
  const env = await fixture(t)
  const host = env.open()
  const another = env.open()
  const base = await taskInput(host)
  const a = await host.task.submitTask(host.session, { ...base, goal: 'A' }, metadata('A'))
  env.advance(10)
  const b = await host.task.submitTask(host.session, { ...base, goal: 'B' }, metadata('B'))
  env.advance(10)
  const e = await host.task.submitTask(host.session, { ...base, goal: 'E' }, metadata('E'))
  env.advance(10)
  const workspace = (await host.call('workspaces.create', { name: '另一个执行空间' }, metadata('space'))).data.workspace_id
  const c = await host.task.submitTask(host.session, { ...base, workspace_id: workspace, goal: 'C' }, metadata('C'))
  env.advance(10)
  const d = await host.task.submitTask(host.session, { ...base, workspace_id: workspace, goal: 'D' }, metadata('D'))
  const sink = receiver()
  await Promise.all([host.queue.dispatchNext(host.session, sink), another.queue.dispatchNext(another.session, sink)])
  assert.deepEqual(sink.sent.map(command => command.execution_id).sort(),
    [a, b, c, d].map(receipt => receipt.execution_id).sort())
  assert.equal(new Set(sink.sent.map(command => command.command_id)).size, 4)
  for (const receipt of [a, b, c, d]) {
    assert.equal(host.task.getTask(host.session, { task_id: receipt.task_id }).execution_state, 'Starting')
  }
  assert.equal(host.task.getTask(host.session, { task_id: e.task_id }).execution_state, 'Queued')
  env.sql(db => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM leases WHERE released_at IS NULL').get().n, 4)
    const [left, right] = [host.workspace, workspace].sort()
    assert.deepEqual(db.prepare('SELECT scope_kind, scope_id, slot_no FROM slot_holds WHERE released_at IS NULL ' +
      'ORDER BY scope_kind, scope_id, slot_no').all(), [
      { scope_kind: 'engine', scope_id: 'pi', slot_no: 1 },
      { scope_kind: 'engine', scope_id: 'pi', slot_no: 2 },
      { scope_kind: 'engine', scope_id: 'pi', slot_no: 3 },
      { scope_kind: 'engine', scope_id: 'pi', slot_no: 4 },
      { scope_kind: 'system', scope_id: 'local', slot_no: 1 },
      { scope_kind: 'system', scope_id: 'local', slot_no: 2 },
      { scope_kind: 'system', scope_id: 'local', slot_no: 3 },
      { scope_kind: 'system', scope_id: 'local', slot_no: 4 },
      { scope_kind: 'workspace', scope_id: left, slot_no: 1 },
      { scope_kind: 'workspace', scope_id: left, slot_no: 2 },
      { scope_kind: 'workspace', scope_id: right, slot_no: 1 },
      { scope_kind: 'workspace', scope_id: right, slot_no: 2 },
    ])
  })
  const cancel = { task_id: e.task_id, execution_id: e.execution_id, expected_revision: 1 }
  const stopped = await host.call('tasks.cancel', cancel, metadata('cancel-E'))
  assert.equal(stopped.data.confirmed_stopped, true)
  assert.equal(stopped.data.execution_state, 'Cancelled')
  assert.deepEqual((await host.call('tasks.cancel', cancel, metadata('cancel-E'))).data, stopped.data)
  assert.deepEqual((await host.call('requests.lookup', { operation: 'tasks.cancel', idempotency_key: 'cancel-E' })).data,
    { status: 'found', resource: { operation: 'tasks.cancel', task_id: e.task_id } })
  const f = await host.task.submitTask(host.session, { ...base, goal: 'F' }, metadata('F'))
  await host.queue.dispatchNext(host.session, sink)
  assert.equal(sink.sent.length, 4)
  fakeFinish(env.sql, a)
  await Promise.all([host.queue.dispatchNext(host.session, sink), another.queue.dispatchNext(another.session, sink)])
  assert.equal(sink.sent.length, 5)
  assert.equal(sink.sent.at(-1).execution_id, f.execution_id)
  await host.queue.dispatchNext(host.session, sink)
  assert.equal(sink.sent.length, 5)
  const timeline = env.sql(db => db.prepare(`SELECT sequence, json_extract(payload_json,'$.execution_state') AS state
    FROM events WHERE execution_id = ? ORDER BY sequence`).all(e.execution_id))
  assert.deepEqual(timeline, [{ sequence: 1, state: 'Queued' }, { sequence: 2, state: 'Cancelled' }])
  assert.equal(env.sql(db => db.prepare('SELECT phase FROM commands WHERE execution_id = ?').get(e.execution_id).phase), 'voided')
})

test('engine slots are independent, Unknown and NeedsAttention keep holds, and orphaned holds are reclaimed', async t => {
  const env = await fixture(t)
  const host = env.open()
  const base = await taskInput(host)
  const submitted = []
  for (const goal of ['一', '二', '三']) {
    submitted.push(await host.task.submitTask(host.session, { ...base, goal }, metadata(goal)))
  }
  const [first, second, third] = submitted
  const limits = { system: 10, workspace: 10, engine: 1 }
  const leaseA = host.storage.transaction(tx => acquireSlots(tx, {
    id: 'L-pi-1', executionId: first.execution_id, workerId: 'worker', workspaceId: host.workspace,
    engine: 'pi', now: env.now(), limits,
  }))
  assert.ok(leaseA)
  assert.deepEqual(host.storage.transaction(tx => tx.leases.holds(leaseA.id)).map(hold => [hold.scopeKind, hold.scopeId, hold.slotNo]), [
    ['engine', 'pi', 1], ['system', 'local', 1], ['workspace', host.workspace, 1],
  ])
  const leaseB = host.storage.transaction(tx => acquireSlots(tx, {
    id: 'L-codex-1', executionId: second.execution_id, workerId: 'worker', workspaceId: host.workspace,
    engine: 'codex', now: env.now(), limits,
  }))
  assert.ok(leaseB)
  assert.deepEqual(host.storage.transaction(tx => tx.leases.holds(leaseB.id)).map(hold => [hold.scopeKind, hold.scopeId, hold.slotNo]), [
    ['engine', 'codex', 1], ['system', 'local', 2], ['workspace', host.workspace, 2],
  ])
  assert.equal(host.storage.transaction(tx => acquireSlots(tx, {
    id: 'L-pi-2', executionId: third.execution_id, workerId: 'worker', workspaceId: host.workspace,
    engine: 'pi', now: env.now(), limits,
  })), undefined)
  env.sql(db => db.transaction(() => {
    db.prepare("UPDATE executions SET state = 'Unknown', error_code = 'connection_lost' WHERE id = ?").run(first.execution_id)
    db.prepare("UPDATE executions SET state = 'NeedsAttention' WHERE id = ?").run(second.execution_id)
  })())
  assert.equal(host.storage.transaction(tx => reclaimOrphanedSlots(tx, env.now())), 0)
  assert.equal(host.storage.transaction(tx => tx.leases.live()).length, 2)
  env.sql(db => db.prepare("UPDATE executions SET state = 'Failed', failure_phase = 'execution' WHERE id = ?").run(first.execution_id))
  assert.equal(host.storage.transaction(tx => reclaimOrphanedSlots(tx, env.now())), 1)
  assert.equal(host.storage.transaction(tx => tx.leases.current(first.execution_id)), undefined)
  assert.ok(host.storage.transaction(tx => tx.leases.current(second.execution_id)))
  const leaseC = host.storage.transaction(tx => acquireSlots(tx, {
    id: 'L-pi-3', executionId: third.execution_id, workerId: 'worker', workspaceId: host.workspace,
    engine: 'pi', now: env.now(), limits,
  }))
  assert.ok(leaseC)
  assert.deepEqual(host.storage.transaction(tx => tx.leases.holds(leaseC.id)).map(hold => [hold.scopeKind, hold.scopeId, hold.slotNo]), [
    ['engine', 'pi', 1], ['system', 'local', 1], ['workspace', host.workspace, 1],
  ])
  assert.equal(host.storage.transaction(tx => releaseSlots(tx, second.execution_id, env.now())), true)
  assert.equal(host.storage.transaction(tx => releaseSlots(tx, second.execution_id, env.now())), false)
  assert.equal(host.storage.transaction(tx => tx.leases.live()).length, 1)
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
  assert.equal((await host.call('tasks.cancel', {
    task_id: first.task_id, execution_id: first.execution_id, expected_revision: 1,
  }, metadata('stale'))).error.code, 'REVISION_CONFLICT')
  const detail = host.task.getTask(host.session, { task_id: first.task_id })
  assert.equal(detail.execution_state, 'Preparing')
  assert.equal((await host.call('tasks.cancel', {
    task_id: first.task_id, execution_id: first.execution_id, expected_revision: detail.revision,
  }, metadata('won'))).ok, true)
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

test('continuation appends one turn atomically, replays the original turn and blocks unsettled or stale views', async t => {
  const env = await fixture(t)
  const host = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('submit-1'))).data
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])

  const probes = env.lookups()
  const queued = await host.call('tasks.continue', continueInput(first, '排队中续聊'), metadata('blocked-queued'))
  assert.equal(queued.error.code, 'TURN_NOT_SETTLED')
  assert.equal(env.lookups(), probes)
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])

  fakeFinish(env.sql, first)
  env.advance(10)
  const secondResponse = await host.call('tasks.continue', continueInput(first, '  补充要求  '), metadata('continue-1'))
  assert.equal(secondResponse.ok, true, JSON.stringify(secondResponse.error))
  const second = secondResponse.data
  assert.equal(second.task_id, first.task_id)
  assert.equal(second.session_id, first.session_id)
  assert.notEqual(second.turn_id, first.turn_id)
  assert.equal(second.turn_no, 2)
  assert.notEqual(second.execution_id, first.execution_id)
  assert.equal(second.agent_version_id, first.agent_version_id)
  assert.equal(second.revision, first.revision + 1)
  assert.equal(second.execution_state, 'Queued')
  assert.equal(second.task_result, 'pending')
  assert.equal(second.connection_state, 'not_started')
  assert.deepEqual(second.allowed_actions, ['cancel'])
  assert.deepEqual(second.delivery_items, [{ key: 'result', required: true, status: 'pending' }])
  assert.equal(second.diagnostic_id, first.diagnostic_id)
  assert.equal(second.event_cursor.sequence, 2)
  assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])

  env.sql(db => {
    assert.deepEqual(db.prepare('SELECT turn_no, status FROM turns ORDER BY turn_no').all(), [
      { turn_no: 1, status: 'execution_failed' }, { turn_no: 2, status: 'pending' },
    ])
    assert.deepEqual(db.prepare('SELECT turn_id, role, content, sequence FROM messages ORDER BY sequence').all(), [
      { turn_id: first.turn_id, role: 'user', content: '原始目标', sequence: 1 },
      { turn_id: second.turn_id, role: 'user', content: '补充要求', sequence: 3 },
    ])
    assert.deepEqual(db.prepare('SELECT event_type, turn_id, execution_id, sequence, task_revision FROM events WHERE id = ?')
      .get(second.event_cursor.event_id), {
      event_type: 'task.accepted', turn_id: second.turn_id, execution_id: second.execution_id, sequence: 2, task_revision: 2,
    })
    assert.deepEqual(db.prepare('SELECT kind, phase FROM commands WHERE execution_id = ?').get(second.execution_id),
      { kind: 'start', phase: 'pending' })
    assert.equal(db.prepare('SELECT count(*) AS n FROM turn_inputs').get().n, 0)
    const rows = db.prepare('SELECT kind, schema_version, content_json, digest FROM snapshots WHERE execution_id = ?')
      .all(second.execution_id)
    assert.equal(rows.length, 4)
    for (const row of rows) assert.equal(row.digest, hash(row.content_json))
    const contextRow = rows.find(row => row.kind === 'context')
    assert.equal(contextRow.schema_version, 2)
    const context = JSON.parse(contextRow.content_json)
    assert.equal(context.actor_id, host.session.actorId)
    assert.equal(context.instance_id, host.session.instanceId)
    assert.equal(context.workspace_id, host.workspace)
    assert.equal(context.authorization.basis, 'local_session')
    assert.equal(context.authorization.workspace_id, host.workspace)
    assert.equal(context.authorization.actor_id, host.session.actorId)
    const firstMessage = db.prepare("SELECT id FROM messages WHERE turn_id = ? AND role = 'user'").get(first.turn_id)
    assert.deepEqual(context.history_messages, [{
      message_id: firstMessage.id, turn_id: first.turn_id, role: 'user', sequence: 1,
    }])
    assert.deepEqual(context.input_refs, [])
    assert.deepEqual(context.artifact_refs, [])
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  })

  const view = (await host.call('tasks.get', { task_id: first.task_id })).data
  assert.equal(view.turn_id, second.turn_id)
  assert.equal(view.turn_no, 2)
  assert.equal(view.execution_id, second.execution_id)
  assert.equal(view.revision, second.revision)
  assert.equal(view.task_result, 'pending')
  assert.deepEqual(view.turn_summaries.map(turn => [turn.turn_no, turn.turn_id, turn.execution_id, turn.status]), [
    [1, first.turn_id, first.execution_id, 'execution_failed'],
    [2, second.turn_id, second.execution_id, 'pending'],
  ])
  const listed = (await host.call('tasks.list', { workspace_id: host.workspace })).data.items
    .find(item => item.task_id === first.task_id)
  const recent = (await host.call('tasks.recent', {})).data.items
    .find(item => item.task_id === first.task_id)
  for (const item of [listed, recent]) {
    assert.ok(item)
    assert.equal(item.turn_no, undefined)
    assert.deepEqual(item.turn_summaries.map(turn => [turn.turn_no, turn.turn_id, turn.status]), [
      [1, first.turn_id, 'execution_failed'],
      [2, second.turn_id, 'pending'],
    ])
  }
  const continuationLookup = (key, source = host) => source.call('requests.lookup', {
    operation: 'tasks.continue', idempotency_key: key,
  })
  const foundContinuation = ({ task_id, turn_id, execution_id }) => ({
    status: 'found', resource: { operation: 'tasks.continue', task_id, turn_id, execution_id },
  })
  assert.deepEqual((await continuationLookup('continue-1')).data, foundContinuation(second))

  env.useProbe(async () => { assert.fail('Replays must not probe') })
  const probeCount = env.lookups()
  assert.deepEqual((await host.call('tasks.continue', continueInput(first, '补充要求'), metadata('continue-1'))).data, second)
  assert.equal((await host.call('tasks.continue', continueInput(first, '不同内容'), metadata('continue-1'))).error.code, 'KEY_CONFLICT')
  assert.equal(env.lookups(), probeCount)
  assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])

  assert.equal((await host.call('tasks.continue', {
    ...continueInput(second, '再次续聊'), expected_turn_id: first.turn_id,
  }, metadata('stale'))).error.code, 'REVISION_CONFLICT')
  assert.equal((await host.call('tasks.continue', continueInput(second, '再次续聊'), metadata('unsettled'))).error.code,
    'TURN_NOT_SETTLED')
  assert.equal(env.lookups(), probeCount)
  assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])

  env.useProbe(async () => catalogReady)
  fakeFinish(env.sql, second)
  env.advance(10)
  const third = (await host.call('tasks.continue', continueInput(second, '第三轮'), metadata('continue-2'))).data
  assert.equal(third.turn_no, 3)
  assert.equal(third.revision, 3)
  assert.equal(third.event_cursor.sequence, 3)
  assert.equal(third.task_result, 'pending')
  assert.equal(third.execution_state, 'Queued')
  assert.deepEqual(env.counts(), [3, 1, 1, 3, 12, 3, 3, 3])

  env.useProbe(async () => { assert.fail('Replays must not probe') })
  assert.deepEqual((await host.call('tasks.continue', continueInput(first, '补充要求'), metadata('continue-1'))).data, second)
  assert.deepEqual((await host.call('tasks.get', { task_id: first.task_id })).data.turn_summaries.map(turn => turn.turn_no),
    [1, 2, 3])
  const reopened = env.open()
  assert.deepEqual((await continuationLookup('continue-1', reopened)).data, foundContinuation(second))
  assert.deepEqual((await continuationLookup('continue-2', reopened)).data, foundContinuation(third))
})

test('concurrent different continuations accept only one turn and same-key retries share the original receipt', async t => {
  const env = await fixture(t)
  const host = env.open()
  const secondHost = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('submit'))).data
  fakeFinish(env.sql, first)
  env.advance(10)
  const [a, b] = await Promise.all([
    host.call('tasks.continue', continueInput(first, '并发 A'), metadata('race-a')),
    secondHost.call('tasks.continue', continueInput(first, '并发 B'), metadata('race-b')),
  ])
  const accepted = [a, b].filter(response => response.ok)
  const rejected = [a, b].filter(response => !response.ok)
  assert.equal(accepted.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].error.code, 'REVISION_CONFLICT')
  assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])
  const winner = accepted[0].data
  assert.equal(winner.turn_no, 2)
  const turns = env.sql(db => db.prepare('SELECT turn_no, request_id FROM turns ORDER BY turn_no').all())
  assert.equal(turns.length, 2)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM executions').get().n), 2)
  const content = env.sql(db => db.prepare('SELECT content FROM messages WHERE turn_id = ?').get(winner.turn_id).content)
  assert.ok(['并发 A', '并发 B'].includes(content))

  fakeFinish(env.sql, winner)
  env.advance(10)
  const thirdInput = continueInput(winner, '同键第三轮')
  const [c, d] = await Promise.all([
    host.call('tasks.continue', thirdInput, metadata('shared-turn-3')),
    secondHost.call('tasks.continue', thirdInput, metadata('shared-turn-3')),
  ])
  assert.equal(c.ok, true, JSON.stringify(c.error))
  assert.equal(d.ok, true, JSON.stringify(d.error))
  assert.deepEqual(c.data, d.data)
  assert.notEqual(c.request_id, d.request_id)
  assert.equal(c.data.turn_no, 3)
  assert.deepEqual(env.counts(), [3, 1, 1, 3, 12, 3, 3, 3])
})

test('pending-confirmation and unsettled turns reject new turns without executions or start commands', async t => {
  const env = await fixture(t)
  const host = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('submit'))).data
  const setState = state => env.sql(db => db.transaction(() => {
    db.prepare('UPDATE executions SET state = ?, failure_phase = NULL WHERE id = ?').run(state, first.execution_id)
    db.prepare("UPDATE tasks SET result = 'pending' WHERE id = ?").run(first.task_id)
    db.prepare('UPDATE commands SET phase = ? WHERE execution_id = ?')
      .run(state === 'Queued' ? 'pending' : 'settled', first.execution_id)
  })())
  for (const state of ['Unknown', 'NeedsAttention']) {
    setState(state)
    const probes = env.lookups()
    const response = await host.call('tasks.continue', continueInput(first, '待确认续聊 ' + state), metadata('pending-' + state))
    assert.equal(response.ok, false)
    assert.equal(response.error.code, 'TURN_AWAITING_CONFIRMATION')
    assert.equal(env.lookups(), probes)
    assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])
  }
  for (const state of ['Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Finalizing']) {
    setState(state)
    const probes = env.lookups()
    const response = await host.call('tasks.continue', continueInput(first, '未结案 ' + state), metadata('unsettled-' + state))
    assert.equal(response.error.code, 'TURN_NOT_SETTLED', state)
    assert.equal(env.lookups(), probes)
    assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])
  }
})

test('agent version change rejects a new continuation with VERSION_CHANGED while old replays stay stable', async t => {
  const env = await fixture(t)
  const host = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('submit'))).data
  fakeFinish(env.sql, first)
  env.advance(10)
  const second = (await host.call('tasks.continue', continueInput(first, '第二轮'), metadata('turn-2'))).data
  fakeFinish(env.sql, second)
  env.advance(10)
  const changed = host.publish(only30)
  assert.notEqual(changed, first.agent_version_id)
  env.useProbe(async () => { assert.fail('Replays must not probe') })
  const probes = env.lookups()
  assert.deepEqual((await host.call('tasks.continue', continueInput(first, '第二轮'), metadata('turn-2'))).data, second)
  assert.equal((await host.call('tasks.continue', continueInput(second, '版本变化后'), metadata('turn-3'))).error.code,
    'VERSION_CHANGED')
  assert.equal(env.lookups(), probes)
  assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])
})

test('same-turn retry keeps the fixed binding after the active agent version changes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('submit'))).data
  fakeTerminal(env.sql, first, 'Failed')
  env.advance(10)
  const changed = host.publish(only30)
  assert.notEqual(changed, first.agent_version_id)
  const before = (await host.call('tasks.get', { task_id: first.task_id })).data
  assert.equal(before.execution_state, 'Failed')
  assert.deepEqual(before.allowed_actions, ['retry'])
  const probes = env.lookups()

  const response = await host.call('tasks.retry', retryInput(before), metadata('retry-version'))
  assert.equal(response.ok, true, JSON.stringify(response.error))
  assert.equal(response.data.agent_version_id, first.agent_version_id)
  assert.equal(response.data.attempt_no, 2)
  assert.notEqual(response.data.execution_id, first.execution_id)
  assert.equal(response.data.turn_id, first.turn_id)
  assert.equal(env.lookups(), probes + 1)

  // The scheduler dispatches the retried attempt through the pinned old release, not the new active route.
  const sink = receiver()
  await host.queue.dispatchNext(host.session, sink)
  assert.equal(sink.sent.length, 1)
  assert.equal(sink.sent[0].execution_id, response.data.execution_id)
  assert.equal(sink.sent[0].plan.context?.schema_version, 2)
  // The old release pinned cn25; the new active release only exposes cn30.
  assert.equal(sink.sent[0].plan.route, cn25)
  assert.equal(sink.sent[0].plan.runtime, 'pi')
})

test('continuation rejects forged scope, wrong session, cross-principal access and expired sessions without writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('submit'))).data
  fakeFinish(env.sql, first)
  env.advance(10)
  const base = continueInput(first, '续聊')
  const probes = env.lookups()
  for (const forged of [
    { ...base, workspace_id: host.workspace }, { ...base, actor_id: host.session.actorId },
    { ...base, owner_id: host.session.actorId }, { ...base, input_refs: ['../secret'] },
    { ...base, artifact_refs: ['artifact-1'] }, { ...base, message: '   ' },
    { ...base, message: 'x'.repeat(8001) },
  ]) {
    assert.equal((await host.call('tasks.continue', forged, metadata('forged'))).error.code, 'MALFORMED_REQUEST')
  }
  const missingInput = await host.call('tasks.continue', { ...base, input_refs: ['input-missing'] }, metadata('missing-input'))
  assert.equal(missingInput.error.code, 'INPUT_REF_UNAVAILABLE')
  assert.deepEqual(missingInput.error.field_errors, [{ field: 'input_refs[0]', code: 'not_found' }])
  assert.equal((await host.call('tasks.continue', { ...base, session_id: randomUUID() }, metadata('wrong-session'))).error.code,
    'RESOURCE_NOT_FOUND')
  assert.equal((await host.call('tasks.continue', { ...base, task_id: randomUUID() }, metadata('wrong-task'))).error.code,
    'RESOURCE_NOT_FOUND')
  assert.equal((await host.call('tasks.continue', { ...base, expected_turn_id: randomUUID() }, metadata('wrong-turn'))).error.code,
    'REVISION_CONFLICT')
  assert.equal(env.lookups(), probes)
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])

  env.sql(db => db.exec('UPDATE platform_state SET security_epoch = security_epoch + 1'))
  assert.equal((await host.call('tasks.continue', base, metadata('expired'))).error.code, 'SESSION_EXPIRED')
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])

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
  const cross = await host.call('tasks.continue', base, metadata('cross-principal'), secondSession)
  assert.equal(cross.ok, false)
  assert.equal(cross.error.code, 'RESOURCE_NOT_FOUND')
  assert.equal((await host.call('tasks.timeline', { task_id: first.task_id }, {}, secondSession)).error.code, 'RESOURCE_NOT_FOUND')
  assert.equal((await host.call('sessions.messages', { session_id: first.session_id }, {}, secondSession)).error.code,
    'RESOURCE_NOT_FOUND')
  assert.equal((await host.call('tasks.continue', base, metadata('old-session'))).error.code, 'SESSION_EXPIRED')
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])
})

test('a continuation storage failure rolls back the entire turn graph and the original intent can be retried', async t => {
  const env = await fixture(t)
  const host = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('submit'))).data
  fakeFinish(env.sql, first)
  env.advance(10)
  env.sql(db => db.exec("CREATE TRIGGER reject_continue_command BEFORE INSERT ON commands BEGIN SELECT RAISE(ABORT, 'private data'); END"))
  const failed = await host.call('tasks.continue', continueInput(first, '失败重试'), metadata('continue-rollback'))
  assert.equal(failed.error.code, 'INTERNAL_ERROR')
  assert.equal(failed.error.next_action, 'lookup_request')
  assert.doesNotMatch(JSON.stringify(failed), /private data/)
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])
  assert.deepEqual((await host.call('requests.lookup', { operation: 'tasks.continue', idempotency_key: 'continue-rollback' })).data,
    { status: 'not_found' })
  env.sql(db => db.exec('DROP TRIGGER reject_continue_command'))
  const retried = await host.call('tasks.continue', continueInput(first, '失败重试'), metadata('continue-rollback'))
  assert.equal(retried.ok, true, JSON.stringify(retried.error))
  assert.equal(retried.data.turn_no, 2)
  assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])
})

test('uploaded attachments enter accepted snapshots, reject duplicate or unavailable references, and are kept while referenced', async t => {
  const env = await fixture(t)
  const host = env.open()
  const b64 = value => Buffer.from(value).toString('base64')
  const secretMarker = 'ATTACHMENT-SECRET-42'
  const upload = (files, key) => host.call('inputs.upload', { workspace_id: host.workspace, files }, metadata(key))
  const firstUpload = await upload([
    { name: 'data.csv', content_base64: b64(`name,value\n${secretMarker},1\n`) },
    { name: 'notes.md', content_base64: b64('# meeting notes\n') },
  ], 'attach-1')
  assert.equal(firstUpload.ok, true, JSON.stringify(firstUpload.error))
  const [dataRef, notesRef] = firstUpload.data.input_refs
  const input = await taskInput(host, cn25, '分析附件')
  const requestInput = { ...input, input_refs: [notesRef.input_id, dataRef.input_id] }
  const submit = await host.call('tasks.submit', requestInput, metadata('submit-inputs'))
  assert.equal(submit.ok, true, JSON.stringify(submit.error))
  const receipt = submit.data
  const context = env.sql(db => JSON.parse(db.prepare(
    "SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'context'").get(receipt.execution_id).content_json))
  assert.deepEqual(context.input_refs, [notesRef, dataRef].map(ref => ({
    input_id: ref.input_id, version: 1, name: ref.name, media_type: ref.media_type,
    size_bytes: ref.size_bytes, sha256: ref.sha256, expires_at: ref.expires_at,
  })))
  assert.deepEqual(env.sql(db => db.prepare('SELECT input_id, position, name_key, sha256 FROM turn_inputs WHERE turn_id = ? ORDER BY position').all(receipt.turn_id)), [
    { input_id: notesRef.input_id, position: 0, name_key: 'notes.md', sha256: notesRef.sha256 },
    { input_id: dataRef.input_id, position: 1, name_key: 'data.csv', sha256: dataRef.sha256 },
  ])
  // Attachment bytes and contents never enter snapshots, task views or receipts.
  const snapshotText = env.sql(db => JSON.stringify(db.prepare('SELECT content_json FROM snapshots').all()))
  assert.equal(snapshotText.includes(secretMarker), false)
  assert.equal(JSON.stringify(submit).includes(secretMarker), false)
  assert.equal(JSON.stringify(await host.call('tasks.get', { task_id: receipt.task_id })).includes(secretMarker), false)

  // Unavailable and forged references fail with locatable errors and leave no draft or request behind.
  const before = env.counts()
  const missing = await host.call('tasks.submit', { ...input, goal: '缺失附件', input_refs: [randomUUID()] }, metadata('submit-missing'))
  assert.equal(missing.error.code, 'INPUT_REF_UNAVAILABLE')
  assert.deepEqual(missing.error.field_errors, [{ field: 'input_refs[0]', code: 'not_found' }])
  const pathRef = await host.call('tasks.submit', { ...input, goal: '伪造路径', input_refs: ['C:/secret.txt'] }, metadata('submit-path'))
  assert.equal(pathRef.error.code, 'MALFORMED_REQUEST')
  assert.doesNotMatch(JSON.stringify(pathRef), /secret\.txt/)
  env.sql(db => db.prepare(`INSERT INTO input_refs
    (id, workspace_id, owner_id, version, name, object_ref, media_type, size_bytes, sha256, created_at, expires_at)
    VALUES ('dup-note', ?, ?, 1, 'NOTES.MD', 'object-dup-note', 'text/markdown', 1, ?, ?, ?)`)
    .run(host.workspace, host.session.actorId, hash('d'), env.now(), env.now() + 60_000))
  const duplicate = await host.call('tasks.submit', {
    ...input, goal: '重名附件', input_refs: [notesRef.input_id, 'dup-note'],
  }, metadata('submit-duplicate'))
  assert.equal(duplicate.error.code, 'INPUT_NAME_CONFLICT')
  assert.deepEqual(duplicate.error.field_errors, [{ field: 'input_refs[1]', code: 'duplicate_name' }])
  assert.deepEqual(env.counts(), before)
  env.sql(db => db.prepare("DELETE FROM input_refs WHERE id = 'dup-note'").run())

  fakeFinish(env.sql, receipt)
  env.advance(10)
  const secondUpload = await upload([{ name: 'followup.txt', content_base64: b64('follow up') }], 'attach-2')
  assert.equal(secondUpload.ok, true, JSON.stringify(secondUpload.error))
  const followRef = secondUpload.data.input_refs[0]
  const continuation = await host.call('tasks.continue', {
    task_id: receipt.task_id, session_id: receipt.session_id, expected_turn_id: receipt.turn_id,
    message: '继续分析', input_refs: [followRef.input_id],
  }, metadata('continue-inputs'))
  assert.equal(continuation.ok, true, JSON.stringify(continuation.error))
  const secondReceipt = continuation.data
  const secondContext = env.sql(db => JSON.parse(db.prepare(
    "SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'context'").get(secondReceipt.execution_id).content_json))
  assert.deepEqual(secondContext.input_refs, [{
    input_id: followRef.input_id, version: 1, name: followRef.name, media_type: followRef.media_type,
    size_bytes: followRef.size_bytes, sha256: followRef.sha256, expires_at: followRef.expires_at,
  }])
  assert.equal(JSON.stringify(secondContext).includes(secretMarker), false)

  const tempUpload = await upload([{ name: 'temp.txt', content_base64: b64('temporary draft') }], 'attach-temp')
  assert.equal(tempUpload.ok, true)
  const tempRef = tempUpload.data.input_refs[0]
  assert.deepEqual(host.inputs.cleanupInputs(), { purged: [] })
  env.advance(defaultInputRefTtlMs + 1000)
  assert.deepEqual(host.inputs.cleanupInputs(), { purged: [tempRef.input_id] })
  const refRows = env.sql(db => Object.fromEntries(db.prepare('SELECT id, purged_at, object_ref FROM input_refs').all()
    .map(row => [row.id, row])))
  assert.equal(refRows[tempRef.input_id].purged_at, env.now())
  for (const ref of [dataRef, notesRef, followRef]) {
    assert.equal(refRows[ref.input_id].purged_at, null)
    assert.deepEqual(Buffer.from(host.objects.read(refRows[ref.input_id].object_ref, ref.sha256, ref.size_bytes)).length, ref.size_bytes)
  }
  assert.throws(() => host.objects.read(refRows[tempRef.input_id].object_ref, tempRef.sha256, tempRef.size_bytes))
  assert.deepEqual(host.inputs.cleanupInputs(), { purged: [] })

  // A retried original submit replays its task even after the attachment expired.
  const replayed = await host.call('tasks.submit', requestInput, metadata('submit-inputs'))
  assert.equal(replayed.ok, true, JSON.stringify(replayed.error))
  assert.equal(replayed.data.task_id, receipt.task_id)
  assert.equal(replayed.data.session_id, receipt.session_id)
  const expired = env.counts()
  const expiredSubmit = await host.call('tasks.submit', { ...input, goal: '过期附件', input_refs: [dataRef.input_id] }, metadata('submit-expired'))
  assert.equal(expiredSubmit.error.code, 'INPUT_REF_UNAVAILABLE')
  assert.deepEqual(expiredSubmit.error.field_errors, [{ field: 'input_refs[0]', code: 'expired' }])
  assert.deepEqual(env.counts(), expired)
})

test('authorization revoked before dispatch blocks a queued continuation with attachments and emits no start command', async t => {
  const env = await fixture(t)
  const host = env.open()
  const b64 = value => Buffer.from(value).toString('base64')
  const upload = (files, key) => host.call('inputs.upload', { workspace_id: host.workspace, files }, metadata(key))
  const firstUpload = await upload([
    { name: 'history.csv', content_base64: b64('name,value\nHISTORY-SECRET-1,1\n') },
  ], 'revoke-history')
  assert.equal(firstUpload.ok, true, JSON.stringify(firstUpload.error))
  const historyRef = firstUpload.data.input_refs[0]
  const initial = await taskInput(host, cn25, '首轮分析历史资料')
  const accepted = await host.call('tasks.submit', { ...initial, input_refs: [historyRef.input_id] }, metadata('revoke-submit'))
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  const first = accepted.data
  fakeFinish(env.sql, first)
  env.advance(10)

  const secondUpload = await upload([
    { name: 'followup.txt', content_base64: b64('REVOKE-SECRET-2') },
  ], 'revoke-followup')
  assert.equal(secondUpload.ok, true, JSON.stringify(secondUpload.error))
  const followRef = secondUpload.data.input_refs[0]
  const continued = await host.call('tasks.continue', {
    ...continueInput(first, '基于历史资料继续'), input_refs: [followRef.input_id],
  }, metadata('revoke-continue'))
  assert.equal(continued.ok, true, JSON.stringify(continued.error))
  const second = continued.data
  assert.equal(second.execution_state, 'Queued')

  const snapshotText = env.sql(db => db.prepare("SELECT content_json FROM snapshots WHERE execution_id = ? AND kind = 'context'")
    .get(second.execution_id).content_json)
  assert.equal(snapshotText.includes('REVOKE-SECRET-2'), false)
  assert.equal(JSON.parse(snapshotText).input_refs.some(ref => ref.input_id === followRef.input_id), true)

  // Revoke the account authorization after acceptance but before dispatch; persisted context must be rechecked.
  env.sql(db => db.prepare('UPDATE users SET auth_version = auth_version + 1 WHERE id = ?').run(host.session.actorId))
  const newSession = host.authenticate()
  assert.ok(newSession)
  const sink = receiver()
  assert.equal(await host.queue.dispatchNext(host.session, sink), undefined, 'stale session must not claim work')
  assert.equal(await host.queue.dispatchNext(newSession, sink), undefined)
  assert.equal(sink.sent.length, 0)
  assert.deepEqual(env.sql(db => db.prepare('SELECT state, failure_phase, error_code FROM executions WHERE id = ?')
    .get(second.execution_id)), { state: 'Failed', failure_phase: 'preparation', error_code: 'ACCESS_DENIED' })
  assert.equal(env.sql(db => db.prepare('SELECT phase FROM commands WHERE execution_id = ?').get(second.execution_id)).phase, 'voided')
  assert.equal(env.sql(db => db.prepare("SELECT count(*) AS n FROM commands WHERE execution_id = ? AND kind = 'start' AND phase != 'voided'")
    .get(second.execution_id).n), 0)
  const view = host.task.getTask(newSession, { task_id: first.task_id })
  assert.equal(view.turn_no, 2)
  assert.equal(view.execution_state, 'Failed')
  assert.equal(view.turn_summaries[1].status, 'execution_failed')
})

test('reviews.create is wired through desktop dispatch and applies evidence-backed transitions', async t => {
  const env = await fixture(t)
  const host = env.open()
  const base = await taskInput(host)
  const task = await host.task.submitTask(host.session, base, metadata('review-submit'))
  env.sql(db => db.prepare(`UPDATE executions SET state = 'Unknown', error_code = 'connection_lost'
    WHERE id = ?`).run(task.execution_id))
  const eventId = env.sql(db => db.prepare(
    'SELECT id FROM events WHERE execution_id = ? ORDER BY sequence LIMIT 1').get(task.execution_id).id)
  const input = {
    execution_id: task.execution_id, expected_revision: task.revision, conclusion: 'failed',
    reason: '确认执行未完成。', evidence_refs: [eventId],
  }
  const malformed = await host.call('reviews.create', { ...input, evidence_refs: [] }, metadata('review-bad'))
  assert.equal(malformed.error.code, 'MALFORMED_REQUEST')
  assert.ok(malformed.error.field_errors.some(entry => entry.field === 'evidence_refs'))
  const forged = await host.call('reviews.create', { ...input, owner_id: 'other' }, metadata('review-forged'))
  assert.equal(forged.error.code, 'MALFORMED_REQUEST')
  const missing = await host.call('reviews.create', { ...input, evidence_refs: ['missing-event'] }, metadata('review-missing'))
  assert.equal(missing.error.code, 'REVIEW_EVIDENCE_INVALID')
  assert.deepEqual(missing.error.field_errors, [{ field: 'evidence_refs[0]', code: 'not_found' }])
  assert.equal(host.task.getTask(host.session, { task_id: task.task_id }).execution_state, 'Unknown')
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM reviews').get().n), 0)

  const reviewed = await host.call('reviews.create', input, metadata('review-ok'))
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed.error))
  assert.equal(reviewed.data.execution_id, task.execution_id)
  assert.equal(reviewed.data.task_id, task.task_id)
  assert.equal(reviewed.data.reviewer_id, host.session.actorId)
  assert.equal(reviewed.data.conclusion, 'failed')
  assert.equal(reviewed.data.reason, input.reason)
  assert.deepEqual(reviewed.data.evidence_refs, [eventId])
  assert.equal(reviewed.data.execution_state, 'Failed')
  assert.equal(reviewed.data.task_result, 'execution_failed')
  const row = env.sql(db => db.prepare('SELECT * FROM reviews WHERE id = ?').get(reviewed.data.review_id))
  assert.equal(row.reviewer_id, host.session.actorId)
  assert.equal(row.execution_id, task.execution_id)
  assert.equal(row.conclusion, 'failed')
  assert.equal(row.reason, input.reason)
  assert.equal(row.expected_revision, task.revision)
  assert.equal(row.created_at, env.now())
  assert.equal(JSON.parse(row.evidence_json).refs[0].id, eventId)
})

const terminalTaskResult = {
  Failed: 'execution_failed', TimedOut: 'timed_out', Interrupted: 'interrupted',
  Cancelled: 'cancelled', Succeeded: 'delivered',
}

// Simulate a settled attempt transition with its slot release and task revision bump.
function fakeTerminal(sql, receipt, state = 'Failed', phase = 'execution') {
  sql(db => db.transaction(() => {
    const lease = db.prepare('SELECT id, claimed_at FROM leases WHERE execution_id = ? AND released_at IS NULL').get(receipt.execution_id)
    if (lease) {
      db.prepare('UPDATE leases SET released_at = claimed_at WHERE id = ?').run(lease.id)
      db.prepare('UPDATE slot_holds SET released_at = ? WHERE lease_id = ?').run(lease.claimed_at, lease.id)
    }
    db.prepare('UPDATE executions SET state = ?, failure_phase = ?, finished_at = ?, revision = revision + 1 WHERE id = ?')
      .run(state, state === 'Failed' ? phase : null, 1, receipt.execution_id)
    db.prepare('UPDATE tasks SET result = ?, revision = revision + 1 WHERE id = ?')
      .run(terminalTaskResult[state], receipt.task_id)
    db.prepare('UPDATE turns SET status = ? WHERE id = ?').run(terminalTaskResult[state], receipt.turn_id)
    db.prepare("UPDATE commands SET phase = 'settled' WHERE execution_id = ?").run(receipt.execution_id)
  })())
}

function attemptRecords(sql, executionId) {
  return sql(db => ({
    execution: db.prepare('SELECT * FROM executions WHERE id = ?').get(executionId),
    snapshots: db.prepare('SELECT * FROM snapshots WHERE execution_id = ? ORDER BY kind, sequence').all(executionId),
    deliveries: db.prepare('SELECT * FROM delivery_items WHERE execution_id = ? ORDER BY item_key').all(executionId),
    events: db.prepare('SELECT * FROM events WHERE execution_id = ? ORDER BY sequence').all(executionId),
  }))
}

const retryInput = (view, extra = {}) => ({
  task_id: view.task_id, turn_id: view.turn_id, execution_id: view.execution_id,
  expected_revision: view.revision, ...extra,
})

test('same-turn retry queues a new attempt for each retryable terminal state and keeps the turn fixed', async t => {
  for (const state of ['Failed', 'TimedOut', 'Interrupted', 'Cancelled']) {
    await t.test(state, async t => {
      const env = await fixture(t)
      const host = env.open()
      const input = await taskInput(host)
      const first = (await host.call('tasks.submit', input, metadata('submit'))).data
      fakeTerminal(env.sql, first, state)
      env.advance(10)
      const before = (await host.call('tasks.get', { task_id: first.task_id })).data
      assert.equal(before.execution_state, state)
      assert.deepEqual(before.allowed_actions, ['retry'])
      const old = attemptRecords(env.sql, first.execution_id)
      const messagesBefore = env.sql(db => db.prepare('SELECT * FROM messages ORDER BY sequence').all())

      const probes = env.lookups()
      const response = await host.call('tasks.retry', retryInput(before, { reason: '  失败后重跑  ' }), metadata('retry-' + state))
      assert.equal(response.ok, true, JSON.stringify(response.error))
      const receipt = response.data
      assert.equal(receipt.task_id, first.task_id)
      assert.equal(receipt.session_id, first.session_id)
      assert.equal(receipt.turn_id, first.turn_id)
      assert.equal(receipt.turn_no, 1)
      assert.notEqual(receipt.execution_id, first.execution_id)
      assert.equal(receipt.attempt_no, 2)
      assert.equal(receipt.agent_version_id, first.agent_version_id)
      assert.equal(receipt.revision, before.revision + 1)
      assert.equal(receipt.execution_state, 'Queued')
      assert.equal(receipt.task_result, 'pending')
      assert.equal(receipt.connection_state, 'not_started')
      assert.deepEqual(receipt.allowed_actions, ['cancel'])
      assert.deepEqual(receipt.delivery_items, [{ key: 'result', required: true, status: 'pending' }])
      assert.equal(receipt.diagnostic_id, first.diagnostic_id)
      assert.equal(receipt.event_cursor.sequence, before.event_cursor.sequence + 1)
      assert.equal(env.lookups(), probes + 1)
      assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])

      // The failed attempt's rows, events and manifest are byte-for-byte unchanged.
      const after = attemptRecords(env.sql, first.execution_id)
      assert.deepEqual(after, old)
      const fresh = attemptRecords(env.sql, receipt.execution_id)
      assert.equal(fresh.execution.turn_id, first.turn_id)
      assert.equal(fresh.execution.task_id, first.task_id)
      assert.equal(fresh.execution.session_id, first.session_id)
      assert.equal(fresh.execution.attempt_no, 2)
      assert.equal(fresh.execution.state, 'Queued')
      assert.equal(fresh.snapshots.length, 4)
      for (const snapshot of fresh.snapshots) {
        const original = old.snapshots.find(row => row.kind === snapshot.kind)
        assert.equal(snapshot.content_json, original.content_json)
        assert.equal(snapshot.digest, original.digest)
        assert.equal(snapshot.schema_version, original.schema_version)
        assert.equal(snapshot.sequence, original.sequence)
        assert.notEqual(snapshot.id, original.id)
      }
      assert.deepEqual(fresh.deliveries.map(row => ({
        item_key: row.item_key, required: row.required, status: row.status, rule_json: row.rule_json,
      })), old.deliveries.map(row => ({
        item_key: row.item_key, required: row.required, status: row.status, rule_json: row.rule_json,
      })))
      assert.equal(fresh.events.length, 1)
      assert.equal(fresh.events[0].event_type, 'task.retried')
      assert.equal(fresh.events[0].attempt_no, 2)
      assert.equal(fresh.events[0].turn_id, first.turn_id)
      assert.equal(fresh.events[0].sequence, receipt.event_cursor.sequence)
      assert.deepEqual(JSON.parse(fresh.events[0].payload_json), {
        attempt_no: 2, previous_execution_id: first.execution_id, execution_state: 'Queued',
      })
      assert.deepEqual(env.sql(db => db.prepare('SELECT kind, phase FROM commands WHERE execution_id = ?').get(receipt.execution_id)),
        { kind: 'start', phase: 'pending' })
      assert.deepEqual(env.sql(db => db.prepare('SELECT * FROM messages ORDER BY sequence').all()), messagesBefore)
      assert.deepEqual(env.sql(db => db.prepare('SELECT status FROM turns WHERE id = ?').get(first.turn_id)), { status: 'pending' })
      assert.deepEqual(env.sql(db => db.prepare('SELECT * FROM requests WHERE operation = ?').get('tasks.retry')).request_hash,
        hash(JSON.stringify([receipt.task_id, receipt.turn_id, first.execution_id, before.revision, '失败后重跑'])))

      const view = (await host.call('tasks.get', { task_id: first.task_id })).data
      assert.equal(view.execution_id, receipt.execution_id)
      assert.equal(view.attempt_no, 2)
      assert.equal(view.execution_state, 'Queued')
      assert.equal(view.revision, receipt.revision)
      assert.deepEqual(view.turn_summaries, [{
        turn_id: first.turn_id, turn_no: 1, status: 'pending', execution_id: receipt.execution_id,
        attempt_no: 2, created_at: view.turn_summaries[0].created_at,
      }])
      assert.deepEqual((await host.call('requests.lookup', { operation: 'tasks.retry', idempotency_key: 'retry-' + state })).data,
        { status: 'found', resource: {
          operation: 'tasks.retry', task_id: first.task_id, turn_id: first.turn_id, execution_id: receipt.execution_id,
        } })

      // The copied context snapshot lets the existing scheduler dispatch the new attempt without reassembly.
      const sink = receiver()
      await host.queue.dispatchNext(host.session, sink)
      assert.equal(sink.sent.length, 1)
      assert.equal(sink.sent[0].execution_id, receipt.execution_id)
      assert.equal(sink.sent[0].plan.goal, input.goal)
      assert.equal(sink.sent[0].plan.context?.schema_version, 2)
    })
  }
})

test('retry rejects unsettled, pending-confirmation, delivered and stale targets without writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('submit'))).data
  const setState = state => env.sql(db => db.transaction(() => {
    db.prepare('UPDATE executions SET state = ?, failure_phase = NULL WHERE id = ?').run(state, first.execution_id)
    db.prepare("UPDATE tasks SET result = 'pending', revision = revision + 1 WHERE id = ?").run(first.task_id)
  })())
  const view = async () => (await host.call('tasks.get', { task_id: first.task_id })).data
  const assertZeroWrites = () => assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])

  for (const state of ['Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Finalizing']) {
    setState(state)
    const current = await view()
    const probes = env.lookups()
    const response = await host.call('tasks.retry', retryInput(current), metadata('unsettled-' + state))
    assert.equal(response.error.code, 'TURN_NOT_SETTLED', state)
    assert.equal(env.lookups(), probes)
    assertZeroWrites()
  }
  for (const state of ['Unknown', 'NeedsAttention']) {
    setState(state)
    const current = await view()
    const probes = env.lookups()
    const response = await host.call('tasks.retry', retryInput(current), metadata('pending-' + state))
    assert.equal(response.error.code, 'TURN_AWAITING_CONFIRMATION', state)
    assert.equal(env.lookups(), probes)
    assertZeroWrites()
  }
  setState('Succeeded')
  const delivered = await view()
  const probes = env.lookups()
  assert.equal((await host.call('tasks.retry', retryInput(delivered), metadata('delivered'))).error.code, 'EXECUTION_NOT_RETRYABLE')
  assert.equal(env.lookups(), probes)
  assertZeroWrites()

  fakeTerminal(env.sql, first, 'Failed')
  const failed = await view()
  assert.deepEqual(failed.allowed_actions, ['retry'])
  for (const [forged, code] of [
    [{ ...retryInput(failed), owner_id: host.session.actorId }, 'MALFORMED_REQUEST'],
    [{ ...retryInput(failed), session_id: first.session_id }, 'MALFORMED_REQUEST'],
    [{ ...retryInput(failed), expected_revision: 0 }, 'MALFORMED_REQUEST'],
    [{ ...retryInput(failed), reason: '   ' }, 'MALFORMED_REQUEST'],
    [{ ...retryInput(failed), expected_revision: failed.revision - 1 }, 'REVISION_CONFLICT'],
    [{ ...retryInput(failed), turn_id: randomUUID() }, 'REVISION_CONFLICT'],
    [{ ...retryInput(failed), execution_id: randomUUID() }, 'RESOURCE_NOT_FOUND'],
    [{ ...retryInput(failed), task_id: randomUUID() }, 'RESOURCE_NOT_FOUND'],
  ]) {
    const response = await host.call('tasks.retry', forged, metadata('rejected-' + code + '-' + Math.random()))
    assert.equal(response.error.code, code, JSON.stringify(forged))
  }
  assert.equal(env.lookups(), probes)
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])

  // A failed probe never writes an accepted retry; the same key can succeed once access recovers.
  env.useProbe(async () => ({ runtime: { status: 'ready', version: '1.10.0' }, gateway: { status: 'unavailable', routes: [] } }))
  const unavailable = await host.call('tasks.retry', retryInput(failed), metadata('probe-down'))
  assert.equal(unavailable.error.code, 'MODEL_ACCESS_RESTRICTED')
  assert.deepEqual(env.counts(), [1, 1, 1, 1, 4, 1, 1, 1])
  env.useProbe(async () => catalogReady)
  const accepted = await host.call('tasks.retry', retryInput(failed), metadata('probe-down'))
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  assert.equal(accepted.data.attempt_no, 2)
  assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])

  // Once a new attempt is current, the old execution id and revision are stale for retries and stops.
  const next = (await host.call('tasks.get', { task_id: first.task_id })).data
  assert.equal((await host.call('tasks.retry', retryInput(failed), metadata('old-exec'))).error.code, 'REVISION_CONFLICT')
  assert.equal((await host.call('tasks.retry', { ...retryInput(next), execution_id: first.execution_id }, metadata('stale-exec'))).error.code,
    'EXECUTION_MISMATCH')
  assert.equal((await host.call('tasks.retry', { ...retryInput(next), expected_revision: failed.revision }, metadata('old-rev'))).error.code,
    'REVISION_CONFLICT')
  const stopped = await host.call('tasks.cancel', {
    task_id: first.task_id, execution_id: first.execution_id, expected_revision: next.revision,
  }, metadata('old-stop'))
  assert.equal(stopped.error.code, 'EXECUTION_MISMATCH')
  assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])

  // Cross-principal retries cannot see or rerun the task.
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
  const cross = await host.call('tasks.retry', retryInput(next), metadata('cross-principal'), secondSession)
  assert.equal(cross.error.code, 'RESOURCE_NOT_FOUND')
})

test('concurrent retries accept one attempt, share same-key receipts and reconcile lost receipts', async t => {
  const env = await fixture(t)
  const host = env.open()
  const secondHost = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('submit'))).data
  fakeTerminal(env.sql, first, 'TimedOut')
  env.advance(10)
  const view = (await host.call('tasks.get', { task_id: first.task_id })).data

  // Different keys racing on one revision: one attempt wins, the other sees a stale revision.
  const [left, right] = await Promise.all([
    host.call('tasks.retry', retryInput(view), metadata('race-a')),
    secondHost.call('tasks.retry', retryInput(view), metadata('race-b')),
  ])
  const outcomes = [left, right]
  assert.equal(outcomes.filter(outcome => outcome.ok).length, 1)
  const winner = outcomes.find(outcome => outcome.ok).data
  const loser = outcomes.find(outcome => !outcome.ok)
  assert.equal(loser.error.code, 'REVISION_CONFLICT')
  assert.equal(winner.attempt_no, 2)
  assert.deepEqual(env.counts(), [2, 1, 1, 2, 8, 2, 2, 2])
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM executions WHERE turn_id = ?').get(first.turn_id)).n, 2)

  // Same key racing: both callers share the single queued attempt.
  const same = await host.call('tasks.submit', input, metadata('submit-2'))
  assert.equal(same.ok, true)
  fakeTerminal(env.sql, same.data, 'Interrupted')
  env.advance(10)
  const secondView = (await host.call('tasks.get', { task_id: same.data.task_id })).data
  const [sharedA, sharedB] = await Promise.all([
    host.call('tasks.retry', retryInput(secondView), metadata('shared-key')),
    secondHost.call('tasks.retry', retryInput(secondView), metadata('shared-key')),
  ])
  assert.equal(sharedA.ok, true, JSON.stringify(sharedA.error))
  assert.equal(sharedB.ok, true, JSON.stringify(sharedB.error))
  assert.deepEqual(sharedA.data, sharedB.data)
  assert.equal(sharedA.data.attempt_no, 2)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM executions WHERE turn_id = ?').get(secondView.turn_id)).n, 2)

  // Replays return the original receipt without probing and reject a different body for the same key.
  env.useProbe(async () => { assert.fail('Replays must not probe') })
  const probes = env.lookups()
  assert.deepEqual((await host.call('tasks.retry', retryInput(view), metadata('race-a'))).data, winner)
  assert.deepEqual((await host.call('tasks.retry', retryInput(secondView), metadata('shared-key'))).data, sharedA.data)
  assert.equal(env.lookups(), probes)
  assert.equal((await host.call('tasks.retry', retryInput(view, { reason: '不同内容' }), metadata('race-a'))).error.code,
    'KEY_CONFLICT')
  assert.deepEqual((await host.call('requests.lookup', { operation: 'tasks.retry', idempotency_key: 'shared-key' })).data,
    { status: 'found', resource: {
      operation: 'tasks.retry', task_id: secondView.task_id, turn_id: secondView.turn_id,
      execution_id: sharedA.data.execution_id,
    } })

  // A storage failure at the last step rolls back the whole retry graph so the same key can be retried.
  env.useProbe(async () => catalogReady)
  const third = (await host.call('tasks.submit', input, metadata('submit-3'))).data
  fakeTerminal(env.sql, third, 'Cancelled')
  env.advance(10)
  const thirdView = (await host.call('tasks.get', { task_id: third.task_id })).data
  const beforeFailure = env.counts()
  env.sql(db => db.exec("CREATE TRIGGER reject_retry_start BEFORE INSERT ON commands BEGIN SELECT RAISE(ABORT, 'private data'); END"))
  const rolled = await host.call('tasks.retry', retryInput(thirdView), metadata('rollback-retry'))
  assert.equal(rolled.error.code, 'INTERNAL_ERROR')
  assert.doesNotMatch(JSON.stringify(rolled), /private data/)
  assert.deepEqual(env.counts(), beforeFailure)
  env.sql(db => db.exec('DROP TRIGGER reject_retry_start'))
  const recovered = await host.call('tasks.retry', retryInput(thirdView), metadata('rollback-retry'))
  assert.equal(recovered.ok, true, JSON.stringify(recovered.error))
  assert.equal(recovered.data.attempt_no, 2)
})

test('desktop dispatch rejects retry calls outside the registered whitelist without writes', async t => {
  const env = await fixture(t)
  const host = env.open()
  const input = await taskInput(host)
  const first = (await host.call('tasks.submit', input, metadata('whitelist-submit'))).data
  fakeTerminal(env.sql, first, 'Failed')
  const view = (await host.call('tasks.get', { task_id: first.task_id })).data
  assert.deepEqual(view.allowed_actions, ['retry'])
  const before = env.counts()

  const unknown = await host.call('tasks.retry_unregistered', retryInput(view), metadata('whitelist-unknown'))
  assert.equal(unknown.ok, false)
  assert.equal(unknown.error.code, 'CAPABILITY_REQUIRED')
  const missingKey = await host.call('tasks.retry', retryInput(view))
  assert.equal(missingKey.ok, false)
  assert.equal(missingKey.error.code, 'MALFORMED_REQUEST')
  const forged = await host.call('tasks.retry', { ...retryInput(view), owner_id: 'other' }, metadata('whitelist-forged'))
  assert.equal(forged.ok, false)
  assert.equal(forged.error.code, 'MALFORMED_REQUEST')
  assert.deepEqual(env.counts(), before)

  const accepted = await host.call('tasks.retry', retryInput(view), metadata('whitelist-retry'))
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  assert.equal(accepted.data.attempt_no, 2)
  assert.notEqual(accepted.data.execution_id, first.execution_id)
})
