// Shared display vocabulary for the Agent center so list, editor, drawer and dialogs use the same wording.
import type { AgentStatus, ToolSummary } from '@mofang/contracts/public'

export const agentStatusLabels: Record<AgentStatus, string> = {
  draft: '草稿',
  active: '活动',
  disabled: '停用',
}

const runtimeLabels: Record<string, string> = { pi: 'Pi', codex: 'Codex' }

export function agentRuntimeLabel(runtime: string | null | undefined): string {
  if (runtime === null || runtime === undefined || runtime.trim() === '') return '未配置'
  return runtimeLabels[runtime] ?? runtime
}

export const approvalModeLabels: Record<'none' | 'required', string> = {
  none: '不要求审批',
  required: '需要人工审批',
}

export const networkPolicyLabels: Record<'gateway_only' | 'disabled', string> = {
  gateway_only: '仅经网关联网',
  disabled: '不联网',
}

export function agentToolLabel(
  tools: readonly Pick<ToolSummary, 'tool_id' | 'name'>[],
  toolId: string,
): string {
  return tools.find(tool => tool.tool_id === toolId)?.name ?? toolId
}

export function formatTimeoutSeconds(timeoutMs: number): string {
  const seconds = timeoutMs / 1000
  return Number.isInteger(seconds) ? String(seconds) : String(Math.round(seconds * 100) / 100)
}

export const missingFieldLabels: Record<string, string> = {
  name: '名称',
  responsibility: '职责摘要',
  instructions: '系统指令',
  profile_version_id: '运行配置',
  model_policy_version_id: '模型引用',
  delivery_spec: '交付清单',
}
