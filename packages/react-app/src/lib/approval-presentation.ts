// Shared approval presentation vocabulary: status/risk/reason labels, tool display names, impact wording and
// countdown helpers consumed by the task-detail confirmation cards and the admin approvals/audit pages.
import type {
  ApprovalRisk, ApprovalStatus, ApprovalView, ToolPolicyReasonCode,
} from '@mofang/contracts/public'
import type { TaskStatusTone } from './status-presentation.js'

export const approvalStatusLabels: Record<ApprovalStatus, string> = {
  Pending: '待确认', Approved: '已批准', Rejected: '已拒绝', Expired: '已过期',
  Cancelled: '已取消', Superseded: '已被替代', Invalidated: '已失效',
}

export const approvalStatusTone: Record<ApprovalStatus, TaskStatusTone> = {
  Pending: 'running', Approved: 'success', Rejected: 'danger', Expired: 'neutral',
  Cancelled: 'neutral', Superseded: 'neutral', Invalidated: 'danger',
}

export const approvalRiskLabels: Record<ApprovalRisk, string> = { low: '低风险', high: '高风险' }

// Tool ids are presentation labels only; the platform remains the sole authority for tool policy.
const toolNames: Readonly<Record<string, string>> = {
  'fs.read': '读取文件',
  'fs.write': '写入文件',
  'shell.exec': '执行命令',
}

export function toolDisplayName(toolName: string): string {
  return toolNames[toolName] ?? toolName
}

export function toolImpactText(toolName: string): string {
  switch (toolName) {
    case 'fs.read': return '读取工作区内的文件内容，不修改文件。'
    case 'fs.write': return '写入或覆盖工作区内的文件，会修改工作区文件。'
    case 'shell.exec': return '在工作区内执行白名单命令，可能修改工作区文件。'
    default: return '调用已登记的受控工具，可能产生工作区变更。'
  }
}

export const toolPolicyReasonText: Record<ToolPolicyReasonCode, string> = {
  allowed_workspace_operation: '已允许工作区操作',
  approval_required: '需要本人确认',
  tool_not_registered: '工具未登记',
  tool_disabled: '工具已停用',
  tool_not_bound: '工具未绑定到当前 Agent',
  invalid_arguments: '参数不合法',
  path_outside_root: '路径超出工作区范围',
  host_path_forbidden: '禁止访问宿主路径',
  symlink_forbidden: '禁止通过符号链接访问',
  credential_field_forbidden: '参数包含凭证字段',
  command_not_allowed: '命令不在白名单内',
  approval_unavailable: '当前 Agent 不支持审批',
  approval_granted: '已批准并允许执行一次',
  approval_rejected: '已拒绝',
  approval_invalidated: '参数、权限或资源变化导致决定失效',
  approval_cancelled: '任务取消或停止，未决请求已撤销',
  approval_timed_out: '超过确认截止时间',
  execution_stopped: '执行已停止',
  worker_disconnected: '执行进程连接已中断',
  default_deny: '默认拒绝',
}

// Unknown codes from newer hosts stay visible verbatim instead of being hidden.
export function reasonCodeText(code: string | null | undefined): string {
  if (!code) return ''
  return toolPolicyReasonText[code as ToolPolicyReasonCode] ?? code
}

export function remainingMs(expiresAt: number, now: number): number {
  return Math.max(0, expiresAt - now)
}

export function formatCountdown(remaining: number): string {
  if (remaining <= 0) return '已过期'
  const total = Math.ceil(remaining / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0 ? `剩余 ${hours}:${pad(minutes)}:${pad(seconds)}` : `剩余 ${pad(minutes)}:${pad(seconds)}`
}

// A pending request whose deadline passed is shown as expired before the host tick persists the status.
export function effectiveApprovalStatus(
  approval: Pick<ApprovalView, 'status' | 'expires_at'>, now: number,
): ApprovalStatus {
  return approval.status === 'Pending' && approval.expires_at <= now ? 'Expired' : approval.status
}

export function approvalCountdown(
  approval: Pick<ApprovalView, 'status' | 'expires_at'>, now: number,
): string | undefined {
  if (approval.status !== 'Pending') return undefined
  return formatCountdown(remainingMs(approval.expires_at, now))
}

export function canDecideApproval(
  approval: Pick<ApprovalView, 'status' | 'expires_at'>, now: number,
): boolean {
  return approval.status === 'Pending' && approval.expires_at > now
}

// Terminal state wording keeps the record and reason visible without offering another confirmation entry.
export function approvalStatusDetail(
  approval: Pick<ApprovalView, 'status' | 'expires_at' | 'decision_reason'>, now: number,
): string {
  const status = effectiveApprovalStatus(approval, now)
  const reason = reasonCodeText(approval.decision_reason)
  const suffix = reason && reason !== approvalStatusLabels[status] ? `（${reason}）` : ''
  switch (status) {
    case 'Pending': return '等待本人确认；决定只能使用一次。'
    case 'Approved': return `已批准并允许执行一次${suffix}。`
    case 'Rejected': return `已拒绝，本次操作不会执行${suffix}。`
    case 'Expired': return '已超过确认截止时间，本次操作不会执行。'
    case 'Cancelled': return '任务已取消或停止，未决请求已撤销。'
    case 'Superseded': return '已被新的请求替代，不再接受确认。'
    case 'Invalidated': return `权限、参数或资源已变化，原决定已失效${suffix}。`
  }
}

// Confirm dialogs state the external effect before a one-shot decision is submitted.
export function approvalDecisionConsequence(toolName: string, decision: 'approve' | 'reject'): string {
  if (decision === 'approve') {
    return `允许后将以「${toolDisplayName(toolName)}」执行一次本次操作：${toolImpactText(toolName)} 该决定只能消费一次。`
  }
  return '拒绝后本次操作不会执行，等待中的执行会收到拒绝结果。'
}

export function approvalDecisionActionLabel(decision: 'approve' | 'reject'): string {
  return decision === 'approve' ? '允许一次' : '拒绝'
}
