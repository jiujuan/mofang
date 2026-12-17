// Admin no-permission page: explains why the requested menu is unavailable, lists accessible menus and offers a way
// back to the workbench instead of rendering a blank content area.
import { ShieldAlert } from 'lucide-react'
import type { LocalRole } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import type { AdminMenuItem, AdminSectionId } from './admin-menu.js'
import { AdminSectionIcon } from './admin-placeholder.js'

interface NoPermissionProps {
  activeRole: LocalRole
  requested?: AdminMenuItem | undefined
  requestedLabel?: string | undefined
  menus: readonly AdminMenuItem[]
  onSelectSection(id: AdminSectionId): void
  onBack(): void
}

export function NoPermission({ activeRole, requested, requestedLabel, menus, onSelectSection, onBack }: NoPermissionProps) {
  const reason = requested
    ? `当前活动角色 ${activeRole} 不具备访问「${requested.label}」所需的能力（${requested.capability}）。`
    : requestedLabel
      ? `当前活动角色 ${activeRole} 无权访问「${requestedLabel}」，或该管理页不存在。`
      : `当前活动角色 ${activeRole} 没有可访问的管理菜单。`
  return (
    <section className="mx-auto max-w-2xl space-y-4 rounded-xl border border-border p-5" aria-labelledby="admin-no-permission-title" data-admin-no-permission>
      <header className="flex items-center gap-2">
        <ShieldAlert size={18} className="shrink-0 text-muted-foreground" aria-hidden />
        <h2 id="admin-no-permission-title" className="text-base font-semibold">无权访问该管理页</h2>
      </header>
      <p role="status" className="text-sm text-muted-foreground">{reason}</p>
      <div className="space-y-2">
        <h3 className="text-xs font-medium text-muted-foreground">当前角色可访问的管理菜单</h3>
        {menus.length > 0 ? (
          <ul className="space-y-1" aria-label="可访问的管理菜单">
            {menus.map(item => (
              <li key={item.id}>
                <Button
                  type="button"
                  className="w-full justify-start gap-2 px-2.5 py-1.5 text-left text-xs"
                  data-admin-accessible={item.id}
                  onClick={() => onSelectSection(item.id)}
                >
                  <AdminSectionIcon id={item.id} size={14} className="shrink-0 text-muted-foreground" />
                  <span className="truncate">{item.label}</span>
                </Button>
              </li>
            ))}
          </ul>
        ) : <p className="text-xs text-muted-foreground">当前角色没有可访问的管理菜单，请在左轨底部切换角色或返回工作台。</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={onBack}>返回工作台</Button>
      </div>
      <p className="text-xs text-muted-foreground">可在左轨底部切换活动角色；权限仍由平台按活动角色复核。</p>
    </section>
  )
}
