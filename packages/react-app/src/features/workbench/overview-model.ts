// Pure view model for the workbench overview: tab labels, module labels/tones, attention action routing and empty states.
import type {
  IdentityCapability, ModuleHealthStatus, WorkbenchApprovalTodo, WorkbenchModuleCard, WorkbenchModuleKey,
  WorkbenchOverviewResult, WorkbenchOverviewTab,
} from '@mofang/contracts/public'
export const overviewTabOrder: readonly WorkbenchOverviewTab[] = [
  'all', 'in_progress', 'pending', 'delivered', 'delivery_failed',
]

export const overviewTabLabels: Record<WorkbenchOverviewTab, string> = {
  all: '全部',
  in_progress: '进行中',
  pending: '待处理',
  delivered: '已交付',
  delivery_failed: '交付失败',
}

export const moduleHealthLabels: Record<ModuleHealthStatus, string> = {
  normal: '正常',
  attention: '需关注',
  degraded: '降级',
}

export const moduleHealthBadgeClass: Record<ModuleHealthStatus, string> = {
  normal: 'bg-emerald-50 text-emerald-700',
  attention: 'bg-amber-50 text-amber-800',
  degraded: 'bg-red-50 text-red-700',
}

export const workbenchModuleLabels: Record<WorkbenchModuleKey, string> = {
  tasks: '任务与会话',
  agents: 'Agent 中心',
  runtime: '能力与运行环境',
  approvals: '授权与审批',
  deliveries: '交付与产物',
  audit: '诊断与审计',
}

export type ApprovalTodoAction =
  | { kind: 'open_admin_approval'; section: 'approvals'; approval_id: string }
  | { kind: 'open_task'; task_id: string }
  | { kind: 'unavailable' }

// Reviewers deep-link into 管理 > 授权与审批 with the exact approval selected; a pure Member who only holds
// approval.confirm opens their own task conversation instead of an admin page they cannot access.
export function approvalTodoAction(
  item: WorkbenchApprovalTodo, capabilities: readonly IdentityCapability[],
): ApprovalTodoAction {
  if (capabilities.includes('approval.review')) {
    return { kind: 'open_admin_approval', section: 'approvals', approval_id: item.approval.approval_id }
  }
  if (item.task_id) return { kind: 'open_task', task_id: item.task_id }
  return { kind: 'unavailable' }
}

export function attentionTotal(result: Pick<WorkbenchOverviewResult, 'todos'>): number {
  return result.todos.approvals.length + result.todos.awaiting_input.length
}

export function overviewEmptyMessage(tab: WorkbenchOverviewTab): string {
  return tab === 'all' ? '暂无任务，可在下方输入目标创建第一个任务。' : `暂无「${overviewTabLabels[tab]}」任务。`
}

export function moduleSummaryText(card: WorkbenchModuleCard): string {
  const name = workbenchModuleLabels[card.module]
  const metrics = card.metrics.map(metric => `${metric.label} ${metric.value}`).join(' · ')
  return `${name}：${moduleHealthLabels[card.status]}（${metrics}）`
}

export function moduleActionLabel(target: WorkbenchModuleCard['target']): string {
  if (target.kind === 'admin') {
    return `前往${workbenchModuleLabelsForTarget(target.section)}`
  }
  return target.tab ? `查看${overviewTabLabels[target.tab]}任务` : '在工作台查看'
}

function workbenchModuleLabelsForTarget(section: 'agents' | 'runtime' | 'approvals' | 'audit' | 'roles'): string {
  switch (section) {
    case 'agents': return 'Agent 中心'
    case 'runtime': return '能力与运行环境'
    case 'approvals': return '授权与审批'
    case 'audit': return '诊断与审计'
    case 'roles': return '角色与权限'
  }
}
