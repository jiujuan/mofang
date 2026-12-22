// Public entry of the admin approvals feature: page component, list rules and query hooks.
export { ApprovalsPage } from './approvals-page.js'
export {
  approvalTabLabels, approvalTabs, initialApprovalTab, partitionApprovals, pendingApprovalCount, selectApproval,
  type ApprovalTab,
} from './approval-list.js'
export { useApprovals } from './use-approvals.js'
