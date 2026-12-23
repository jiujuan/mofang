// Admin shell layout: shared rail | admin sidebar | content area, with breadcrumb, active-role chip, narrow drawer and
// a render error boundary around the page body.
import { Component, useId, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, Menu, UserRound, X } from 'lucide-react'
import type { IdentityCurrent, LocalRole } from '@mofang/contracts/public'
import { cn } from '../../lib/utils.js'
import { AppRail } from '../../layouts/app-rail.js'
import { Button } from '../../ui/button.js'
import { Modal } from '../../ui/modal.js'
import { canAccessAdmin, type AdminSectionId, type AdminViewResolution } from './admin-menu.js'
import { AdminPlaceholder, AdminSectionIcon } from './admin-placeholder.js'
import { ApprovalsPage } from './approvals/index.js'
import { AuditPage } from './audit/index.js'
import { AgentsPage } from './agents/index.js'
import { RuntimePage } from './runtime/index.js'
import { NoPermission } from './no-permission.js'
import { RolesAndPermissions } from './roles-and-permissions.js'

const adminCompactMedia = '(max-width: 768px)'

function useCompactAdmin() {
  return useSyncExternalStore(
    callback => {
      const media = window.matchMedia(adminCompactMedia)
      media.addEventListener('change', callback)
      return () => media.removeEventListener('change', callback)
    },
    () => window.matchMedia(adminCompactMedia).matches,
    () => false,
  )
}

interface AdminLayoutProps {
  identity: IdentityCurrent
  resolved: AdminViewResolution
  switchingTo: LocalRole | undefined
  initialApprovalId?: string | undefined
  onSelectSection(id: AdminSectionId): void
  onBack(): void
  onUseAgent(agentId: string): void
  onRequestRoleSwitch(role: LocalRole): void
  roleSwitcher: ReactNode
  renderBadge?: ((section: AdminSectionId) => ReactNode) | undefined
}

export function AdminLayout({
  identity, resolved, switchingTo, initialApprovalId, onSelectSection, onBack, onUseAgent, onRequestRoleSwitch, roleSwitcher, renderBadge,
}: AdminLayoutProps) {
  const compact = useCompactAdmin()
  const [drawer, setDrawer] = useState(false)
  const sidebarTitleId = useId()
  const canAdmin = canAccessAdmin(identity.capabilities)

  // 离开紧凑布局时收起抽屉：在渲染期间对照上一次的布局来调整，避免 effect 里的第二次渲染。
  const [wasCompact, setWasCompact] = useState(compact)
  if (wasCompact !== compact) {
    setWasCompact(compact)
    if (!compact) setDrawer(false)
  }

  const currentLabel = resolved.kind === 'section'
    ? resolved.section.label
    : resolved.kind === 'no-permission'
      ? resolved.requested?.label ?? resolved.requestedLabel ?? '无权限'
      : '管理'

  let content: ReactNode
  let contentKey: string
  if (resolved.kind === 'section') {
    contentKey = resolved.section.id === 'approvals'
      ? `approvals:${initialApprovalId ?? ''}`
      : resolved.section.id
    if (resolved.section.id === 'roles') {
      content = <RolesAndPermissions identity={identity} switchingTo={switchingTo} onRequestRoleSwitch={onRequestRoleSwitch} />
    } else if (resolved.section.id === 'approvals') {
      content = <ApprovalsPage initialApprovalId={initialApprovalId} />
    } else if (resolved.section.id === 'audit') {
      content = <AuditPage />
    } else if (resolved.section.id === 'agents') {
      content = <AgentsPage capabilities={identity.capabilities} onUseAgent={onUseAgent} />
    } else if (resolved.section.id === 'runtime') {
      content = <RuntimePage capabilities={identity.capabilities} />
    } else {
      content = <AdminPlaceholder item={resolved.section} />
    }
  } else if (resolved.kind === 'no-permission') {
    contentKey = `denied:${resolved.requested?.id ?? resolved.requestedLabel ?? ''}`
    content = (
      <NoPermission
        activeRole={identity.active_role}
        requested={resolved.requested}
        requestedLabel={resolved.requestedLabel}
        menus={resolved.menus}
        onSelectSection={onSelectSection}
        onBack={onBack}
      />
    )
  } else {
    contentKey = 'no-admin'
    content = (
      <NoPermission
        activeRole={identity.active_role}
        menus={resolved.menus}
        onSelectSection={onSelectSection}
        onBack={onBack}
      />
    )
  }

  function sidebarPanel(inDrawer: boolean) {
    return (
      <>
        <header className="workbench-header workbench-sidebar-header px-3">
          <h2 id={sidebarTitleId} className="min-w-0 flex-1 text-sm font-semibold">管理</h2>
          <Button
            type="button"
            className="shrink-0 border-transparent bg-transparent px-2 py-1 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
            onClick={onBack}
          >
            <ArrowLeft size={14} aria-hidden />返回工作台
          </Button>
          {inDrawer && (
            <Button
              type="button"
              className="size-7 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground"
              aria-label="关闭管理菜单"
              title="关闭管理菜单"
              data-initial-focus
              onClick={() => setDrawer(false)}
            >
              <X size={16} aria-hidden />
            </Button>
          )}
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          <nav aria-label="管理导航">
            <ul className="space-y-0.5">
              {resolved.menus.map(item => {
                const selected = resolved.kind === 'section' && resolved.section.id === item.id
                return (
                  <li key={item.id}>
                    <Button
                      type="button"
                      data-admin-section={item.id}
                      aria-current={selected ? 'page' : undefined}
                      className={cn(
                        'w-full min-w-0 justify-start gap-2 border-transparent bg-transparent px-2 py-1.5 text-left text-[13px]',
                        selected ? 'bg-selected text-primary hover:bg-selected' : 'hover:bg-hover',
                      )}
                      onClick={() => {
                        onSelectSection(item.id)
                        setDrawer(false)
                      }}
                    >
                      <AdminSectionIcon id={item.id} size={16} className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {renderBadge?.(item.id)}
                    </Button>
                  </li>
                )
              })}
            </ul>
          </nav>
        </div>
        <div className="border-t border-border p-3 text-xs text-muted-foreground">
          <p>当前角色 <span className="font-medium text-foreground" data-sidebar-active-role>{identity.active_role}</span></p>
          <p className="mt-1">可在左轨底部切换角色。</p>
        </div>
      </>
    )
  }

  return (
    <div className="admin-shell" data-admin-sidebar-compact={compact}>
      <AppRail mode="admin" canAdmin={canAdmin} onAdmin={() => {}} onWorkbench={onBack} roleSwitcher={roleSwitcher} />
      {!compact && (
        <aside id="admin-sidebar-panel" className="admin-sidebar" aria-labelledby={sidebarTitleId}>
          {sidebarPanel(false)}
        </aside>
      )}
      <main className="admin-content">
        <header className="workbench-header px-3 sm:px-5">
          {compact && (
            <Button
              type="button"
              className="size-8 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground"
              aria-haspopup="dialog"
              aria-label="打开管理菜单"
              title="打开管理菜单"
              onClick={() => setDrawer(true)}
            >
              <Menu size={16} aria-hidden />
            </Button>
          )}
          <h1 className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold" title={`管理 / ${currentLabel}`}>
            <span className="shrink-0 text-muted-foreground">管理</span>
            <span className="shrink-0 text-muted-foreground" aria-hidden>/</span>
            <span className="min-w-0 truncate" data-admin-current>{currentLabel}</span>
          </h1>
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground"
            title={`当前活动角色：${identity.active_role}`}
            data-active-role-chip
          >
            <UserRound size={12} aria-hidden />{identity.active_role}
          </span>
        </header>
        <div className="admin-content-scroll">
          <AdminContentBoundary key={contentKey} onBack={onBack}>{content}</AdminContentBoundary>
        </div>
      </main>
      {compact && drawer && (
        <Modal labelId={sidebarTitleId} className="workbench-drawer admin-sidebar-drawer" onClose={() => setDrawer(false)}>
          {sidebarPanel(true)}
        </Modal>
      )}
    </div>
  )
}

interface AdminContentBoundaryProps {
  children: ReactNode
  onBack(): void
}

interface AdminContentBoundaryState {
  failed: boolean
}

// Keeps the shell usable when a future admin page throws during render.
class AdminContentBoundary extends Component<AdminContentBoundaryProps, AdminContentBoundaryState> {
  override state: AdminContentBoundaryState = { failed: false }

  static getDerivedStateFromError(): AdminContentBoundaryState {
    return { failed: true }
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <section role="alert" className="mx-auto max-w-2xl space-y-3 rounded-xl border border-border p-5 text-sm" data-admin-error-boundary>
        <h2 className="text-base font-semibold">管理页面暂时无法显示</h2>
        <p className="text-muted-foreground">页面渲染出现异常，已保留当前角色与导航。可以重试或返回工作台。</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => this.setState({ failed: false })}>重试</Button>
          <Button type="button" onClick={this.props.onBack}>返回工作台</Button>
        </div>
      </section>
    )
  }
}
