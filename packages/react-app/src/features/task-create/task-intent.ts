// Task draft preparation: submission/continuation payload checks, agent runtime descriptions and draft mutation helpers.
import { attachmentLimits, defaultApprovalLevel, mvpContinueTaskSchema, mvpSubmitTaskSchema } from '@mofang/contracts/public'
import type {
  AgentRunSummary, ApprovalLevel, ContinueTaskInput, InputRef, ModelAccess, SubmitTaskInput, TaskView,
} from '@mofang/contracts/public'

export interface TaskDraft {
  goal: string
  revision: number
  agent: string
  provider: string
  binding: string
  version: string
  effort: string
  inputRefs: InputRef[]
  approvalLevel: ApprovalLevel
}

export interface ContinueDraft {
  message: string
  revision: number
  inputRefs: InputRef[]
  approvalLevel: ApprovalLevel
}

export const emptyDraft: TaskDraft = {
  goal: '', revision: 0, agent: '', provider: '', binding: '', version: '', effort: '', inputRefs: [],
  approvalLevel: defaultApprovalLevel,
}
export const emptyContinueDraft: ContinueDraft = {
  message: '', revision: 0, inputRefs: [], approvalLevel: defaultApprovalLevel,
}

const runtimeNames: Record<string, string> = { pi: 'Pi', codex: 'Codex' }

export function runtimeLabel(runtime: string) {
  return runtimeNames[runtime] ?? runtime
}

// Describes the published engine limits and required delivery list; never guesses capabilities absent from the summary.
export function describeAgentLimits(summary: Pick<AgentRunSummary, 'runtime' | 'capabilities' | 'required_deliveries'>) {
  const { capabilities, required_deliveries: deliveries } = summary
  const parts = [`引擎：${runtimeLabel(summary.runtime)}`]
  parts.push(capabilities.allowed_tools.length ? `工具：${capabilities.allowed_tools.join('、')}` : '不支持工具调用')
  parts.push(capabilities.approval_mode === 'none' ? '不支持审批' : '需要人工审批')
  parts.push(capabilities.network === 'gateway_only' ? '仅经网关联网' : '不联网')
  parts.push(capabilities.supports_interrupt ? '支持中断' : '不支持中断')
  parts.push(`超时 ${Math.round(capabilities.execution_timeout_ms / 1000)} 秒`)
  if (deliveries.length) parts.push('必交：' + deliveries.map(item => item.name).join('、'))
  return parts
}

export function describeAccess(access: ModelAccess) {
  if (access.state === 'available') return access.verification === 'catalog_only' ? '模型可选，推理权限尚未验证。' : '模型推理已验证。'
  if (access.state === 'cooldown') return '请求受限，预计恢复于 ' + new Date(access.cooldown_until).toLocaleString()
  const reasons = {
    gateway_unavailable: 'Magpie 网关不可用。', model_unavailable: '当前目录中没有此模型。',
    runtime_incompatible: '执行引擎不可用或版本不兼容。', not_verified: '当前无法核实模型可用性。',
    authentication_failed: '请在 Magpie 中检查账号登录。', permission_denied: '请在 Magpie 中检查账号的模型权限。',
    quota_exhausted: '额度已用尽，请在 Magpie 中检查额度。', request_failed: '模型请求失败，请刷新运行状态。',
    routing_unsafe: '请在 Magpie 中检查模型的精确路由。', routing_unverified: '尚未验证模型的精确路由。',
  }
  return reasons[access.reason] + (access.cooldown_until ? ' 预计恢复于 ' + new Date(access.cooldown_until).toLocaleString() : '')
}

export function prepareSubmission(workspaceId: string | undefined, draft: TaskDraft, summary: AgentRunSummary | undefined) {
  if (!workspaceId) return { reason: '请选择工作空间。' } as const
  if (!summary) return { reason: '所选 Agent 运行状态不可用，请刷新。' } as const
  if (draft.agent && draft.agent !== summary.agent_id) return { reason: '请选择当前 Agent 的模型。' } as const
  if (!draft.provider) return { reason: summary.model_candidates.length ? '请选择 Provider。' : '当前没有可选模型。' } as const
  if (draft.version !== summary.agent_version_id) return { reason: '请选择当前版本的模型。' } as const
  const model = summary.model_candidates.find(item =>
    item.model_binding_id === draft.binding && item.selection.provider === draft.provider)
  if (!model) return { reason: '请选择模型。' } as const
  if (model.access.state !== 'available') return { reason: describeAccess(model.access) } as const
  if (draft.inputRefs.length > attachmentLimits.maxCount) return { reason: '附件数量超过上限，请移除部分附件后重试。' } as const
  const parsed = mvpSubmitTaskSchema.safeParse({
    workspace_id: workspaceId, agent_id: summary.agent_id, expected_agent_version_id: summary.agent_version_id,
    model_binding_id: model.model_binding_id, goal: draft.goal,
    input_refs: draft.inputRefs.map(ref => ref.input_id),
    approval_level: draft.approvalLevel,
  })
  if (!parsed.success) return { reason: draft.goal.trim() ? '问题最多 8000 个字符。' : '请输入问题。' } as const
  return { input: parsed.data satisfies SubmitTaskInput } as const
}

export function prepareContinuation(task: Pick<TaskView, 'task_id' | 'session_id' | 'turn_id'>, draft: ContinueDraft) {
  if (!task.turn_id) return { reason: '正在读取当前轮次，请稍候。' } as const
  const parsed = mvpContinueTaskSchema.safeParse({
    task_id: task.task_id, session_id: task.session_id, expected_turn_id: task.turn_id,
    message: draft.message, input_refs: draft.inputRefs.map(ref => ref.input_id),
    approval_level: draft.approvalLevel,
  })
  if (!parsed.success) return { reason: draft.message.trim() ? '消息最多 8000 个字符或附件过多。' : '请输入续聊内容。' } as const
  return { input: parsed.data satisfies ContinueTaskInput } as const
}

export function shouldSendOnEnter(event: { key: string; shiftKey: boolean; isComposing: boolean; keyCode: number }) {
  return event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229
}

// Appends a quoted question on a new line so filling the composer never overwrites existing draft text.
export function appendComposerLine(current: string, addition: string) {
  if (!current.trim()) return addition
  return current.endsWith('\n') ? `${current}${addition}` : `${current}\n${addition}`
}

export function clearSentDraft(current: TaskDraft, revision: number): TaskDraft {
  return current.revision === revision
    ? { ...current, goal: '', inputRefs: [], revision: current.revision + 1 }
    : current
}

export function clearSentContinueDraft(current: ContinueDraft, revision: number): ContinueDraft {
  return current.revision === revision
    ? { ...current, message: '', inputRefs: [], revision: current.revision + 1 }
    : current
}

export function clearRejectedModel(current: TaskDraft, input: Pick<SubmitTaskInput, 'expected_agent_version_id' | 'model_binding_id'>): TaskDraft {
  if (current.version !== input.expected_agent_version_id || current.binding !== input.model_binding_id) return current
  return { ...current, binding: '', version: '', revision: current.revision + 1 }
}
