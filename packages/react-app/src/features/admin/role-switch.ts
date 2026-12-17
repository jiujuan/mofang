// Pure role-switch outcome mapping: classifies command failures, decides identity refresh and computes the
// post-switch shell navigation without touching React state.
import type { IdentityCurrent, LocalRole } from '@mofang/contracts/public'
import { formatApiError, parseApiError } from '../../lib/command-error.js'
import { resolveRoleSwitchNavigation, type RoleSwitchNavigation, type ShellView } from './admin-menu.js'

export interface RoleSwitchFailure {
  message: string
  refreshIdentity: boolean
  code?: string
}

export function describeRoleSwitchFailure(error: unknown): RoleSwitchFailure {
  const apiError = parseApiError(error)
  if (!apiError) {
    return {
      message: '角色切换结果未确认，当前角色未改变。' + formatApiError(error, '无法连接本机平台。'),
      refreshIdentity: false,
    }
  }
  if (apiError.code === 'REVISION_CONFLICT') {
    return {
      message: formatApiError(apiError) + ' 已重新读取当前身份，请核对后再切换。',
      refreshIdentity: true,
      code: apiError.code,
    }
  }
  return {
    message: '角色切换失败，当前角色未改变。' + formatApiError(apiError),
    refreshIdentity: false,
    code: apiError.code,
  }
}

export type RoleSwitchOutcome =
  | { ok: true; identity: IdentityCurrent }
  | { ok: false; failure: RoleSwitchFailure }

export interface RoleSwitchTransition {
  status: 'switched' | 'rejected'
  activeRole: LocalRole | undefined
  failure?: RoleSwitchFailure
  clearOpenDocument: boolean
  invalidateRoleCache: boolean
  refreshIdentity: boolean
  navigation?: RoleSwitchNavigation
}

// Only a confirmed switch clears restricted document state and invalidates role-scoped caches; a rejected switch
// keeps the active role and existing page, except that REVISION_CONFLICT asks the caller to refetch identity.
export function roleSwitchTransition(input: {
  outcome: RoleSwitchOutcome
  currentRole: LocalRole | undefined
  view: ShellView
  section?: string | undefined
}): RoleSwitchTransition {
  if (!input.outcome.ok) {
    return {
      status: 'rejected',
      activeRole: input.currentRole,
      failure: input.outcome.failure,
      clearOpenDocument: false,
      invalidateRoleCache: false,
      refreshIdentity: input.outcome.failure.refreshIdentity,
    }
  }
  const identity = input.outcome.identity
  return {
    status: 'switched',
    activeRole: identity.active_role,
    clearOpenDocument: true,
    invalidateRoleCache: true,
    refreshIdentity: false,
    navigation: resolveRoleSwitchNavigation({
      view: input.view,
      section: input.section,
      capabilities: identity.capabilities,
    }),
  }
}
