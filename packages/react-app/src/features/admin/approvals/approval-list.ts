// Approval list view rules: tab partitioning, ordering, selection fallback and pending counts shared by the
// admin approvals page and the menu badge.
import type { ApprovalView } from '@mofang/contracts/public'

export type ApprovalTab = 'pending' | 'processed'

export const approvalTabLabels: Record<ApprovalTab, string> = {
  pending: '待我确认',
  processed: '已处理',
}

export const approvalTabs: readonly ApprovalTab[] = ['pending', 'processed']

export function pendingApprovalCount(items: readonly ApprovalView[]): number {
  return items.filter(item => item.status === 'Pending').length
}

// Pending rows surface the nearest deadline first; processed rows surface the most recent decision first.
export function partitionApprovals(items: readonly ApprovalView[]): Record<ApprovalTab, ApprovalView[]> {
  const pending = items
    .filter(item => item.status === 'Pending')
    .sort((left, right) => left.expires_at - right.expires_at || left.requested_at - right.requested_at)
  const processed = items
    .filter(item => item.status !== 'Pending')
    .sort((left, right) => (right.decided_at ?? right.requested_at) - (left.decided_at ?? left.requested_at))
  return { pending, processed }
}

export function initialApprovalTab(items: readonly ApprovalView[], requestedId: string | undefined): ApprovalTab {
  if (!requestedId) return 'pending'
  const target = items.find(item => item.approval_id === requestedId)
  return target && target.status !== 'Pending' ? 'processed' : 'pending'
}

export function selectApproval(
  items: readonly ApprovalView[], selectedId: string | undefined,
): ApprovalView | undefined {
  return items.find(item => item.approval_id === selectedId) ?? items[0]
}
