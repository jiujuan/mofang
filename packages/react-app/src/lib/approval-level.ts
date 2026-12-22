// Approval level presentation shared by the picker, confirmation cards and admin detail: the three fixed levels,
// their user-facing wording and the reminder that a level never relaxes hard tool-policy boundaries.
import type { ApprovalLevel } from '@mofang/contracts/public'

export interface ApprovalLevelOption {
  id: ApprovalLevel
  label: string
  description: string
}

export const approvalLevelOptions: readonly ApprovalLevelOption[] = [
  { id: 'read_only', label: '只读', description: '读取直接执行；写入文件与执行命令前需本人确认' },
  { id: 'auto', label: '自动', description: '沿用当前 Agent 的审批模式，需要确认时由本人确认' },
  { id: 'full_access', label: '完全访问', description: '已绑定的工具在策略边界内直接执行，不再弹出确认' },
]

export const defaultApprovalLevelOption: ApprovalLevelOption = approvalLevelOptions[1]!

export function approvalLevelLabel(level: ApprovalLevel): string {
  return approvalLevelOptions.find(option => option.id === level)?.label ?? level
}

export function approvalLevelDescription(level: ApprovalLevel): string {
  return approvalLevelOptions.find(option => option.id === level)?.description ?? ''
}

// The level only decides whether a call asks for confirmation; hard tool-policy boundaries stay unchanged.
export const APPROVAL_LEVEL_BOUNDARY_NOTE = '审批级别只决定是否需要确认，不改变工具登记的硬边界。'
