// Pure view-model and domain unit tests for task filters, overview labels/actions and module health projection.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  matchesOverviewTab, projectModuleCards, runtimeModuleCard, auditWindowStart, taskRepoFilter,
} from '@mofang/platform-core'
import { taskFilterStatusSchema, workbenchOverviewOperation } from '@mofang/contracts/public'
import {
  clearTaskFilterKey, formatFilterTime, fromDatetimeLocalValue, hasTaskFilters, invertedTimeRange,
  normalizeTaskFilter, patchTaskFilter, taskExecutionStatusOptions, taskFilterChips, taskResultStatusOptions,
  taskStatusFilterLabels, timeFilterPresets, timeRangeForPreset, toDatetimeLocalValue, toTaskFilterInput,
} from '@mofang/react-app/features/workbench/task-filter'
import {
  approvalTodoAction, attentionTotal, moduleActionLabel, moduleHealthLabels, moduleSummaryText,
  overviewEmptyMessage, overviewTabLabels, overviewTabOrder, workbenchModuleLabels,
} from '@mofang/react-app/features/workbench/overview-model'
import { initialApprovalTab, selectApproval } from '@mofang/react-app/features/admin/approvals/approval-list'
import { taskFilterEmptyMessage } from '@mofang/react-app/features/task-detail/task-search'
import { queryKeys } from '@mofang/react-app/state/query-keys'
import { isRetainedRoleCacheKey } from '@mofang/react-app/state/role-cache'
import v1 from '../fixtures/contracts/v1.json' with { type: 'json' }

const after = '2026-12-18T01:00:00.000Z'
const before = '2026-12-18T03:00:00.000Z'

test('task filter normalization, chips, presets and clearing keep only valid contract values', () => {
  const statusCount = [...taskExecutionStatusOptions, ...taskResultStatusOptions].length
  assert.equal(statusCount, taskFilterStatusSchema.options.length)
  for (const value of taskFilterStatusSchema.options) assert.equal(typeof taskStatusFilterLabels[value], 'string')

  const clean = normalizeTaskFilter({
    status: 'Running', agent_id: ' pi ', updated_after: after, updated_before: before,
  })
  assert.deepEqual(clean, { status: 'Running', agent_id: 'pi', updated_after: after, updated_before: before })
  assert.deepEqual(toTaskFilterInput(clean), clean)
  assert.equal(hasTaskFilters(clean), true)
  assert.equal(hasTaskFilters({}), false)

  assert.deepEqual(normalizeTaskFilter({
    status: 'Bogus', agent_id: 'has space', updated_after: 'not-a-date',
  }), {})
  assert.deepEqual(normalizeTaskFilter({ updated_after: before, updated_before: after }), {},
    'inverted time bounds drop both rather than sending an invalid range')
  assert.equal(invertedTimeRange(before, after), true)
  assert.equal(invertedTimeRange(after, before), false)
  assert.deepEqual(patchTaskFilter({ status: 'delivered' }, { agent_id: 'pi' }), { status: 'delivered', agent_id: 'pi' })
  assert.deepEqual(clearTaskFilterKey(clean, 'status'), { agent_id: 'pi', updated_after: after, updated_before: before })
  assert.deepEqual(clearTaskFilterKey(clean, 'agent_id'), { status: 'Running', updated_after: after, updated_before: before })
  assert.deepEqual(clearTaskFilterKey(clean, 'time'), { status: 'Running', agent_id: 'pi' })

  const chips = taskFilterChips(clean, [{ agent_id: 'pi', label: 'Pi 助手' }])
  assert.deepEqual(chips.map(chip => [chip.key, chip.label]), [
    ['status', '状态：执行中'],
    ['agent_id', 'Agent：Pi 助手'],
    ['time', `时间：${formatFilterTime(after)} ~ ${formatFilterTime(before)}`],
  ])
  assert.equal(taskFilterChips({ agent_id: 'unknown-agent' })[0].label, 'Agent：unknown-agent')
  assert.equal(taskFilterChips({ updated_after: after })[0].label, `时间：${formatFilterTime(after)} 起`)
  assert.equal(taskFilterChips({ updated_before: before })[0].label, `时间：至 ${formatFilterTime(before)}`)

  assert.equal(timeRangeForPreset('all', Date.parse(after)).updated_after, undefined)
  assert.equal(timeRangeForPreset('24h', Date.parse(after)).updated_after, new Date(Date.parse(after) - 86_400_000).toISOString())
  assert.deepEqual(timeFilterPresets.map(preset => preset.id), ['all', '1h', '24h', '7d'])
  assert.equal(fromDatetimeLocalValue(toDatetimeLocalValue(after)), after)
  assert.equal(fromDatetimeLocalValue(''), undefined)
  assert.equal(taskFilterEmptyMessage(true), '没有匹配筛选的任务')
  assert.equal(taskFilterEmptyMessage(false, true), '没有匹配的任务')
  assert.equal(taskFilterEmptyMessage(false), '暂无任务')

  const filter = { status: 'delivered', agent_id: 'pi' }
  assert.deepEqual(queryKeys.tasks.list('W-1', 'goal', filter), ['tasks', 'list', 'W-1', 'goal', filter])
  assert.deepEqual(queryKeys.tasks.recent('goal', filter), ['tasks', 'recent', 'goal', filter])
  assert.deepEqual(queryKeys.tasks.listBase('W-1'), ['tasks', 'list', 'W-1'])
  assert.deepEqual(queryKeys.workbench.overview('pending'), ['workbench', 'overview', 'pending'])
  assert.equal(isRetainedRoleCacheKey(queryKeys.workbench.overviewBase), false)
})

test('overview view model routes attention actions and deep-links to the exact approval', () => {
  assert.deepEqual(overviewTabOrder, ['all', 'in_progress', 'pending', 'delivered', 'delivery_failed'])
  assert.deepEqual(overviewTabLabels, {
    all: '全部', in_progress: '进行中', pending: '待处理', delivered: '已交付', delivery_failed: '交付失败',
  })
  assert.deepEqual(moduleHealthLabels, { normal: '正常', attention: '需关注', degraded: '降级' })
  assert.equal(overviewEmptyMessage('all'), '暂无任务，可在下方输入目标创建第一个任务。')
  assert.equal(overviewEmptyMessage('delivered'), '暂无「已交付」任务。')

  const approval = v1.workbenchOverview.todos.approvals[0].approval
  const todo = { approval, task_id: 'T-1' }
  assert.deepEqual(approvalTodoAction(todo, ['approval.review', 'workbench.use']), {
    kind: 'open_admin_approval', section: 'approvals', approval_id: approval.approval_id,
  })
  assert.deepEqual(approvalTodoAction(todo, ['approval.confirm', 'workbench.use']), { kind: 'open_task', task_id: 'T-1' })
  assert.deepEqual(approvalTodoAction({ approval }, ['approval.confirm']), { kind: 'unavailable' })
  assert.equal(attentionTotal(v1.workbenchOverview), v1.workbenchOverview.todos.approvals.length + v1.workbenchOverview.todos.awaiting_input.length)

  // The deep-link contract: the action's approval_id selects that exact row in the admin approvals list.
  const items = [
    { ...approval, approval_id: 'A-other', status: 'Pending' },
    { ...approval, approval_id: 'A-target', status: 'Pending' },
  ]
  const action = approvalTodoAction({ approval: items[1], task_id: 'T-1' }, ['approval.review'])
  assert.equal(action.kind, 'open_admin_approval')
  assert.equal(initialApprovalTab(items, action.approval_id), 'pending')
  assert.equal(selectApproval(items, action.approval_id)?.approval_id, 'A-target')
  assert.equal(initialApprovalTab([{ ...items[1], status: 'Approved' }], 'A-target'), 'processed')

  const card = v1.workbenchOverview.modules[0]
  assert.equal(moduleSummaryText(card), `${workbenchModuleLabels[card.module]}：${moduleHealthLabels[card.status]}（${card.metrics.map(metric => `${metric.label} ${metric.value}`).join(' · ')}）`)
  assert.equal(moduleActionLabel({ kind: 'admin', section: 'approvals' }), '前往授权与审批')
  assert.equal(moduleActionLabel({ kind: 'workbench', tab: 'pending' }), '查看待处理任务')
  assert.equal(moduleActionLabel({ kind: 'workbench' }), '在工作台查看')
})

test('module health projection respects role capabilities and degrades only the runtime card on failure', () => {
  const base = {
    capabilities: ['workbench.use', 'agents.read', 'approval.confirm'],
    tabs: { all: 5, in_progress: 1, pending: 1, delivered: 2, delivery_failed: 1 },
    abnormalTasks: 1, pendingApprovals: 1, highRiskApprovals: 1, ownedAgents: 2, activeAgents: 2,
    runtime: undefined, auditRecent: 3, auditFailed: 1,
  }
  const memberCards = projectModuleCards(base)
  assert.deepEqual(memberCards.map(card => card.module), ['tasks', 'agents', 'approvals', 'deliveries'])
  assert.ok(memberCards.every(card => card.target.kind === 'workbench'))
  assert.equal(projectModuleCards({ ...base, capabilities: [] }).length, 0)

  const adminCards = projectModuleCards({
    ...base,
    capabilities: ['workbench.use', 'agents.read', 'agents.manage', 'runtime.manage', 'approval.confirm', 'approval.review', 'audit.read'],
  })
  assert.deepEqual(adminCards.map(card => card.module), ['tasks', 'agents', 'runtime', 'approvals', 'deliveries', 'audit'])
  assert.deepEqual(adminCards.find(card => card.module === 'agents').target, { kind: 'admin', section: 'agents' })
  assert.deepEqual(adminCards.find(card => card.module === 'approvals').target,
    { kind: 'admin', section: 'approvals' })

  const degraded = runtimeModuleCard(undefined)
  assert.equal(degraded.status, 'degraded')
  assert.deepEqual(degraded.metrics.map(metric => metric.value), ['—', '—', '—'])
  assert.equal(adminCards.find(card => card.module === 'tasks').status, 'attention')
  assert.equal(auditWindowStart(1_000_000), 1_000_000 - 86_400_000)
})

test('overview tab predicates and repository time bounds match contract groupings', () => {
  assert.equal(matchesOverviewTab({ execution_state: 'Running', task_result: 'pending' }, 'in_progress'), true)
  assert.equal(matchesOverviewTab({ execution_state: 'Queued', task_result: 'pending' }, 'in_progress'), true)
  assert.equal(matchesOverviewTab({ execution_state: 'Succeeded', task_result: 'awaiting_input' }, 'pending'), true)
  assert.equal(matchesOverviewTab({ execution_state: 'Unknown', task_result: 'pending' }, 'pending'), true)
  assert.equal(matchesOverviewTab({ execution_state: 'Succeeded', task_result: 'delivered' }, 'delivered'), true)
  assert.equal(matchesOverviewTab({ execution_state: 'Failed', task_result: 'delivery_failed' }, 'delivery_failed'), true)
  assert.equal(matchesOverviewTab({ execution_state: 'Failed', task_result: 'execution_failed' }, 'abnormal'), true)
  assert.equal(matchesOverviewTab({ execution_state: 'Succeeded', task_result: 'delivered' }, 'in_progress'), false)
  assert.deepEqual(taskRepoFilter({ status: 'Running', agent_id: 'pi', updated_after: after, updated_before: before }), {
    status: 'Running', agent_id: 'pi', updatedAfter: Date.parse(after), updatedBefore: Date.parse(before),
  })
  assert.deepEqual(workbenchOverviewOperation.output.parse(v1.workbenchOverview), v1.workbenchOverview)
})
