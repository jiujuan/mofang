// Workbench overview page: the default landing view with KPIs, attention todos, module health cards,
// recent-task tabs, sidebar task search/filter and a project-summary/module-detail context panel.
import { useRef, useState, type ReactNode } from 'react'
import { Info } from 'lucide-react'
import type { IdentityCapability, WorkbenchModuleKey, WorkbenchModuleTarget, WorkbenchOverviewTab } from '@mofang/contracts/public'
import { WorkbenchLayout, type WorkbenchLayoutHandle } from '../layouts/workbench-layout.js'
import {
  WorkbenchOverview, WorkbenchOverviewContext, WorkbenchSidebar, useWorkbenchFilter, useWorkbenchOverview,
} from '../features/workbench/index.js'
import { RecentTasks } from '../features/task-detail/index.js'
import { useWorkspaces } from '../features/workspaces/index.js'
import { usePlatformClient } from '../state/platform-context.js'
import { Button } from '../ui/button.js'
import { useWorkbenchStatus, WorkbenchStatus } from './workbench-status.js'

export interface OverviewPageProps {
  canAdmin: boolean
  onAdmin(): void
  roleSwitcher: ReactNode
  notice?: string | undefined
  onDismissNotice(): void
  capabilities: readonly IdentityCapability[]
  onOpenApproval(approvalId: string): void
  onOpenAdminSection(section: string): void
  onOpenWorkspace(): void
  onOpenTask(workspaceId: string, taskId: string): void
}

export function OverviewPage({
  canAdmin, onAdmin, roleSwitcher, notice, onDismissNotice, capabilities,
  onOpenApproval, onOpenAdminSection, onOpenWorkspace, onOpenTask,
}: OverviewPageProps) {
  const client = usePlatformClient()
  const status = useWorkbenchStatus()
  const spaces = useWorkspaces(status.localReady)
  const filter = useWorkbenchFilter()
  const [selectedModule, setSelectedModule] = useState<WorkbenchModuleKey>()
  const [actionError, setActionError] = useState<string>()
  const layout = useRef<WorkbenchLayoutHandle>(null)
  const workspace = status.localReady && !spaces.query.isError ? spaces.selected : undefined
  const ready = status.localReady && spaces.query.isSuccess
  const retry = () => void (status.localReady ? spaces.query.refetch() : status.connection.refetch())
  const overviewQuery = useWorkbenchOverview(filter.overviewTab, ready)
  const overviewResult = overviewQuery.data?.pages[0]
  const agentStates = status.workerReady && !status.agents.isError ? status.agentStates : []
  const agentOptions = [...new Map(agentStates.map(item => [item.agent.agent_id, { agent_id: item.agent.agent_id, label: item.agent.label }])).values()]

  function selectOverviewTab(tab: WorkbenchOverviewTab) {
    filter.setOverviewTab(tab)
    setSelectedModule(undefined)
  }

  function selectModuleCard(module: WorkbenchModuleKey) {
    setSelectedModule(module)
    layout.current?.revealContext()
  }

  function openModuleTarget(target: WorkbenchModuleTarget) {
    if (target.kind === 'admin') {
      onOpenAdminSection(target.section)
      return
    }
    if (target.tab) selectOverviewTab(target.tab)
    else setSelectedModule(undefined)
  }

  function openTaskById(taskId: string) {
    void client.getTask({ task_id: taskId })
      .then(view => onOpenTask(view.workspace_id, view.task_id))
      .catch(() => setActionError('无法打开对应任务，任务可能已删除或当前不可访问。'))
  }

  return (
    <WorkbenchLayout
      ref={layout}
      ready={ready}
      view="overview"
      workspace={workspace}
      workspaceDrawer={false}
      onWorkspaceDrawer={onOpenWorkspace}
      onCreateWorkspace={undefined}
      sidebarLabel="工作台"
      workspaceCount={undefined}
      onOverview={() => {}}
      onWorkspace={onOpenWorkspace}
      canAdmin={canAdmin}
      onAdmin={onAdmin}
      roleSwitcher={roleSwitcher}
      sidebar={
        <WorkbenchSidebar
          searchValue={filter.searchDraft}
          onSearchChange={filter.setSearchDraft}
          filter={filter.taskFilter}
          agents={agentOptions}
          onFilterChange={filter.setFilter}
          onClearFilter={filter.clearFilter}
          recent={ready && (
            <RecentTasks selectedId={undefined} search={filter.search} filter={filter.filterInput} onSelect={onOpenTask} />
          )}
        />
      }
      status={(
        <>
          {notice && <ShellNotice message={notice} onDismiss={onDismissNotice} />}
          {actionError && <ShellNotice message={actionError} onDismiss={() => setActionError(undefined)} />}
          <WorkbenchStatus status={status} workspaces={spaces.query} onRetry={retry} />
        </>
      )}
      contextTitle={selectedModule ? '模块详情' : '项目概况'}
      context={
        <WorkbenchOverviewContext
          result={overviewResult}
          selectedModule={selectedModule}
          workspaceName={workspace?.name}
          onOpenModuleTarget={openModuleTarget}
          onClearModule={() => setSelectedModule(undefined)}
        />
      }
    >
      <WorkbenchOverview
        result={overviewResult}
        isPending={overviewQuery.isPending}
        isError={overviewQuery.isError}
        onRetry={() => void overviewQuery.refetch()}
        hasNextPage={overviewQuery.hasNextPage}
        isFetchingNextPage={overviewQuery.isFetchingNextPage}
        onLoadMore={() => void overviewQuery.fetchNextPage()}
        tab={filter.overviewTab}
        onTabChange={selectOverviewTab}
        selectedModule={selectedModule}
        onSelectModule={selectModuleCard}
        capabilities={capabilities}
        onOpenTask={onOpenTask}
        onOpenTaskById={openTaskById}
        onOpenApproval={onOpenApproval}
        onOpenModuleTarget={openModuleTarget}
        onOpenWorkspace={onOpenWorkspace}
      />
    </WorkbenchLayout>
  )
}

function ShellNotice({ message, onDismiss }: { message: string; onDismiss(): void }) {
  return (
    <div role="status" data-shell-notice className="mx-4 mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs md:mx-6">
      <Info size={15} aria-hidden className="shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">{message}</p>
      <Button type="button" className="shrink-0 border-transparent bg-transparent px-2 py-1 text-xs" onClick={onDismiss}>关闭</Button>
    </div>
  )
}
