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

test('task status, agent and time filters stack with query, paginate consistently and stay authorized', async t => {
  const host = await fixture(t)
  const second = (await host.call('workspaces.create', { name: '过滤空间' }, metadata('filter-space'))).data.workspace_id
  const agentB = 'agent-beta'
  host.sql(db => {
    db.prepare(`INSERT INTO agents (id, owner_id, status, current_version_id, revision, created_at, disabled_at)
      SELECT ?, owner_id, 'draft', NULL, 1, created_at, NULL FROM agents WHERE id = 'pi'`).run(agentB)
    db.prepare(`INSERT INTO agent_versions (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at, responsibility, instructions)
      SELECT 'av-beta', ?, 1, name, spec_json, delivery_spec_json, digest, published_by, published_at, responsibility, instructions
      FROM agent_versions LIMIT 1`).run(agentB)
    db.prepare("UPDATE agents SET status = 'active', current_version_id = ? WHERE id = ?").run('av-beta', agentB)
  })

  const alpha = await host.task.submitTask(host.session, submitInput(host, 'alpha 季度报告'), metadata('f-alpha'))
  const beta = await host.task.submitTask(host.session, submitInput(host, 'beta 季度报告'), metadata('f-beta'))
  const gamma = await host.task.submitTask(host.session, submitInput(host, 'alpha 交付失败'), metadata('f-gamma'))
  const crossSpace = await host.task.submitTask(host.session, submitInput(host, 'alpha 跨空间报告', second), metadata('f-cross-space'))
  const unowned = await host.task.submitTask(host.session, submitInput(host, 'alpha 他人报告'), metadata('f-unowned'))

  const t1 = Date.UTC(2026, 11, 14, 10, 0, 0)
  host.sql(db => {
    db.pragma('foreign_keys = OFF')
    const setState = db.prepare('UPDATE executions SET state = ? WHERE id = ?')
    const setResult = db.prepare('UPDATE tasks SET result = ?, updated_at = ? WHERE id = ?')
    const bindAgent = db.prepare('UPDATE tasks SET agent_version_id = ? WHERE id = ?')
    setState.run('Running', alpha.execution_id)
    setResult.run('pending', t1, alpha.task_id)
    setState.run('Succeeded', beta.execution_id)
    setResult.run('delivered', t1 + 60_000, beta.task_id)
    bindAgent.run('av-beta', beta.task_id)
    const spec = db.prepare("SELECT id, content_json FROM snapshots WHERE execution_id = ? AND kind = 'spec'").get(beta.execution_id)
    const specJson = JSON.parse(spec.content_json)
    specJson.binding.agent_id = agentB
    db.prepare('UPDATE snapshots SET content_json = ? WHERE id = ?').run(JSON.stringify(specJson), spec.id)
    db.prepare("UPDATE executions SET state = 'Failed', failure_phase = 'delivery' WHERE id = ?").run(gamma.execution_id)
    setResult.run('delivery_failed', t1 + 120_000, gamma.task_id)
    setResult.run('pending', t1, crossSpace.task_id)
    setResult.run('delivered', t1, unowned.task_id)
    db.prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run('U-other', unowned.task_id)
  })

  const list = (extra = {}) => host.task.listTasks(host.session, { workspace_id: host.workspace, ...extra })
  const recent = (extra = {}) => host.task.listRecentTasks(host.session, { limit: 30, ...extra })
  const ids = page => page.items.map(item => item.task_id)

  // Status alone: execution state enum vs task result enum, never mixing unowned or other-space rows.
  const running = list({ status: 'Running' })
  assert.deepEqual(ids(running), [alpha.task_id])
  assert.equal(running.total, 1)
  assert.equal(running.items[0].agent_id, 'pi')
  assert.equal(list({ status: 'delivered' }).total, 1)
  assert.deepEqual(ids(list({ status: 'delivered' })), [beta.task_id])
  assert.deepEqual(ids(list({ status: 'delivery_failed' })), [gamma.task_id])

  // Agent alone and combined with status + query + inclusive time range.
  const betaFilter = { agent_id: agentB }
  assert.deepEqual(ids(list(betaFilter)), [beta.task_id])
  assert.equal(list(betaFilter).items[0].agent_id, agentB)
  assert.equal(recent(betaFilter).total, 1)
  // tasks.recent spans owned workspaces; status narrows it to gamma while cross-space and unowned rows stay out of list.
  assert.deepEqual(ids(recent({ query: 'alpha', status: 'delivery_failed' })), [gamma.task_id])

  const range = { updated_after: new Date(t1).toISOString(), updated_before: new Date(t1 + 60_000).toISOString() }
  assert.equal(list(range).total, 2, 'inclusive bounds include both endpoints')
  assert.deepEqual(ids(list({ query: 'alpha', ...range })), [alpha.task_id])
  const stacked = { query: 'beta', status: 'delivered', agent_id: agentB, ...range }
  assert.deepEqual(ids(list(stacked)), [beta.task_id])
  assert.equal(list(stacked).total, 1)
  assert.equal(list({ ...stacked, status: 'Running' }).total, 0)

  // Filtered pagination: total stays constant and pages reconstruct the exact filtered set without duplicates.
  assert.equal(list({ status: 'Running', limit: 1 }).next_cursor, null)
  const p1 = list({ ...range, limit: 1 })
  assert.equal(p1.total, 2)
  assert.ok(p1.next_cursor)
  const p2 = list({ ...range, limit: 1, cursor: p1.next_cursor })
  assert.equal(p2.total, 2)
  assert.equal(p2.items.length, 1)
  assert.deepEqual([...ids(p1), ...ids(p2)].sort(), [alpha.task_id, beta.task_id].sort())
  const recentAll = recent({ status: 'pending' })
  assert.equal(recentAll.total, 2, 'recent pending matches own alpha and own cross-space task, never unowned')
  const recentPage1 = recent({ status: 'pending', limit: 1 })
  const recentPage2 = recent({ status: 'pending', limit: 1, cursor: recentPage1.next_cursor })
  assert.deepEqual([recentPage1.total, recentPage2.total], [2, 2])
  assert.equal(new Set([...ids(recentPage1), ...ids(recentPage2)]).size, 2)
  assert.deepEqual(ids(recent({ query: 'alpha', status: 'pending' })).sort(), [alpha.task_id, crossSpace.task_id].sort(),
    'recent includes own pending tasks in other workspaces')
  assert.ok(!ids(recent({ query: '他人' })).includes(unowned.task_id))

  // Direct service filter validation and HTTP/dispatch boundary validation both reject bad filter values.
  for (const bad of [
    { status: 'NotAStatus' }, { status: ['Running'] }, { agent_id: 'bad id' },
    { updated_after: 'not-a-date' },
    { updated_after: '2026-12-15T00:00:00.000Z', updated_before: '2026-12-14T00:00:00.000Z' },
  ]) {
    assert.throws(() => list(bad), /MALFORMED_REQUEST/)
    assert.throws(() => recent(bad), /MALFORMED_REQUEST/)
    const viaDispatch = await host.call('tasks.list', { workspace_id: host.workspace, ...bad })
    assert.equal(viaDispatch.ok, false)
    assert.equal(viaDispatch.error.code, 'MALFORMED_REQUEST')
    const recentDispatch = await host.call('tasks.recent', bad)
    assert.equal(recentDispatch.ok, false)
    assert.equal(recentDispatch.error.code, 'MALFORMED_REQUEST')
  }
  const foreignCursor = await host.call('tasks.list', { workspace_id: host.workspace, cursor: crossSpace.task_id })
  assert.equal(foreignCursor.error?.code, 'INVALID_CURSOR')
})
