import assert from 'node:assert/strict'
import { test } from 'node:test'
import { identityCapabilities, roleCapabilities } from '@mofang/contracts/public'
import {
  ADMIN_ACCESS_LOST_NOTICE, canAccessAdmin, canAccessAdminSection, hasCapability, resolveAdminView,
  resolveRoleSwitchNavigation, visibleAdminMenus,
} from '@mofang/react-app/features/admin/admin-menu'
import { describeRoleSwitchFailure, roleSwitchTransition } from '@mofang/react-app/features/admin/role-switch'
import {
  roleCapabilityMatrix, roleColumns, SINGLE_ACCOUNT_APPROVAL_NOTE,
} from '@mofang/react-app/features/admin/capability-matrix'
import { isRetainedRoleCacheKey, resetRoleCache, retainedRoleCacheRoots } from '@mofang/react-app/state/role-cache'

const memberCaps = ['workbench.use', 'agents.read', 'approval.confirm', 'identity.switch']
const builderCaps = ['workbench.use', 'agents.read', 'agents.manage', 'approval.confirm', 'identity.switch']
const approverCaps = ['approval.review', 'approval.confirm', 'identity.switch']
const adminCaps = [
  'agents.read', 'agents.manage', 'runtime.manage', 'audit.read',
  'approval.confirm', 'approval.review', 'identity.switch', 'identity.manage',
]
const apiError = (code, diagnostic_id = 'diag-31') => ({
  code, phase: 'platform', message: `server message ${code}`, diagnostic_id,
})

test('admin menu visibility follows active-role capabilities and unions composite capabilities', () => {
  assert.deepEqual(visibleAdminMenus(memberCaps), [])
  assert.equal(canAccessAdmin(memberCaps), false)
  assert.equal(hasCapability(memberCaps, 'workbench.use'), true)

  assert.deepEqual(visibleAdminMenus(builderCaps).map(item => item.id), ['agents'])
  assert.deepEqual(visibleAdminMenus(approverCaps).map(item => item.id), ['approvals'])
  assert.deepEqual(visibleAdminMenus(adminCaps).map(item => item.id), ['agents', 'runtime', 'approvals', 'audit', 'roles'])
  assert.equal(canAccessAdmin(builderCaps), true)
  assert.equal(canAccessAdmin(approverCaps), true)
  assert.equal(canAccessAdmin(adminCaps), true)

  // Capability combinations take the union of visible menus; repeated capabilities do not duplicate entries.
  const combined = [...builderCaps, ...approverCaps, 'agents.manage', 'approval.review']
  assert.deepEqual(visibleAdminMenus(combined).map(item => item.id), ['agents', 'approvals'])
  assert.deepEqual(visibleAdminMenus([...new Set([...builderCaps, ...approverCaps])]).map(item => item.id), ['agents', 'approvals'])

  // Admin and Approver intentionally lack workbench.use; Member and Builder keep it.
  assert.equal(hasCapability(memberCaps, 'workbench.use'), true)
  assert.equal(hasCapability(builderCaps, 'workbench.use'), true)
  assert.equal(hasCapability(approverCaps, 'workbench.use'), false)
  assert.equal(hasCapability(adminCaps, 'workbench.use'), false)
})

test('menu capabilities stay mapped to the fixed admin sections', () => {
  const mapping = Object.fromEntries(visibleAdminMenus(adminCaps).map(item => [item.id, item.capability]))
  assert.deepEqual(mapping, {
    agents: 'agents.manage',
    runtime: 'runtime.manage',
    approvals: 'approval.review',
    audit: 'audit.read',
    roles: 'identity.manage',
  })
  assert.equal(canAccessAdminSection(builderCaps, 'agents'), true)
  assert.equal(canAccessAdminSection(builderCaps, 'roles'), false)
  // Member-level capabilities never unlock the admin entry or any admin section on their own.
  for (const capability of ['approval.confirm', 'agents.read', 'identity.switch', 'workbench.use']) {
    assert.equal(canAccessAdmin([capability]), false)
    assert.equal(canAccessAdminSection([capability], 'agents'), false)
  }
})

test('admin view resolution handles defaults, forbidden deep links and unknown sections', () => {
  assert.deepEqual(resolveAdminView(memberCaps, 'roles'), { kind: 'no-admin', menus: [] })
  assert.deepEqual(resolveAdminView(memberCaps, undefined), { kind: 'no-admin', menus: [] })

  const builderDefault = resolveAdminView(builderCaps, undefined)
  assert.equal(builderDefault.kind, 'section')
  assert.equal(builderDefault.section.id, 'agents')
  assert.deepEqual(builderDefault.menus.map(item => item.id), ['agents'])

  const builderDeep = resolveAdminView(builderCaps, 'audit')
  assert.equal(builderDeep.kind, 'no-permission')
  assert.equal(builderDeep.requested.id, 'audit')
  assert.equal(builderDeep.requestedLabel, '诊断与审计')
  assert.deepEqual(builderDeep.menus.map(item => item.id), ['agents'])

  const builderUnknown = resolveAdminView(builderCaps, 'does-not-exist')
  assert.equal(builderUnknown.kind, 'no-permission')
  assert.equal(builderUnknown.requested, undefined)
  assert.equal(builderUnknown.requestedLabel, 'does-not-exist')
  assert.deepEqual(builderUnknown.menus.map(item => item.id), ['agents'])

  const approverDefault = resolveAdminView(approverCaps, undefined)
  assert.equal(approverDefault.kind, 'section')
  assert.equal(approverDefault.section.id, 'approvals')
  assert.equal(resolveAdminView(approverCaps, 'roles').kind, 'no-permission')

  for (const section of ['agents', 'runtime', 'approvals', 'audit', 'roles']) {
    const resolved = resolveAdminView(adminCaps, section)
    assert.equal(resolved.kind, 'section')
    assert.equal(resolved.section.id, section)
  }
})

test('role switch navigation keeps accessible admin pages and exits to workbench with a notice otherwise', () => {
  assert.deepEqual(
    resolveRoleSwitchNavigation({ view: 'workbench', section: 'roles', capabilities: builderCaps }),
    { view: 'workbench', notice: null },
  )
  assert.deepEqual(
    resolveRoleSwitchNavigation({ view: 'admin', section: 'agents', capabilities: builderCaps }),
    { view: 'admin', section: 'agents', notice: null },
  )
  assert.deepEqual(
    resolveRoleSwitchNavigation({ view: 'admin', section: 'roles', capabilities: builderCaps }),
    { view: 'workbench', notice: ADMIN_ACCESS_LOST_NOTICE },
  )
  assert.equal(ADMIN_ACCESS_LOST_NOTICE, '当前角色无权访问该管理页')
  assert.deepEqual(
    resolveRoleSwitchNavigation({ view: 'admin', section: 'approvals', capabilities: builderCaps }),
    { view: 'workbench', notice: ADMIN_ACCESS_LOST_NOTICE },
  )
  assert.deepEqual(
    resolveRoleSwitchNavigation({ view: 'admin', section: 'roles', capabilities: adminCaps }),
    { view: 'admin', section: 'roles', notice: null },
  )
})

test('role switch outcomes map success, ordinary failures and revision conflicts', () => {
  const adminIdentity = {
    account_id: 'U-1', roles: ['Admin', 'Builder', 'Member', 'Approver'], active_role: 'Admin',
    capabilities: adminCaps, revision: 3,
  }
  const builderIdentity = { ...adminIdentity, active_role: 'Builder', capabilities: builderCaps, revision: 4 }

  const stayed = roleSwitchTransition({
    outcome: { ok: true, identity: adminIdentity }, currentRole: 'Builder', view: 'admin', section: 'roles',
  })
  assert.equal(stayed.status, 'switched')
  assert.equal(stayed.activeRole, 'Admin')
  assert.equal(stayed.clearOpenDocument, true)
  assert.equal(stayed.invalidateRoleCache, true)
  assert.equal(stayed.refreshIdentity, false)
  assert.deepEqual(stayed.navigation, { view: 'admin', section: 'roles', notice: null })

  const exited = roleSwitchTransition({
    outcome: { ok: true, identity: builderIdentity }, currentRole: 'Admin', view: 'admin', section: 'roles',
  })
  assert.equal(exited.status, 'switched')
  assert.equal(exited.activeRole, 'Builder')
  assert.equal(exited.clearOpenDocument, true)
  assert.equal(exited.invalidateRoleCache, true)
  assert.deepEqual(exited.navigation, { view: 'workbench', notice: ADMIN_ACCESS_LOST_NOTICE })

  const conflict = describeRoleSwitchFailure(apiError('REVISION_CONFLICT', 'diag-77'))
  assert.equal(conflict.refreshIdentity, true)
  assert.equal(conflict.code, 'REVISION_CONFLICT')
  assert.match(conflict.message, /已重新读取当前身份/)
  assert.match(conflict.message, /diag-77/)

  const rejected = roleSwitchTransition({
    outcome: { ok: false, failure: conflict }, currentRole: 'Admin', view: 'admin', section: 'roles',
  })
  assert.equal(rejected.status, 'rejected')
  assert.equal(rejected.activeRole, 'Admin')
  assert.equal(rejected.clearOpenDocument, false)
  assert.equal(rejected.invalidateRoleCache, false)
  assert.equal(rejected.refreshIdentity, true)
  assert.equal(rejected.navigation, undefined)

  const notHeld = describeRoleSwitchFailure(apiError('ROLE_NOT_HELD', 'diag-78'))
  assert.equal(notHeld.refreshIdentity, false)
  assert.equal(notHeld.code, 'ROLE_NOT_HELD')
  assert.match(notHeld.message, /角色切换失败/)
  const transport = describeRoleSwitchFailure(new Error('socket closed'))
  assert.equal(transport.refreshIdentity, false)
  assert.match(transport.message, /结果未确认/)
})

test('role switch cache reset clears unknown roots, keeps identity/platform and clears mutations', async () => {
  assert.deepEqual([...retainedRoleCacheRoots], ['identity', 'platform'])
  assert.equal(isRetainedRoleCacheKey(['identity', 'current']), true)
  assert.equal(isRetainedRoleCacheKey(['platform', 'status']), true)
  assert.equal(isRetainedRoleCacheKey(['tasks', 'detail', 'T-17']), false)
  assert.equal(isRetainedRoleCacheKey(['some-new-root']), false)

  let predicate
  let mutationsCleared = false
  let removeCalls = 0
  const cache = {
    removeQueries(filters) {
      removeCalls += 1
      predicate = filters.predicate
    },
    getMutationCache() {
      return { clear() { mutationsCleared = true } }
    },
  }
  await resetRoleCache(cache)
  assert.equal(removeCalls, 1)
  assert.equal(mutationsCleared, true)
  // A closed retain list: any new feature root is removed automatically instead of surviving a role switch.
  for (const queryKey of [['tasks', 'list', 'W-1'], ['agents', 'list'], ['deliveries', 'T-1'], ['future-feature']]) {
    assert.equal(predicate({ queryKey }), true, `expected purge for ${queryKey.join('/')}`)
  }
  for (const queryKey of [['identity', 'current'], ['platform', 'status']]) {
    assert.equal(predicate({ queryKey }), false, `expected retain for ${queryKey.join('/')}`)
  }
})

test('capability matrix mirrors ui-design §2.3, the server capability list and single-user approval levels', () => {
  assert.deepEqual([...roleColumns], ['Member', 'Builder', 'Approver', 'Admin'])
  assert.equal(roleCapabilityMatrix.length, identityCapabilities.length)
  const findRow = capability => roleCapabilityMatrix.find(row => row.capability === capability)
  for (const row of roleCapabilityMatrix) {
    for (const role of roleColumns) {
      const expected = roleCapabilities[role].includes(row.capability) ? '是' : '否'
      assert.equal(row.cells[role], expected, `${row.capability} / ${role}`)
    }
  }
  assert.equal(findRow('workbench.use').cells.Approver, '否')
  assert.equal(findRow('approval.review').cells.Approver, '是')
  assert.equal(findRow('approval.review').cells.Member, '否')
  assert.equal(roleCapabilityMatrix.some(row => Object.values(row.cells).some(cell => cell.includes('除非'))), false)
  assert.match(findRow('approval.confirm').label, /按所选审批级别/)
  assert.match(findRow('approval.review').label, /审批他人/)
  assert.match(SINGLE_ACCOUNT_APPROVAL_NOTE, /单用户可确认本人发起的操作/)
  assert.match(SINGLE_ACCOUNT_APPROVAL_NOTE, /只读.*自动.*完全访问/)
})
