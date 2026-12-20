import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ADMIN_ACCESS_LOST_NOTICE, canAccessAdmin, canAccessAdminSection, hasCapability, resolveAdminView,
  resolveRoleSwitchNavigation, visibleAdminMenus,
} from '@mofang/react-app/features/admin/admin-menu'
import { describeRoleSwitchFailure, roleSwitchTransition } from '@mofang/react-app/features/admin/role-switch'
import {
  roleCapabilityMatrix, roleColumns, SINGLE_ACCOUNT_APPROVAL_NOTE,
} from '@mofang/react-app/features/admin/capability-matrix'
import { resetRoleCache, roleCacheResetPlan } from '@mofang/react-app/lib/role-cache'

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

test('role switch cache reset invalidates role-scoped lists and removes restricted data', () => {
  const entries = roleCacheResetPlan.map(entry => ({ action: entry.action, key: [...entry.queryKey] }))
  for (const key of [['identity'], ['platform', 'status'], ['agents'], ['workspaces']]) {
    assert.equal(entries.some(entry => entry.action === 'invalidate' && entry.key.join('/') === key.join('/')), true, `missing invalidate ${key}`)
  }
  for (const key of [['tasks'], ['deliveries'], ['artifacts'], ['approvals'], ['audit'], ['runtime'], ['sessions']]) {
    assert.equal(entries.some(entry => entry.action === 'remove' && entry.key.join('/') === key.join('/')), true, `missing remove ${key}`)
  }
  // Artifact preview keys ['artifacts', 'preview', id] and task views ['tasks', 'detail', id] are covered by prefix scopes.
  assert.ok(roleCacheResetPlan.some(entry => entry.action === 'remove' && entry.queryKey[0] === 'artifacts'))
  assert.ok(roleCacheResetPlan.some(entry => entry.action === 'remove' && entry.queryKey[0] === 'tasks'))

  const calls = []
  const cache = {
    invalidateQueries(filters) {
      calls.push({ action: 'invalidate', queryKey: [...filters.queryKey] })
      return Promise.resolve()
    },
    removeQueries(filters) {
      calls.push({ action: 'remove', queryKey: [...filters.queryKey] })
    },
  }
  return resetRoleCache(cache).then(() => {
    assert.deepEqual(calls, entries.map(entry => ({ action: entry.action, queryKey: entry.key })))
  })
})

test('capability matrix mirrors ui-design §2.3, the server capability list and single-user approval levels', () => {
  assert.deepEqual([...roleColumns], ['Member', 'Builder', 'Approver', 'Admin'])
  assert.equal(roleCapabilityMatrix.length, 9)
  assert.equal(roleCapabilityMatrix.some(row => row.capability === 'workbench.use'), true)
  assert.equal(roleCapabilityMatrix.some(row => row.capability === 'approval.review'), true)

  const findRow = capability => roleCapabilityMatrix.find(row => row.capability === capability)
  assert.deepEqual(findRow('workbench.use').cells, {
    Member: '是', Builder: '是',
    Approver: '否（除非同时持有 Member）', Admin: '否（除非同时持有 Member）',
  })
  assert.deepEqual(findRow('agents.manage').cells, {
    Member: '否', Builder: '是', Approver: '否', Admin: '是',
  })
  assert.deepEqual(findRow('runtime.manage').cells, {
    Member: '否', Builder: '否', Approver: '否', Admin: '是',
  })
  assert.deepEqual(findRow('approval.confirm').cells, {
    Member: '是', Builder: '是', Approver: '是', Admin: '是',
  })
  assert.match(findRow('approval.confirm').label, /按所选审批级别/)
  assert.deepEqual(findRow('approval.review').cells, {
    Member: '否', Builder: '否', Approver: '是', Admin: '是',
  })
  assert.match(findRow('approval.review').label, /审批他人/)
  assert.match(SINGLE_ACCOUNT_APPROVAL_NOTE, /单用户可确认本人发起的操作/)
  assert.match(SINGLE_ACCOUNT_APPROVAL_NOTE, /只读.*自动.*完全访问/)
})
