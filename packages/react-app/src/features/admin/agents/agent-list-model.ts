// Agent center list rules: status and engine filtering plus capability-aware row action availability.
import type { AgentDetail, AgentListSummary, AgentStatus, IdentityCapability } from '@mofang/contracts/public'
import { agentRuntimeLabel, agentStatusLabels } from './agent-labels.js'

export type AgentStatusFilter = 'all' | AgentStatus
export type AgentEngineFilter = 'all' | 'pi' | 'codex' | 'other'

export interface AgentListFilter {
  readonly status: AgentStatusFilter
  readonly engine: AgentEngineFilter
}

export const defaultAgentListFilter: AgentListFilter = { status: 'all', engine: 'all' }

export const agentStatusTone: Record<AgentStatus, 'success' | 'warning' | 'danger'> = {
  active: 'success',
  draft: 'warning',
  disabled: 'danger',
}

export function engineFilterOf(runtime: string | null | undefined): Exclude<AgentEngineFilter, 'all'> {
  if (runtime === 'pi' || runtime === 'codex') return runtime
  return 'other'
}

export function filterAgentSummaries(
  items: readonly AgentListSummary[],
  filter: AgentListFilter,
): AgentListSummary[] {
  return items.filter(item => {
    if (filter.status !== 'all' && item.status !== filter.status) return false
    if (filter.engine === 'all') return true
    return engineFilterOf(item.runtime) === filter.engine
  })
}

export interface AgentRowAccess {
  readonly canManage: boolean
  readonly canRead: boolean
  readonly canUseWorkbench: boolean
}

export function agentRowAccess(capabilities: readonly IdentityCapability[]): AgentRowAccess {
  const granted = new Set<IdentityCapability>(capabilities)
  return {
    canManage: granted.has('agents.manage'),
    canRead: granted.has('agents.read') || granted.has('agents.manage'),
    canUseWorkbench: granted.has('workbench.use'),
  }
}

export type AgentRowActionKind = 'edit' | 'clone' | 'versions' | 'lifecycle' | 'use'

export interface AgentRowAction {
  readonly kind: AgentRowActionKind
  readonly label: string
  readonly enabled: boolean
  readonly reason?: string | undefined
}

export interface AgentRowView {
  readonly statusLabel: string
  readonly statusTone: 'success' | 'warning' | 'danger'
  readonly engineLabel: string
  readonly versionLabel: string
  readonly isBuiltin: boolean
  readonly hasDraft: boolean
  readonly actions: readonly AgentRowAction[]
}

export const AGENT_PERMISSION_REASON = '当前角色缺少 agents.manage 能力，无法管理 Agent。'
export const AGENT_WORKBENCH_REASON = '当前角色没有工作台权限，不能在新建任务时选择 Agent。'

function disabledAction(
  kind: AgentRowActionKind,
  label: string,
  reason: string,
): AgentRowAction {
  return { kind, label, enabled: false, reason }
}

function availableAction(kind: AgentRowActionKind, label: string): AgentRowAction {
  return { kind, label, enabled: true }
}

// Row actions keep the four list operations; built-in presets swap editing for "create from preset" and
// never expose lifecycle changes. Published rows expose versions; only active published rows can start a task.
export function agentRowView(agent: AgentListSummary, capabilities: readonly IdentityCapability[]): AgentRowView {
  const access = agentRowAccess(capabilities)
  const published = agent.version_no !== null && agent.agent_version_id !== null
  const actions: AgentRowAction[] = []

  if (agent.builtin) {
    actions.push(access.canManage
      ? availableAction('clone', '基于预设新建草稿')
      : disabledAction('clone', '基于预设新建草稿', AGENT_PERMISSION_REASON))
  } else {
    actions.push(access.canManage
      ? availableAction('edit', '编辑')
      : disabledAction('edit', '编辑', AGENT_PERMISSION_REASON))
  }

  if (!access.canRead) {
    actions.push(disabledAction('versions', '版本', '当前角色缺少 agents.read 能力，无法查看版本。'))
  } else if (!published) {
    actions.push(disabledAction('versions', '版本', '草稿尚未发布，暂无版本记录。'))
  } else {
    actions.push(availableAction('versions', '版本'))
  }

  const lifecycleLabel = agent.status === 'disabled' ? '恢复' : '停用'
  if (!access.canManage) {
    actions.push(disabledAction('lifecycle', lifecycleLabel, AGENT_PERMISSION_REASON))
  } else if (agent.builtin) {
    actions.push(disabledAction('lifecycle', lifecycleLabel, '内置预设只读，不能停用或恢复。'))
  } else if (!published || agent.status === 'draft') {
    actions.push(disabledAction('lifecycle', lifecycleLabel, '草稿尚未发布，不能停用或恢复。'))
  } else {
    actions.push(availableAction('lifecycle', lifecycleLabel))
  }

  const useLabel = '使用'
  if (!access.canUseWorkbench) {
    actions.push(disabledAction('use', useLabel, AGENT_WORKBENCH_REASON))
  } else if (agent.status === 'disabled') {
    actions.push(disabledAction('use', useLabel, '该 Agent 已停用，不能用于新任务。'))
  } else if (agent.status === 'draft' || !published) {
    actions.push(disabledAction('use', useLabel, '草稿尚未发布，不能用于新任务。'))
  } else {
    actions.push(availableAction('use', useLabel))
  }

  return {
    statusLabel: agentStatusLabels[agent.status],
    statusTone: agentStatusTone[agent.status],
    engineLabel: agentRuntimeLabel(agent.runtime),
    versionLabel: agent.version_no === null ? '—' : `v${agent.version_no}`,
    isBuiltin: agent.builtin,
    hasDraft: agent.has_draft,
    actions,
  }
}

export interface AgentLifecycleActionView {
  readonly action: 'disable' | 'enable'
  readonly label: '停用' | '恢复'
  readonly enabled: boolean
  readonly reason?: string | undefined
}

// The version drawer and list share the same lifecycle gating; disabled drafts and built-ins stay read-only.
export function agentLifecycleActionForDetail(
  detail: Pick<AgentDetail, 'status' | 'builtin' | 'current_version'>,
  capabilities: readonly IdentityCapability[],
): AgentLifecycleActionView {
  const action = detail.status === 'disabled' ? 'enable' : 'disable'
  const label = action === 'disable' ? '停用' : '恢复'
  if (!agentRowAccess(capabilities).canManage) {
    return { action, label, enabled: false, reason: AGENT_PERMISSION_REASON }
  }
  if (detail.builtin) {
    return { action, label, enabled: false, reason: '内置预设只读，不能停用或恢复。' }
  }
  if (detail.status === 'draft' || detail.current_version === null) {
    return { action, label, enabled: false, reason: '草稿尚未发布，不能停用或恢复。' }
  }
  return { action, label, enabled: true }
}

export function agentCountByStatus(items: readonly AgentListSummary[]): Record<AgentStatus, number> {
  const counts: Record<AgentStatus, number> = { draft: 0, active: 0, disabled: 0 }
  for (const item of items) counts[item.status] += 1
  return counts
}
