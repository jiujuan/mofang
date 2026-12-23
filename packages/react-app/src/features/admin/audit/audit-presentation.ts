// Audit page presentation rules: filter conversion for the read-only audit.list query, labels for roles,
// operations, outcomes and reasons, plus redacted detail fields. No task bodies or raw arguments are modeled.
import type { AuditEntry } from '@mofang/contracts/public'
import { reasonCodeText } from '../../../lib/approval-presentation.js'

export interface AuditFilterDraft {
  operation: string
  since: string
  until: string
}

export interface AuditFilter {
  operation?: string | undefined
  since?: number | undefined
  until?: number | undefined
}

export const emptyAuditFilter: AuditFilterDraft = { operation: '', since: '', until: '' }

export const auditOperationOptions = [
  { value: '', label: '全部操作' },
  { value: 'approvals.decide', label: 'approvals.decide · 审批决定' },
  { value: 'tool.execution', label: 'tool.execution · 工具执行' },
  { value: 'workspaces.bindDirectory', label: 'workspaces.bindDirectory · 绑定目录' },
  { value: 'workspaces.trustDirectory', label: 'workspaces.trustDirectory · 目录信任' },
  { value: 'workspaces.setIsolationPolicy', label: 'workspaces.setIsolationPolicy · 隔离策略' },
  { value: 'workspaces.submitDirectory', label: 'workspaces.submitDirectory · 提交目录' },
  { value: 'directory.grant', label: 'directory.grant · 目录授权' },
  { value: 'runtime.reprobe', label: 'runtime.reprobe · 重新探测运行环境' },
] as const

export const auditRoleLabels: Record<AuditEntry['role'], string> = {
  Admin: '管理员', Builder: '构建者', Member: '成员', Approver: '审批者', System: '系统',
}

export const auditObjectTypeLabels: Readonly<Record<string, string>> = {
  approval: '审批请求', tool_request: '工具请求', workspace_directory: '工作空间目录', runtime: '运行环境',
}

const auditOutcomeLabels: Readonly<Record<string, string>> = {
  Approved: '已批准', Rejected: '已拒绝', Expired: '已过期', Invalidated: '已失效',
  denied: '已拒绝', Undelivered: '未送达执行进程',
  applied: '已应用', bound: '已绑定', rebound: '已重新绑定', issued: '已签发',
  trusted: '已信任', untrusted: '未信任', revoked: '已撤销', policy_set: '已设置策略',
  succeeded: '探测成功', failed: '探测未完成',
}

const auditReasonLabels: Readonly<Record<string, string>> = {
  grant_consumed: '目录授权已消费', trust_decision: '信任决定', legacy_default_backfill: '旧空间默认绑定',
  approval_granted: '已批准并允许执行一次', approval_rejected: '已拒绝', approval_timed_out: '超过确认截止时间',
  approval_invalidated: '参数、权限或资源变化导致失效', approval_cancelled: '任务取消或停止，请求已撤销',
  create: '绑定新目录', bind: '绑定目录', parallel: '并行隔离', serial: '串行隔离',
  read_only_probe: '只读探测（未发送推理请求）',
  PLATFORM_UNAVAILABLE: '探测通道或网关连接不可用', PLATFORM_TIMEOUT: '探测超时', INTERNAL_ERROR: '平台内部错误',
}

export function auditOutcomeLabel(outcome: string): string {
  return auditOutcomeLabels[outcome] ?? outcome
}

export function auditReasonLabel(reasonCode: string): string {
  return auditReasonLabels[reasonCode] ?? reasonCodeText(reasonCode)
}

export function auditOperationLabel(operation: string): string {
  const known = auditOperationOptions.find(option => option.value === operation)
  return known ? known.label : operation
}

function dayBoundary(value: string, endOfDay: boolean): number | undefined {
  if (!value) return undefined
  const time = Date.parse(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`)
  return Number.isFinite(time) ? time : undefined
}

// Date inputs are local calendar days; the query receives inclusive millisecond bounds.
export function toAuditFilter(draft: AuditFilterDraft): AuditFilter {
  const operation = draft.operation.trim()
  const since = dayBoundary(draft.since, false)
  const until = dayBoundary(draft.until, true)
  return {
    ...(operation && /^[a-z][a-z0-9._]{0,63}$/.test(operation) ? { operation } : {}),
    ...(since === undefined ? {} : { since }),
    ...(until === undefined ? {} : { until }),
  }
}

export function formatAuditTime(createdAt: number): string {
  return new Date(createdAt).toLocaleString()
}

export const AUDIT_REDACTION_NOTE = '审计内容不包含任务正文、附件正文、工具原始参数、凭证或宿主路径。'

export const AUDIT_DENIED_MESSAGE = '当前角色无权查看审计记录。'

// Empty results and missing permission keep distinct wording so a filtered miss never looks like an access error.
export function auditEmptyMessage(filtered: boolean): string {
  return filtered ? '没有匹配当前筛选条件的审计记录。' : '暂无审计记录。'
}
