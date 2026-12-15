import { mvpSubmitTaskSchema } from '@mofang/contracts/public'
import type { AgentRunSummary, ModelAccess, SubmitTaskInput } from '@mofang/contracts/public'

export interface TaskDraft {
  goal: string
  revision: number
  agent: string
  provider: string
  binding: string
  version: string
  effort: string
}

export const emptyDraft: TaskDraft = { goal: '', revision: 0, agent: '', provider: '', binding: '', version: '', effort: '' }

export function describeAccess(access: ModelAccess) {
  if (access.state === 'available') return access.verification === 'catalog_only' ? '模型可选，推理权限尚未验证。' : '模型推理已验证。'
  if (access.state === 'cooldown') return '请求受限，预计恢复于 ' + new Date(access.cooldown_until).toLocaleString()
  const reasons = {
    gateway_unavailable: 'Magpie 网关不可用。', model_unavailable: '当前目录中没有此模型。',
    runtime_incompatible: '请检查 Pi 是否安装且版本兼容。', not_verified: '当前无法核实模型可用性。',
    authentication_failed: '请在 Magpie 中检查账号登录。', permission_denied: '请在 Magpie 中检查账号的模型权限。',
    quota_exhausted: '额度已用尽，请在 Magpie 中检查额度。', request_failed: '模型请求失败，请刷新运行状态。',
    routing_unsafe: '请在 Magpie 中检查模型的精确路由。', routing_unverified: '尚未验证模型的精确路由。',
  }
  return reasons[access.reason] + (access.cooldown_until ? ' 预计恢复于 ' + new Date(access.cooldown_until).toLocaleString() : '')
}

export function prepareSubmission(workspaceId: string | undefined, draft: TaskDraft, summary: AgentRunSummary | undefined) {
  if (!workspaceId) return { reason: '请选择工作空间。' } as const
  if (!summary) return { reason: 'Pi 运行状态不可用，请刷新。' } as const
  if (!draft.provider) return { reason: summary.model_candidates.length ? '请选择 Provider。' : '当前没有可选模型。' } as const
  if (draft.version !== summary.agent_version_id) return { reason: '请选择当前版本的模型。' } as const
  const model = summary.model_candidates.find(item =>
    item.model_binding_id === draft.binding && item.selection.provider === draft.provider)
  if (!model) return { reason: '请选择模型。' } as const
  if (model.access.state !== 'available') return { reason: describeAccess(model.access) } as const
  const parsed = mvpSubmitTaskSchema.safeParse({
    workspace_id: workspaceId, agent_id: summary.agent_id, expected_agent_version_id: summary.agent_version_id,
    model_binding_id: model.model_binding_id, goal: draft.goal, input_refs: [],
  })
  if (!parsed.success) return { reason: draft.goal.trim() ? '问题最多 8000 个字符。' : '请输入问题。' } as const
  return { input: parsed.data satisfies SubmitTaskInput } as const
}

export function shouldSendOnEnter(event: { key: string; shiftKey: boolean; isComposing: boolean; keyCode: number }) {
  return event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229
}

export function clearSentDraft(current: TaskDraft, revision: number): TaskDraft {
  return current.revision === revision ? { ...current, goal: '', revision: current.revision + 1 } : current
}

export function clearRejectedModel(current: TaskDraft, input: Pick<SubmitTaskInput, 'expected_agent_version_id' | 'model_binding_id'>): TaskDraft {
  if (current.version !== input.expected_agent_version_id || current.binding !== input.model_binding_id) return current
  return { ...current, binding: '', version: '', revision: current.revision + 1 }
}
