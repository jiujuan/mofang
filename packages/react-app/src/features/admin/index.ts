// Public entry of the admin feature: only these exports may be imported by other features and the shell.
export { AdminLayout } from './admin-layout.js'
export { AgentsPage, type AgentsPageProps } from './agents/index.js'
export { WorkbenchUnavailable } from './workbench-unavailable.js'
export {
  ADMIN_ACCESS_LOST_NOTICE, canAccessAdmin, canAccessAdminSection, hasCapability, resolveAdminView, visibleAdminMenus,
  type AdminSectionId,
} from './admin-menu.js'
export { describeRoleSwitchFailure, roleSwitchTransition } from './role-switch.js'
export { RoleSwitchDialog, RoleSwitcher } from './role-switcher.js'
export { useIdentity, identityQueryKey } from './use-identity.js'
export { pendingApprovalCount, useApprovals } from './approvals/index.js'
