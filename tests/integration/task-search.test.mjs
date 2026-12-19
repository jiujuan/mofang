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

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-task-search-', start: Date.UTC(2026, 11, 14), probe: catalogReady,
  })
  const host = env.open()
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  return {
    ...host,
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
