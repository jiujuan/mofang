// Application shell: reads the active identity, routes between overview, workspace and admin, and orchestrates role switches.
// The account-scoped session store sits above the keyed page subtree so drafts survive a role remount.
import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import type { LocalRole } from '@mofang/contracts/public'
import {
  AdminLayout, canAccessAdmin, canAccessAdminSection, hasCapability, pendingApprovalCount, resolveAdminView,
  roleSwitchTransition, RoleSwitchDialog, RoleSwitcher, useApprovals, useIdentity, WorkbenchUnavailable,
} from '../features/admin/index.js'
import { formatApiError } from '../lib/command-error.js'
import { createSessionStore, SessionProvider } from '../state/session-store.js'
import { Button } from '../ui/button.js'
import { MofangLogo } from '../ui/mofang-logo.js'
import { OverviewPage } from './overview-page.js'
import { WorkspacePage } from './workspace-page.js'

export interface WorkbenchShellProps {
  initialAdminSection?: string | undefined
  initialApprovalId?: string | undefined
}

type View = 'overview' | 'workspace' | 'admin'

export function WorkbenchShell({ initialAdminSection, initialApprovalId }: WorkbenchShellProps) {
  const identity = useIdentity()
  const activeIdentity = identity.identity
  const [view, setView] = useState<View>(() => initialAdminSection !== undefined ? 'admin' : 'overview')
  const [adminSection, setAdminSection] = useState<string | undefined>(initialAdminSection)
  const [selectedApprovalId, setSelectedApprovalId] = useState<string | undefined>(initialApprovalId)
  const [switchIntent, setSwitchIntent] = useState<LocalRole>()
  const [preselectedAgentId, setPreselectedAgentId] = useState<string>()
  const [initialTask, setInitialTask] = useState<{ workspaceId: string; taskId: string }>()
  const [notice, setNotice] = useState<string>()
  const canAdmin = !!activeIdentity && canAccessAdmin(activeIdentity.capabilities)
  const canReview = !!activeIdentity && hasCapability(activeIdentity.capabilities, 'approval.review')
  const approvals = useApprovals(canReview)
  const pendingApprovals = approvals.data ? pendingApprovalCount(approvals.data.items) : 0
  const workbenchAllowed = view !== 'admin' && !!activeIdentity && hasCapability(activeIdentity.capabilities, 'workbench.use')
  const resolvedAdmin = activeIdentity ? resolveAdminView(activeIdentity.capabilities, adminSection) : undefined
  const roleSwitcher = activeIdentity
    ? (
        <RoleSwitcher
          roles={activeIdentity.roles}
          activeRole={activeIdentity.active_role}
          switchingTo={identity.switchingTo}
          onRequestSwitch={requestRoleSwitch}
        />
      )
    : null
  const commonPageProps = {
    canAdmin,
    onAdmin: openAdmin,
    roleSwitcher,
    notice,
    onDismissNotice: () => setNotice(undefined),
  }

  function openAdmin() {
    if (!activeIdentity || !canAccessAdmin(activeIdentity.capabilities)) return
    setSelectedApprovalId(undefined)
    setNotice(undefined)
    setView('admin')
  }

  // Rail "工作台" always lands on the project overview.
  function openOverview() {
    setPreselectedAgentId(undefined)
    setInitialTask(undefined)
    setSelectedApprovalId(undefined)
    setView('overview')
  }

  function openWorkspace() {
    setPreselectedAgentId(undefined)
    setInitialTask(undefined)
    setSelectedApprovalId(undefined)
    setView('workspace')
  }

  function backToWorkbench() {
    setPreselectedAgentId(undefined)
    setInitialTask(undefined)
    setSelectedApprovalId(undefined)
    setView('overview')
  }

  // Deep link from the overview: open a task in its workspace (including cross-workspace rows).
  function openTaskFromOverview(workspaceId: string, taskId: string) {
    setPreselectedAgentId(undefined)
    setSelectedApprovalId(undefined)
    setInitialTask({ workspaceId, taskId })
    setView('workspace')
  }

  // "Use" in the Agent center returns to the workspace with that active agent selected for a new task.
  function useAgentInWorkbench(agentId: string) {
    setPreselectedAgentId(agentId)
    setInitialTask(undefined)
    setAdminSection(undefined)
    setSelectedApprovalId(undefined)
    setNotice(undefined)
    setView('workspace')
  }

  // Deep link from the overview attention list: select 管理 > 授权与审批 and preselect the exact approval row.
  function openApprovalInAdmin(approvalId: string) {
    if (!activeIdentity || !canAccessAdminSection(activeIdentity.capabilities, 'approvals')) return
    setPreselectedAgentId(undefined)
    setSelectedApprovalId(approvalId)
    setAdminSection('approvals')
    setNotice(undefined)
    setView('admin')
  }

  function openAdminSection(section: string) {
    if (!activeIdentity || !canAccessAdminSection(activeIdentity.capabilities, section)) return
    setPreselectedAgentId(undefined)
    setSelectedApprovalId(undefined)
    setAdminSection(section)
    setNotice(undefined)
    setView('admin')
  }

  const clearPreselectedAgent = useCallback(() => setPreselectedAgentId(undefined), [])
  const clearInitialTask = useCallback(() => setInitialTask(undefined), [])

  function selectAdminSection(id: string) {
    setSelectedApprovalId(undefined)
    setAdminSection(id)
    setNotice(undefined)
  }

  function requestRoleSwitch(role: LocalRole) {
    if (!activeIdentity || identity.switchingTo || role === activeIdentity.active_role) return
    identity.clearFailure()
    setSwitchIntent(role)
  }

  async function confirmRoleSwitch() {
    if (!switchIntent || !activeIdentity || identity.switchingTo) return
    const outcome = await identity.switchRole(switchIntent)
    const section = resolvedAdmin?.kind === 'section'
      ? resolvedAdmin.section.id
      : resolvedAdmin?.kind === 'no-permission'
        ? resolvedAdmin.requested?.id ?? adminSection
        : adminSection
    const transition = roleSwitchTransition({
      outcome,
      currentRole: activeIdentity.active_role,
      view: view === 'admin' ? 'admin' : 'workbench',
      section,
    })
    if (transition.status === 'rejected') return
    setSwitchIntent(undefined)
    if (!transition.navigation) return
    setSelectedApprovalId(undefined)
    if (transition.navigation.view === 'admin' && transition.navigation.section) {
      setView('admin')
      setAdminSection(transition.navigation.section)
      setNotice(undefined)
      return
    }
    setView('overview')
    if (transition.navigation.notice) {
      setAdminSection(undefined)
      setNotice(transition.navigation.notice)
    } else {
      setNotice(undefined)
    }
  }

  const switchDialog = switchIntent && activeIdentity
    ? (
        <RoleSwitchDialog
          target={switchIntent}
          currentRole={activeIdentity.active_role}
          busy={identity.switchingTo !== undefined}
          failure={identity.failure}
          onConfirm={() => void confirmRoleSwitch()}
          onCancel={() => {
            if (identity.switchingTo) return
            setSwitchIntent(undefined)
            identity.clearFailure()
          }}
        />
      )
    : null

  if (identity.query.isError && !activeIdentity) {
    return (
      <div className="grid h-dvh place-items-center px-6">
        <div className="w-full max-w-sm space-y-3 text-sm">
          <h1 className="text-base font-semibold">无法读取当前身份</h1>
          <p role="alert" className="text-muted-foreground wrap-anywhere">{formatApiError(identity.query.error, '无法连接本机平台。')}</p>
          <Button type="button" onClick={() => void identity.query.refetch()}>重试</Button>
        </div>
      </div>
    )
  }
  if (!activeIdentity) {
    return (
      <div className="grid h-dvh place-items-center">
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <MofangLogo size={20} />正在读取当前身份…
        </p>
      </div>
    )
  }

  // Keyed by account + role revision so a role switch clears view state without dropping drafts.
  const pageKey = `${activeIdentity.account_id}:${activeIdentity.revision}`

  return (
    <AccountSession key={activeIdentity.account_id}>
      {view === 'admin' && resolvedAdmin
        ? (
            <>
              <AdminLayout
                identity={activeIdentity}
                resolved={resolvedAdmin}
                switchingTo={identity.switchingTo}
                initialApprovalId={selectedApprovalId}
                onSelectSection={selectAdminSection}
                onBack={backToWorkbench}
                onUseAgent={useAgentInWorkbench}
                onRequestRoleSwitch={requestRoleSwitch}
                roleSwitcher={roleSwitcher}
                renderBadge={section => section === 'approvals' && pendingApprovals > 0
                  ? (
                      <span
                        data-admin-badge="approvals"
                        aria-label={`${pendingApprovals} 条待确认`}
                        className="ml-auto rounded-full bg-primary px-1.5 py-0.5 text-[10px] leading-none font-medium text-primary-foreground"
                      >
                        {pendingApprovals}
                      </span>
                    )
                  : null}
              />
              {switchDialog}
            </>
          )
        : !workbenchAllowed
          ? (
              <>
                <WorkbenchUnavailable
                  activeRole={activeIdentity.active_role}
                  heldRoles={activeIdentity.roles}
                  canAdmin={canAdmin}
                  onAdmin={openAdmin}
                  roleSwitcher={roleSwitcher}
                  notice={notice}
                  onDismissNotice={() => setNotice(undefined)}
                />
                {switchDialog}
              </>
            )
          : view === 'workspace'
            ? (
                <>
                  <WorkspacePage
                    key={`${pageKey}:workspace`}
                    {...commonPageProps}
                    preselectedAgentId={preselectedAgentId}
                    onPreselectedAgentApplied={clearPreselectedAgent}
                    onOverview={openOverview}
                    initialTask={initialTask}
                    onInitialTaskApplied={clearInitialTask}
                  />
                  {switchDialog}
                </>
              )
            : (
                <>
                  <OverviewPage
                    key={`${pageKey}:overview`}
                    {...commonPageProps}
                    capabilities={activeIdentity.capabilities}
                    onOpenApproval={openApprovalInAdmin}
                    onOpenAdminSection={openAdminSection}
                    onOpenWorkspace={openWorkspace}
                    onOpenTask={openTaskFromOverview}
                  />
                  {switchDialog}
                </>
              )}
    </AccountSession>
  )
}

// One session store per account: a role switch keeps it, switching accounts mounts a clean store.
function AccountSession({ children }: { children: ReactNode }) {
  const [store] = useState(() => createSessionStore())
  return <SessionProvider store={store}>{children}</SessionProvider>
}
