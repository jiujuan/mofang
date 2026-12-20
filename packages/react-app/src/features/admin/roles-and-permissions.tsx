// Roles & Permissions page: read-only account role card, current capabilities, shared role-switch entry and the
// ui-design §2.3 capability matrix with the single-user approval-level note.
import type { IdentityCurrent, LocalRole } from '@mofang/contracts/public'
import { cn } from '../../lib/utils.js'
import { Button } from '../../ui/button.js'
import { roleCapabilityMatrix, roleColumns, SINGLE_ACCOUNT_APPROVAL_NOTE } from './capability-matrix.js'

interface RolesAndPermissionsProps {
  identity: IdentityCurrent
  switchingTo: LocalRole | undefined
  onRequestRoleSwitch(role: LocalRole): void
}

export function RolesAndPermissions({ identity, switchingTo, onRequestRoleSwitch }: RolesAndPermissionsProps) {
  const otherRoles = identity.roles.filter(role => role !== identity.active_role)
  const busy = switchingTo !== undefined
  return (
    <div className="mx-auto max-w-5xl space-y-5" data-roles-permissions>
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">角色与权限</h2>
        <p className="text-sm text-muted-foreground">当前为单账户多角色试点：同一本地账户持有多个角色，平台只按当前活动角色裁决查询与操作。</p>
      </header>

      <section aria-labelledby="roles-account-title" className="space-y-4 rounded-xl border border-border p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="roles-account-title" className="text-sm font-semibold">当前账户</h3>
          <span className="font-mono text-xs text-muted-foreground" data-identity-account>{identity.account_id}</span>
        </div>
        <dl className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <dt className="text-xs font-medium text-muted-foreground">持有角色</dt>
            <dd className="flex flex-wrap gap-1.5">
              {identity.roles.map(role => (
                <span
                  key={role}
                  data-held-role={role}
                  className={cn(
                    'rounded-full border px-2 py-0.5 text-xs',
                    role === identity.active_role
                      ? 'border-primary/40 bg-selected text-primary'
                      : 'border-border bg-muted text-muted-foreground',
                  )}
                >
                  {role}{role === identity.active_role ? ' · 当前' : ''}
                </span>
              ))}
            </dd>
          </div>
          <div className="space-y-1.5">
            <dt className="text-xs font-medium text-muted-foreground">当前活动角色</dt>
            <dd className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium" data-active-role>{identity.active_role}</span>
              <span className="text-xs text-muted-foreground">修订号 {identity.revision}</span>
            </dd>
          </div>
          <div className="space-y-1.5">
            <dt className="text-xs font-medium text-muted-foreground">当前角色能力</dt>
            <dd className="flex flex-wrap gap-1.5">
              {identity.capabilities.length > 0 ? identity.capabilities.map(capability => (
                <code key={capability} data-capability={capability} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                  {capability}
                </code>
              )) : <span className="text-xs text-muted-foreground">当前角色没有可用能力。</span>}
            </dd>
          </div>
          <div className="space-y-1.5">
            <dt className="text-xs font-medium text-muted-foreground">切换活动角色</dt>
            <dd className="flex flex-wrap gap-2">
              {otherRoles.map(role => (
                <Button
                  key={role}
                  type="button"
                  className="px-2.5 py-1 text-xs"
                  disabled={busy}
                  onClick={() => onRequestRoleSwitch(role)}
                >
                  {switchingTo === role ? `正在切换到 ${role}…` : `切换到 ${role}`}
                </Button>
              ))}
              {otherRoles.length === 0 && <span className="text-xs text-muted-foreground">当前账户未持有可切换的其他角色。</span>}
            </dd>
          </div>
        </dl>
        <p className="text-xs text-muted-foreground">切换入口与左轨底部角色切换器同源：切换前会二次确认，成功后刷新角色与相关查询缓存。</p>
      </section>

      <section aria-labelledby="roles-matrix-title" className="space-y-3 rounded-xl border border-border p-5">
        <h3 id="roles-matrix-title" className="text-sm font-semibold">角色能力矩阵（只读）</h3>
        <p className="text-xs text-muted-foreground">下表对应 v0.2.2 UI 设计 §2.3 与服务端能力表，仅说明各角色的能力边界；同一时刻只按活动角色裁决，本人发起的确认按任务所选审批级别执行。</p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-xs">
            <caption className="sr-only">角色能力矩阵</caption>
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th scope="col" className="py-2 pr-3 font-medium">能力</th>
                {roleColumns.map(role => (
                  <th key={role} scope="col" className="px-2 py-2 font-medium">{role}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {roleCapabilityMatrix.map(row => (
                <tr key={row.key} className="border-b border-border align-top last:border-b-0">
                  <th scope="row" className="py-2 pr-3 font-normal">
                    <span className="block font-medium">{row.label}</span>
                    <code className="text-[11px] text-muted-foreground">{row.capability}</code>
                  </th>
                  {roleColumns.map(role => {
                    const cell = row.cells[role]
                    return (
                      <td key={role} data-matrix-cell={`${row.key}:${role}`} className="px-2 py-2 wrap-anywhere">
                        {cell}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground" data-single-account-note>{SINGLE_ACCOUNT_APPROVAL_NOTE}</p>
      </section>
    </div>
  )
}
