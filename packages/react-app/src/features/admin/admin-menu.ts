// Admin navigation model: menu definitions, capability-filtered visibility and pure view-resolution rules shared by
// the rail, admin shell and unit tests. Only server-provided capabilities are consumed; no client permission policy.
import type { IdentityCapability } from '@mofang/contracts/public'

export type AdminSectionId = 'agents' | 'runtime' | 'approvals' | 'audit' | 'roles'

export interface AdminMenuItem {
  readonly id: AdminSectionId
  readonly label: string
  readonly description: string
  readonly capability: IdentityCapability
  readonly task: string
}

export const adminMenuItems: readonly AdminMenuItem[] = [
  {
    id: 'agents', label: 'Agent 中心', capability: 'agents.manage', task: 'V22-T08',
    description: 'Agent 列表、编辑器、版本与发布、停用 / 恢复。',
  },
  {
    id: 'runtime', label: '能力与运行环境', capability: 'runtime.manage', task: 'V22-T09',
    description: '引擎 / 网关 / 模型引用状态、探测、启停与脱敏诊断。',
  },
  {
    id: 'approvals', label: '授权与审批', capability: 'approval.review', task: 'V22-T06',
    description: '待我确认 / 已处理、受限摘要与允许 / 拒绝。',
  },
  {
    id: 'audit', label: '诊断与审计', capability: 'audit.read', task: 'V22-T05',
    description: '按诊断编号查询脱敏摘要、审计记录与角色操作留痕。',
  },
  {
    id: 'roles', label: '角色与权限', capability: 'identity.manage', task: 'V22-T02',
    description: '账户持有角色、能力矩阵与切换入口（只读）。',
  },
]

export const ADMIN_ACCESS_LOST_NOTICE = '当前角色无权访问该管理页'

export function hasCapability(
  capabilities: readonly IdentityCapability[],
  capability: IdentityCapability,
): boolean {
  return capabilities.includes(capability)
}

export function visibleAdminMenus(capabilities: readonly IdentityCapability[]): AdminMenuItem[] {
  const granted = new Set<IdentityCapability>(capabilities)
  return adminMenuItems.filter(item => granted.has(item.capability))
}

// The rail admin entry is shown only when at least one admin menu is visible to the active role.
export function canAccessAdmin(capabilities: readonly IdentityCapability[]): boolean {
  return visibleAdminMenus(capabilities).length > 0
}

export function adminMenuItem(section: string | undefined): AdminMenuItem | undefined {
  return section ? adminMenuItems.find(item => item.id === section) : undefined
}

export function canAccessAdminSection(capabilities: readonly IdentityCapability[], section: string): boolean {
  const item = adminMenuItem(section)
  return item ? hasCapability(capabilities, item.capability) : false
}

export type AdminViewResolution =
  | { kind: 'no-admin'; menus: AdminMenuItem[] }
  | { kind: 'section'; section: AdminMenuItem; menus: AdminMenuItem[] }
  | {
    kind: 'no-permission'
    requested: AdminMenuItem | undefined
    requestedLabel: string | undefined
    menus: AdminMenuItem[]
  }

// State-driven deep links can name any section string; forbidden or unknown targets keep the no-permission page
// instead of falling back silently, while a missing target lands on the first accessible menu.
export function resolveAdminView(
  capabilities: readonly IdentityCapability[],
  requested?: string | undefined,
): AdminViewResolution {
  const menus = visibleAdminMenus(capabilities)
  const [first] = menus
  if (!first) return { kind: 'no-admin', menus: [] }
  if (requested === undefined) return { kind: 'section', section: first, menus }
  const item = adminMenuItem(requested)
  if (item && hasCapability(capabilities, item.capability)) {
    return { kind: 'section', section: item, menus }
  }
  return {
    kind: 'no-permission',
    requested: item,
    requestedLabel: item?.label ?? (requested || undefined),
    menus,
  }
}

export type ShellView = 'workbench' | 'admin'

export interface RoleSwitchNavigation {
  view: ShellView
  section?: AdminSectionId
  notice: string | null
}

// Switching roles while inside the admin shell keeps the current section only when the new active role still grants
// it; otherwise the shell exits to the workbench with a visible reason instead of leaving a broken page.
export function resolveRoleSwitchNavigation(input: {
  view: ShellView
  section?: string | undefined
  capabilities: readonly IdentityCapability[]
}): RoleSwitchNavigation {
  if (input.view !== 'admin') return { view: 'workbench', notice: null }
  const item = adminMenuItem(input.section)
  if (item && hasCapability(input.capabilities, item.capability)) {
    return { view: 'admin', section: item.id, notice: null }
  }
  return { view: 'workbench', notice: ADMIN_ACCESS_LOST_NOTICE }
}
