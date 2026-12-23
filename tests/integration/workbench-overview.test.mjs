// Workbench overview integration: KPI/tab/list consistency, attention todos, role-scoped modules and isolation.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { matchesOverviewTab } from '@mofang/platform-core'
import { workbenchOverviewResultSchema, workbenchOverviewHttp } from '@mofang/contracts/public'
import { createHostFixture } from '../support/host-fixture.mjs'

const route = 'agnes-cn/agnes-2.5-flash'
const metadata = (idempotency_key = randomUUID()) => ({ request_id: randomUUID(), idempotency_key })

async function fixture(t) {
  const env = await createHostFixture(t, {
    prefix: 'mofang-workbench-overview-',
    start: Date.UTC(2026, 11, 18, 10, 0, 0),
    probe: {
      runtime: { status: 'ready', version: '1.10.0' },
      gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
    },
  })
  const host = env.open()
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: 'pi' })
  const binding = summary.model_candidates.find(item => item.selection.route === route).model_binding_id
  return {
    ...host,
    async submit(goal, workspaceId = host.workspace) {
      const response = await host.call('tasks.submit', {
        workspace_id: workspaceId, agent_id: 'pi', expected_agent_version_id: summary.agent_version_id,
        model_binding_id: binding, goal, input_refs: [],
      }, metadata('submit-' + randomUUID()))
      assert.ok(response.ok, JSON.stringify(response.error))
      return response.data
    },
    setState(taskId, executionId, state, result, updatedAt = env.now()) {
      env.sql(db => {
        const phase = state === 'Failed' ? 'execution' : null
        db.prepare('UPDATE executions SET state = ?, failure_phase = ? WHERE id = ?').run(state, phase, executionId)
        db.prepare('UPDATE tasks SET result = ?, updated_at = ? WHERE id = ?').run(result, updatedAt, taskId)
        db.prepare('UPDATE turns SET status = ? WHERE task_id = ?').run(result, taskId)
      })
    },
  }
}

async function switchRole(host, role) {
  const current = await host.call('identity.current', {})
  assert.ok(current.ok, JSON.stringify(current.error))
  if (current.data.active_role === role) return current.data
  const switched = await host.call('identity.switchRole', {
    role, expected_revision: current.data.revision,
  }, metadata('switch-' + role))
  assert.ok(switched.ok, JSON.stringify(switched.error))
  return switched.data
}

async function overview(host, input = {}) {
  const response = await host.call('workbench.overview', input)
  assert.ok(response.ok, JSON.stringify(response.error))
  return workbenchOverviewResultSchema.parse(response.data)
}

function insertApproval(host, executionId, options = {}) {
  const now = host.now()
  const id = randomUUID()
  host.sql(db => {
    db.pragma('foreign_keys = OFF')
    const command = db.prepare("SELECT id, generation FROM commands WHERE execution_id = ? AND kind = 'start'").get(executionId)
    db.prepare(`INSERT INTO approvals (id, execution_id, command_id, generation, request_id, revision, tool_name,
      risk_level, status, arguments_hash, argument_summary, requester_id, requested_at, expires_at,
      decided_at, decided_by, decision_reason)
      VALUES (?, ?, ?, ?, ?, 1, 'fs.write', ?, 'Pending', ?, '写入 result.md', ?, ?, ?, NULL, NULL, NULL)`)
      .run(id, executionId, command.id, command.generation ?? randomUUID(), randomUUID(), options.risk ?? 'high',
        'a'.repeat(64), options.requesterId ?? host.session.actorId,
        options.requestedAt ?? now, options.expiresAt ?? now + 60_000)
  })
  return id
}

test('workbench overview keeps KPI, tabs and recent pages consistent with tasks.recent and shows empty states', async t => {
  const host = await fixture(t)
  assert.equal(workbenchOverviewHttp.method, 'GET')
  assert.equal(workbenchOverviewHttp.path, '/api/v1/workbench/overview')

  const empty = await overview(host)
  assert.equal(empty.kpi.in_progress, 0)
  assert.equal(empty.kpi.awaiting_me, 0)
  assert.equal(empty.kpi.delivered, 0)
  assert.equal(empty.kpi.abnormal, 0)
  assert.deepEqual(empty.todos, { approvals: [], awaiting_input: [] })
  assert.deepEqual(empty.recent, { items: [], next_cursor: null, total: 0, tab: 'all' })
  // Member may use the workbench, see agents and confirm own approvals, but has no runtime/audit admin modules.
  assert.deepEqual(empty.modules.map(card => card.module).sort(), ['agents', 'approvals', 'deliveries', 'tasks'])
  for (const card of empty.modules) assert.equal(card.target.kind, 'workbench')

  const runningA = await host.submit('alpha 执行中')
  const runningB = await host.submit('beta 排队中')
  const awaiting = await host.submit('gamma 待补充')
  const delivered = await host.submit('delta 已交付')
  const failedDelivery = await host.submit('epsilon 交付失败')
  const failedExecution = await host.submit('zeta 执行失败')
  const unowned = await host.submit('eta 他人任务')
  host.setState(runningA.task_id, runningA.execution_id, 'Running', 'pending')
  host.setState(runningB.task_id, runningB.execution_id, 'Queued', 'pending')
  host.setState(awaiting.task_id, awaiting.execution_id, 'Succeeded', 'awaiting_input')
  host.setState(delivered.task_id, delivered.execution_id, 'Succeeded', 'delivered')
  host.setState(failedDelivery.task_id, failedDelivery.execution_id, 'Failed', 'delivery_failed')
  host.setState(failedExecution.task_id, failedExecution.execution_id, 'Failed', 'execution_failed')
  host.setState(unowned.task_id, unowned.execution_id, 'Running', 'pending')
  host.sql(db => {
    db.pragma('foreign_keys = OFF')
    db.prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run('U-other', unowned.task_id)
  })

  const result = await overview(host, { tab: 'all', limit: 20 })
  assert.equal(result.tabs.all, 6)
  assert.equal(result.tabs.in_progress, 2)
  assert.equal(result.tabs.pending, 1)
  assert.equal(result.tabs.delivered, 1)
  assert.equal(result.tabs.delivery_failed, 1)
  assert.equal(result.recent.total, 6)
  assert.equal(result.recent.items.length, 6)
  assert.equal(result.kpi.in_progress, result.tabs.in_progress)
  assert.equal(result.kpi.delivered, result.tabs.delivered)
  assert.equal(result.kpi.abnormal, 2, 'both delivery_failed and execution_failed count as abnormal')
  assert.equal(result.kpi.awaiting_input, 1)
  assert.equal(result.kpi.awaiting_confirm, 0)
  assert.equal(result.kpi.awaiting_me, 1)
  assert.deepEqual(result.todos.awaiting_input.map(item => item.task_id), [awaiting.task_id])
  assert.ok(!result.recent.items.some(item => item.task_id === unowned.task_id))
  assert.equal((await host.task.listRecentTasks(host.session, { status: 'delivered', limit: 30 })).total, result.tabs.delivered)
  assert.equal((await host.task.listRecentTasks(host.session, { status: 'delivery_failed', limit: 30 })).total, result.tabs.delivery_failed)

  for (const tab of ['all', 'in_progress', 'pending', 'delivered', 'delivery_failed']) {
    let page = await overview(host, { tab, limit: 2 })
    const items = [...page.recent.items]
    assert.equal(page.recent.tab, tab)
    assert.equal(page.recent.total, result.tabs[tab], `tab total matches KPI tab count: ${tab}`)
    while (page.recent.next_cursor) {
      page = await overview(host, { tab, limit: 2, cursor: page.recent.next_cursor })
      assert.equal(page.recent.total, result.tabs[tab])
      items.push(...page.recent.items)
    }
    assert.equal(items.length, result.tabs[tab], `paged items reconstruct tab count: ${tab}`)
    assert.equal(new Set(items.map(item => item.task_id)).size, items.length)
    for (const item of items) assert.equal(matchesOverviewTab(item, tab), true, `${item.goal} matches ${tab}`)
  }
  const bad = await host.call('workbench.overview', { tab: 'unknown' })
  assert.equal(bad.error?.code, 'MALFORMED_REQUEST')
})

test('workbench overview attention approvals expose deep-link ids only for authorized active roles', async t => {
  const host = await fixture(t)
  const own = await host.submit('own 待确认')
  const other = await host.submit('other 待确认')
  host.setState(own.task_id, own.execution_id, 'WaitingApproval', 'pending')
  host.setState(other.task_id, other.execution_id, 'WaitingApproval', 'pending')
  const ownApproval = insertApproval(host, own.execution_id, { risk: 'high' })
  const otherApproval = insertApproval(host, other.execution_id, { requesterId: 'U-other', risk: 'low' })
  insertApproval(host, own.execution_id, { requestedAt: host.now() - 60_000, expiresAt: host.now() - 1000 })

  // Member holds approval.confirm but not approval.review: only own pending approvals are visible with task_id.
  const member = await overview(host)
  assert.equal(member.kpi.awaiting_confirm, 1)
  assert.deepEqual(member.todos.approvals.map(todo => todo.approval.approval_id), [ownApproval])
  assert.equal(member.todos.approvals[0].task_id, own.task_id)
  assert.equal(member.todos.approvals[0].approval.task_title, 'own 待确认')
  assert.ok(!member.todos.approvals.some(todo => todo.approval.approval_id === otherApproval))
  const opened = await host.task.getTask(host.session, { task_id: member.todos.approvals[0].task_id })
  assert.equal(opened.workspace_id, host.workspace)

  // Approver and Admin can review all approvals but neither holds workbench.use, so overview is forbidden.
  for (const role of ['Approver', 'Admin']) {
    await switchRole(host, role)
    const forbidden = await host.call('workbench.overview', {})
    assert.equal(forbidden.ok, false)
    assert.equal(forbidden.error?.code, 'ROLE_FORBIDDEN')
  }

  // Builder holds workbench.use and agents.manage, so its Agents module targets the admin section.
  await switchRole(host, 'Builder')
  const builder = await overview(host)
  const agentsCard = builder.modules.find(card => card.module === 'agents')
  assert.deepEqual(agentsCard.target, { kind: 'admin', section: 'agents' })
  assert.equal(builder.todos.approvals.length, 1)
})

test('workbench overview isolates a corrupt task snapshot and re-scopes counts when ownership changes', async t => {
  const host = await fixture(t)
  const healthy = await host.submit('healthy 任务')
  const corrupt = await host.submit('corrupt 任务')
  host.setState(healthy.task_id, healthy.execution_id, 'Running', 'pending')
  host.setState(corrupt.task_id, corrupt.execution_id, 'Running', 'pending')

  host.sql(db => {
    const spec = db.prepare("SELECT id FROM snapshots WHERE execution_id = ? AND kind = 'spec'").get(corrupt.execution_id)
    db.prepare('UPDATE snapshots SET content_json = ? WHERE id = ?').run('{"broken":true}', spec.id)
  })

  const result = await overview(host, { tab: 'in_progress', limit: 20 })
  assert.equal(result.tabs.in_progress, 2, 'authoritative counts include both rows')
  assert.deepEqual(result.recent.items.map(item => item.task_id), [healthy.task_id],
    'one unreadable snapshot is skipped without breaking the remaining summary')
  assert.equal(result.kpi.in_progress, 2)
  assert.ok(result.modules.length > 0)

  host.sql(db => {
    db.pragma('foreign_keys = OFF')
    db.prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run('U-other', healthy.task_id)
  })
  const after = await overview(host, { tab: 'in_progress', limit: 20 })
  assert.equal(after.tabs.in_progress, 1)
  assert.equal(after.kpi.in_progress, 1)
  assert.deepEqual(after.recent.items, [], 'the sole remaining row is unreadable and skipped without breaking other aggregates')
})
