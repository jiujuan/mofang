import assert from 'node:assert/strict'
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
  createInputOperations, createLocalIdentity, createPiCatalog, createPlatform, createTaskOperations,
  initializePiPreset,
} from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const cn25 = 'agnes-cn/agnes-2.5-flash'
const catalogReady = {
  runtime: { status: 'ready', version: '1.10.0' },
  gateway: { status: 'ready', routes: [{ route: cn25, routing: 'exact' }] },
}
const hash = content => createHash('sha256').update(content).digest('hex')
const metadata = idempotency_key => ({ idempotency_key, request_id: randomUUID() })

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'mofang-task-search-'))
  const filename = join(folder, 'test.sqlite')
  const closes = []
  const time = Date.UTC(2026, 11, 14)
  t.after(async () => {
    for (const close of closes.reverse()) close()
    await rm(folder, { recursive: true, force: true })
  })
  const storage = openStorage(filename, migrations)
  closes.push(storage.close)
  const deps = { transaction: storage.transaction, clock: () => time, newId: randomUUID, hash }
  const identity = createLocalIdentity({ ...deps, read: storage.identity, verify: () => true })
  const proof = { instanceId: identity.prepare().instanceId, credentialRef: randomUUID(),
    publicKey: 'P'.repeat(60), signature: '', pending: true }
  const session = identity.authenticate(randomUUID(), proof)
  initializePiPreset(deps, session, undefined)
  const catalog = createPiCatalog({ ...deps, probe: () => catalogReady })
  const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, deps)
  const task = createTaskOperations({ ...deps, catalog })
  const objects = createInputObjects(join(folder, 'inputs'))
  const inputs = createInputOperations({ ...deps, objects, hashBytes: bytes => createHash('sha256').update(bytes).digest('hex') })
  const dispatch = createDesktopDispatch({ platform, authorize: identity.authorize, newId: randomUUID, catalog, tasks: task, inputs })
  const generation = randomUUID()
  const call = async (operation, input, attempt) => (await dispatch({
    kind: 'desktop.request', version: 1, id: randomUUID(), generation,
    request_id: randomUUID(), operation, input, ...attempt,
  }, session, generation)).response
  const sql = run => {
    const db = new Database(filename)
    db.pragma('foreign_keys = ON')
    try { return run(db) } finally { db.close() }
  }
  const summary = await catalog.getAgentRunSummary(session, { agent_id: 'pi' })
  return {
    session, call, task, sql, catalog,
    authenticate: () => identity.authenticate(randomUUID(), proof),
    workspace: storage.workspaces.findDefault(session.actorId).id,
    agentVersion: summary.agent_version_id,
    binding: summary.model_candidates[0].model_binding_id,
  }
}

function submitInput(host, goal, workspaceId = host.workspace) {
  return { workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: host.agentVersion,
    model_binding_id: host.binding, goal, input_refs: [] }
}

test('task search matches id, goal and published agent name under authorization and keeps total in step', async t => {
  const host = await fixture(t)
  const second = (await host.call('workspaces.create', { name: '另一空间' }, metadata('space-2'))).data.workspace_id
  const [report, research, notes, cross] = await Promise.all([
    host.task.submitTask(host.session, submitInput(host, '季度研究报告'), metadata('g1')),
    host.task.submitTask(host.session, submitInput(host, '用户访谈纪要'), metadata('g2')),
    host.task.submitTask(host.session, submitInput(host, '预算汇总笔记'), metadata('g3')),
    host.task.submitTask(host.session, submitInput(host, '季度报告副本', second), metadata('g4')),
  ])
  // Move one task to another owner; it must not appear in any list or count for this caller.
  host.sql(db => {
    db.pragma('foreign_keys = OFF')
    db.prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run('U-other', research.task_id)
  })

  const list = (query, extra = {}) => host.task.listTasks(host.session, {
    workspace_id: host.workspace, ...(query ? { query } : {}), ...extra,
  })
  const recent = (query, extra = {}) => host.task.listRecentTasks(host.session, {
    ...(query ? { query } : {}), ...extra,
  })
  const ids = page => page.items.map(item => item.task_id)

  // Title prefix, bounded to the caller's workspace and ownership.
  assert.deepEqual(ids(list('季度')), [report.task_id])
  assert.equal(list('季度').total, 1)
  // Id prefix match.
  assert.equal(ids(list(report.task_id))[0], report.task_id)
  // Agent-name prefix match uses the published version label ("Pi" in the default preset).
  assert.equal(list('Pi').total, 2)
  assert.deepEqual(ids(list('Pi')).sort(), [report.task_id, notes.task_id].sort())
  // Cross-workspace task stays out of this workspace's search.
  assert.equal(ids(list('季度')).includes(cross.task_id), false)
  // Unowned task is invisible in both the list and the total, including on tasks.recent.
  assert.equal(ids(list('用户')).includes(research.task_id), false)
  assert.equal(recent('Pi').items.map(item => item.task_id).includes(research.task_id), false)

  // Pagination: total is the full filtered count while items/cursor stay page-bounded.
  const first = list('季度', { limit: 1 })
  assert.equal(first.items.length, 1)
  assert.equal(first.total, 1)
  assert.equal(first.next_cursor, null)
  const allRecent = recent(undefined, { limit: 1 })
  assert.equal(allRecent.total, 3)
  assert.equal(allRecent.items.length, 1)
  const recentRest = recent(undefined, { limit: 1, cursor: allRecent.next_cursor })
  const recentLast = recent(undefined, { limit: 1, cursor: recentRest.next_cursor })
  assert.equal(recentLast.total, 3)
  const paged = [...allRecent.items, ...recentRest.items, ...recentLast.items].map(item => item.task_id)
  assert.deepEqual([...new Set(paged)].sort(), [report.task_id, notes.task_id, cross.task_id].sort())

  // LIKE metacharacters are literal text: nothing matches, and no other space leaks.
  for (const special of ['100%', 'a_b', 'a\\b']) {
    const result = list(special)
    assert.equal(result.total, 0, special)
    assert.deepEqual(result.items, [], special)
  }
  // Overlong and empty queries are rejected by the public contract before reaching storage.
  for (const bad of ['', 'x'.repeat(65), '100%']) {
    const response = (await host.call('tasks.list', { workspace_id: host.workspace, query: bad })).error
    assert.equal(response?.code, 'MALFORMED_REQUEST', bad)
  }
  // Clearing the query restores the original list semantics.
  const cleared = list(undefined)
  assert.equal(cleared.total, 2)
  assert.deepEqual(ids(cleared).sort(), [report.task_id, notes.task_id].sort())
  assert.equal(cleared.next_cursor, null)
})
