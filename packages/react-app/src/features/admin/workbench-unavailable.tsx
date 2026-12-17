// Workbench guard shown when the active role lacks workbench.use (Admin or Approver): explains the role restriction,
// keeps the rail and role switcher reachable and links to the admin shell when available.
import type { ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import type { LocalRole } from '@mofang/contracts/public'
import { AppRail } from '../../layouts/app-rail.js'
import { Button } from '../../ui/button.js'
import { MofangLogo } from '../../ui/mofang-logo.js'

interface WorkbenchUnavailableProps {
  activeRole: LocalRole
  heldRoles: readonly LocalRole[]
  canAdmin: boolean
  onAdmin(): void
  roleSwitcher: ReactNode
  notice?: string | undefined
  onDismissNotice(): void
}

export function WorkbenchUnavailable({
  activeRole, heldRoles, canAdmin, onAdmin, roleSwitcher, notice, onDismissNotice,
}: WorkbenchUnavailableProps) {
  return (
    <div className="workbench workbench-single" data-workbench-unavailable data-ready="false">
      <AppRail mode="workbench" canAdmin={canAdmin} onAdmin={onAdmin} roleSwitcher={roleSwitcher}>
        <span className="grid size-9 place-items-center rounded-lg text-muted-foreground" title="Mofang 工作台" aria-disabled="true">
          <MofangLogo size={24} /><span className="sr-only">工作台</span>
        </span>
      </AppRail>
      <main className="workbench-main">
        <header className="workbench-header px-3 sm:px-5">
          <h1 className="min-w-0 flex-1 text-sm font-semibold">工作台</h1>
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground"
            title={`当前活动角色：${activeRole}`}
            data-active-role-chip
          >
            {activeRole}
          </span>
        </header>
        <div className="workbench-history">
          <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-3 px-6 py-10 text-sm">
            <CircleAlert size={22} className="text-muted-foreground" aria-hidden />
            <h2 className="text-base font-semibold">当前角色无法使用工作台</h2>
            <p className="text-muted-foreground" data-workbench-forbidden-note>
              当前活动角色 <span className="font-medium text-foreground">{activeRole}</span> 不包含工作台能力（workbench.use）。
              平台会拒绝该角色下的工作台查询与操作；请切换到具有工作台能力的角色，例如 Member 或 Builder。
            </p>
            {notice && (
              <p role="status" data-shell-notice className="flex items-start gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs">
                <span className="min-w-0 flex-1 wrap-anywhere">{notice}</span>
                <Button
                  type="button"
                  className="shrink-0 border-transparent bg-transparent px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground"
                  onClick={onDismissNotice}
                >
                  关闭
                </Button>
              </p>
            )}
            <p className="text-xs text-muted-foreground">账户持有角色：{heldRoles.join('、')}。可在左轨底部切换角色。</p>
            {canAdmin && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={onAdmin}>进入管理</Button>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
