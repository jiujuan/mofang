// Workbench body: mounted under a `${account}:${revision}` key so a role switch clears view state and subscriptions
// while drafts and pending command intents stay in the account-scoped session store above this boundary.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import {
  isPreStartExecutionState, workbenchOverviewTabSchema,
  type IdentityCapability, type WorkbenchModuleKey, type WorkbenchModuleTarget, type WorkbenchOverviewTab, type Workspace,
} from '@mofang/contracts/public'
import { WorkbenchLayout, type WorkbenchLayoutHandle } from '../layouts/workbench-layout.js'
import {
  TaskFilterBar, TaskFilterChipList, WorkbenchOverview, WorkbenchOverviewContext,
  clearTaskFilterKey, hasTaskFilters, normalizeTaskFilter, toTaskFilterInput, useWorkbenchOverview,
  type TaskFilterState,
} from '../features/workbench/index.js'
import {
  useWorkspaces, WorkspaceEditor, WorkspaceSidebar, type WorkspaceEdit,
} from '../features/workspaces/index.js'
import { emptyDraft, TaskComposer, useTaskSubmission } from '../features/task-create/index.js'
import { DeliveryPanel, DocumentViewer, useTaskDocument } from '../features/deliveries/index.js'
import {
  commandForExecution, ContextSourcePanel, ExecutionSummary, failureCodeFromTurns, normalizeTaskSearch, RecentTasks,
  TaskContinueComposer, TaskConversation, TaskProgress, useContinueSubmission, useFollowOutput,
  useRetryTask, useTaskCommands, useTaskDetail, useTaskList, useTaskTimeline, WorkspaceTasks,
} from '../features/task-detail/index.js'
import { invalidateTaskLists, invalidateTaskViews } from '../state/task-cache.js'
import { usePlatformClient } from '../state/platform-context.js'
import { useSessionState } from '../state/session-store.js'
import { Button } from '../ui/button.js'
import { useWorkbenchStatus, WorkbenchStatus } from './workbench-status.js'

export interface WorkbenchProps {
  canAdmin: boolean
  onAdmin(): void
  roleSwitcher: ReactNode
  notice?: string | undefined
  onDismissNotice(): void
  preselectedAgentId?: string | undefined
  onPreselectedAgentApplied?(): void
  capabilities: readonly IdentityCapability[]
  onOpenApproval(approvalId: string): void
  onOpenAdminSection(section: string): void
}

export function Workbench({
  canAdmin, onAdmin, roleSwitcher, notice, onDismissNotice, preselectedAgentId, onPreselectedAgentApplied,
  capabilities, onOpenApproval, onOpenAdminSection,
}: WorkbenchProps) {
  const cache = useQueryClient()
  const client = usePlatformClient()
  const status = useWorkbenchStatus()
  const spaces = useWorkspaces(status.localReady)
  const [editor, setEditor] = useState<WorkspaceEdit | null>(null)
  const [workspaceDrawer, setWorkspaceDrawer] = useState(false)
  const [selectedTasks, setSelectedTasks] = useState<Partial<Record<string, string>>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [workspacesCollapsed, setWorkspacesCollapsed] = useState(false)
  const [openDocument, setOpenDocument] = useState<{ taskId: string; artifactId: string }>()
  const [searchDraft, setSearchDraft] = useState('')
  const [search, setSearch] = useState<string | undefined>(undefined)
  // Stored in the account-scoped session store above Workbench so filters survive task navigation and admin/role remounts.
  const [storedFilter, setStoredFilter] = useSessionState<TaskFilterState>('workbench:task-filters', {})
  const [storedOverviewTab, setStoredOverviewTab] = useSessionState<string>('workbench:overview-tab', 'all')
  const [selectedModule, setSelectedModule] = useState<WorkbenchModuleKey>()
  const [actionError, setActionError] = useState<string>()
  const taskFilter = useMemo(() => normalizeTaskFilter(storedFilter), [storedFilter])
  const filterInput = useMemo(() => toTaskFilterInput(taskFilter), [taskFilter])
  const filterActive = hasTaskFilters(taskFilter)
  const overviewTab = workbenchOverviewTabSchema.safeParse(storedOverviewTab).data ?? 'all'
  const navigation = useRef(0)
  const layout = useRef<WorkbenchLayoutHandle>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const workspace = status.localReady && !spaces.query.isError ? spaces.selected : undefined
  const workspaceId = workspace?.workspace_id
  const ready = status.localReady && spaces.query.isSuccess
  const retry = () => void (status.localReady ? spaces.query.refetch() : status.connection.refetch())
  const selectedTask = workspaceId ? selectedTasks[workspaceId] : undefined
  const list = useTaskList(workspaceId)
  const overviewQuery = useWorkbenchOverview(overviewTab, ready && !selectedTask)
  const overviewResult = overviewQuery.data?.pages[0]
  const detail = useTaskDetail(workspaceId, selectedTask)
  const commands = useTaskCommands()
  const retryTasks = useRetryTask()
  const refreshCatalog = () => void status.refreshCatalog()
  const submission = useTaskSubmission((space, task, originalNavigation) => {
    void invalidateTaskLists(cache, space)
    setExpanded(previous => ({ ...previous, [space]: true }))
    if (originalNavigation === navigation.current) setSelectedTasks(previous => ({ ...previous, [space]: task }))
  }, refreshCatalog)
  const draft = (workspaceId ? submission.drafts[workspaceId] : undefined) ?? emptyDraft
  const task = detail.task
  const timeline = useTaskTimeline(task)
  const failureCode = failureCodeFromTurns(timeline.data?.turns, task?.diagnostic_id)
  // Fall back to the list cache so the middle header keeps the title while the task view is loading.
  const taskTitle = task?.goal ?? (selectedTask
    ? list.data?.pages.flatMap(page => page.items).find(item => item.task_id === selectedTask)?.goal
    : undefined)
  const document = useTaskDocument(task?.task_id)
  const rawCommand = task ? commands.states[task.task_id] : undefined
  // Command feedback belongs to the execution that produced it; an old turn's stop notice never carries into a new turn.
  const command = commandForExecution(rawCommand, task?.execution_id)
  const agentStates = status.workerReady && !status.agents.isError ? status.agentStates : []
  const agentOptions = [...new Map(agentStates.map(item => [item.agent.agent_id, { agent_id: item.agent.agent_id, label: item.agent.label }])).values()]
  const continueSubmission = useContinueSubmission(taskId => {
    void invalidateTaskViews(cache, { taskId, workspaceId })
  })
  const openArtifactId = openDocument?.taskId === task?.task_id ? openDocument?.artifactId : undefined
  const activeMarkdown = document.markdown && openArtifactId === document.markdown.artifact.artifact_id
    ? document.markdown : undefined
  const latestTurnNo = timeline.data?.turns.at(-1)?.turn_no ?? task?.turn_no ?? 1
  useFollowOutput({
    containerRef: historyRef,
    resetKey: `${task?.task_id ?? ''}:${latestTurnNo}`,
    contentKey: `${detail.events.length}:${document.preview.data?.text?.length ?? 0}`,
  })

  // Only a real selection change clears previews; remounting already resets every workbench-local state.
  const previousTaskId = useRef(task?.task_id)
  useEffect(() => {
    const currentTaskId = task?.task_id
    if (previousTaskId.current === currentTaskId) return
    previousTaskId.current = currentTaskId
    setOpenDocument(undefined)
  }, [task?.task_id])

  // Debounce the raw input so each keystroke does not dispatch a list query; invalid input keeps
  // the previous result instead of turning the list into a failed request.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(normalizeTaskSearch(searchDraft)), 250)
    return () => clearTimeout(timer)
  }, [searchDraft])

  // Agent center "use" hands over an active agent id: open a fresh task with that agent preselected.
  const appliedPreselect = useRef<string | undefined>(undefined)
  const preselectedAgentAvailable = preselectedAgentId !== undefined &&
    agentStates.some(item => item.agent.agent_id === preselectedAgentId)
  useEffect(() => {
    if (!preselectedAgentId || !workspaceId) return
    if (!preselectedAgentAvailable) {
      if (status.workerReady && status.agents.isSuccess) onPreselectedAgentApplied?.()
      return
    }
    const key = `${workspaceId}:${preselectedAgentId}`
    if (appliedPreselect.current === key) return
    appliedPreselect.current = key
    navigation.current++
    setExpanded(previous => ({ ...previous, [workspaceId]: true }))
    setWorkspaceDrawer(false)
    setSelectedTasks(previous => ({ ...previous, [workspaceId]: undefined }))
    submission.edit(workspaceId, { agent: preselectedAgentId, provider: '', binding: '', version: '', effort: '' })
    requestAnimationFrame(() => input.current?.focus())
    onPreselectedAgentApplied?.()
  }, [
    preselectedAgentId, workspaceId, preselectedAgentAvailable, status.workerReady, status.agents.isSuccess,
    submission, onPreselectedAgentApplied,
  ])

  function isExpanded(id: string) {
    // Searching or filtering temporarily opens every group so a hit in a collapsed space stays visible.
    return search || filterActive ? true : expanded[id] ?? id === workspaceId
  }

  function switchWorkspace(id: string) {
    setExpanded(previous => ({
      ...previous,
      ...(workspaceId && workspaceId !== id ? { [workspaceId]: previous[workspaceId] ?? true } : {}),
      [id]: true,
    }))
    navigation.current++
    spaces.select(id)
    setSelectedModule(undefined)
    setWorkspaceDrawer(false)
  }

  function selectWorkspace(id: string) {
    if (id === workspaceId) {
      // Clicking the active workspace row while viewing a task returns to its project overview.
      if (selectedTask) {
        navigation.current++
        setSelectedTasks(previous => ({ ...previous, [id]: undefined }))
        setSelectedModule(undefined)
        setExpanded(previous => ({ ...previous, [id]: true }))
      } else {
        setExpanded(previous => ({ ...previous, [id]: !(previous[id] ?? true) }))
      }
      return
    }
    switchWorkspace(id)
  }

  function selectTaskIn(target: string, id: string) {
    if (target !== workspaceId) switchWorkspace(target)
    else {
      navigation.current++
      setWorkspaceDrawer(false)
    }
    setSelectedModule(undefined)
    setActionError(undefined)
    setSelectedTasks(previous => ({ ...previous, [target]: id }))
  }

  function openTaskById(taskId: string) {
    void client.getTask({ task_id: taskId })
      .then(view => selectTaskIn(view.workspace_id, view.task_id))
      .catch(() => setActionError('无法打开对应任务，任务可能已删除或当前不可访问。'))
  }

  function selectOverviewTab(tab: WorkbenchOverviewTab) {
    setStoredOverviewTab(tab)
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

  function startNewTask(id: string) {
    if (id === workspaceId) {
      setExpanded(previous => ({ ...previous, [id]: true }))
      navigation.current++
      setSelectedTasks(previous => ({ ...previous, [id]: undefined }))
      setWorkspaceDrawer(false)
    } else {
      switchWorkspace(id)
      setSelectedTasks(previous => ({ ...previous, [id]: undefined }))
    }
    setSelectedModule(undefined)
    requestAnimationFrame(() => input.current?.focus())
  }

  async function recordWorkspace(saved: Workspace, created: boolean) {
    await spaces.accept(saved, created)
    if (created) {
      setWorkspacesCollapsed(false)
      setExpanded(previous => ({
        ...previous,
        ...(workspaceId ? { [workspaceId]: previous[workspaceId] ?? true } : {}),
        [saved.workspace_id]: true,
      }))
      navigation.current++
      setWorkspaceDrawer(false)
    }
  }

  return (
    <>
      <WorkbenchLayout
        ref={layout}
        ready={ready}
        workspace={workspace}
        taskTitle={taskTitle}
        workspaceDrawer={workspaceDrawer}
        onWorkspaceDrawer={setWorkspaceDrawer}
        onCreateWorkspace={ready ? () => setEditor({ kind: 'create' }) : undefined}
        workspacesCollapsed={workspacesCollapsed}
        onToggleWorkspaces={() => setWorkspacesCollapsed(value => !value)}
        workspaceCount={ready ? spaces.query.data?.length : undefined}
        canAdmin={canAdmin}
        onAdmin={onAdmin}
        roleSwitcher={roleSwitcher}
        sidebar={
          <WorkspaceSidebar
            workspaces={ready ? spaces.query.data ?? [] : undefined}
            refreshing={spaces.query.isFetching}
            selected={workspace}
            expanded={isExpanded}
            workspacesCollapsed={workspacesCollapsed}
            onSelect={selectWorkspace}
            onRename={item => setEditor({ kind: 'rename', workspace: item })}
            onNewTask={startNewTask}
            tasks={id => (
              <WorkspaceTasks
                workspaceId={id}
                selectedId={id === workspaceId ? selectedTasks[id] : undefined}
                query={search}
                filter={filterInput}
                onSelect={taskId => selectTaskIn(id, taskId)}
              />
            )}
            recent={ready && (
              <RecentTasks selectedId={selectedTask} search={search} filter={filterInput} onSelect={selectTaskIn} />
            )}
            searchValue={searchDraft}
            onSearchChange={setSearchDraft}
            searchTrailing={<TaskFilterBar filter={taskFilter} agents={agentOptions} onChange={next => setStoredFilter(normalizeTaskFilter(next))} />}
            filterChips={<TaskFilterChipList filter={taskFilter} agents={agentOptions} onClear={key => setStoredFilter(clearTaskFilterKey(taskFilter, key))} />}
          />
        }
        status={(
          <>
            {notice && <ShellNotice message={notice} onDismiss={onDismissNotice} />}
            {actionError && <ShellNotice message={actionError} onDismiss={() => setActionError(undefined)} />}
            <WorkbenchStatus status={status} workspaces={spaces.query} onRetry={retry} />
          </>
        )}
        composer={selectedTask && workspaceId
          ? task && (
              <TaskContinueComposer
                key={task.task_id}
                workspaceId={workspaceId}
                task={task}
                agents={agentStates}
                continueSubmission={continueSubmission}
                commands={commands}
              />
            )
          : (
              <TaskComposer
                inputRef={input}
                workspace={workspace}
                draft={draft}
                agents={agentStates}
                refreshing={status.connection.isFetching || status.agents.isFetching || status.runtime.isFetching || status.summarizing}
                submission={workspaceId ? submission.submissions[workspaceId] : undefined}
                onChange={patch => { if (workspaceId) submission.edit(workspaceId, patch) }}
                onSubmit={data => submission.submit(data, draft.revision, navigation.current)}
                onReconcile={() => { if (workspaceId) submission.reconcile(workspaceId) }}
                onRefresh={refreshCatalog}
              />
            )}
        contextTitle={activeMarkdown ? '文档内容' : selectedTask ? '任务详情' : selectedModule ? '模块详情' : '项目概况'}
        documentOpen={!!activeMarkdown}
        context={activeMarkdown && task
          ? (
              <div className="workbench-context-scroll min-h-0 flex-1 overflow-auto p-4">
                <DocumentViewer markdown={activeMarkdown} document={document} onBack={() => setOpenDocument(undefined)} />
              </div>
            )
          : !selectedTask
            ? (
                <WorkbenchOverviewContext
                  result={overviewResult}
                  selectedModule={selectedModule}
                  workspaceName={workspace?.name}
                  onOpenModuleTarget={openModuleTarget}
                  onClearModule={() => setSelectedModule(undefined)}
                />
              )
            : (
              <div className="workbench-context-scroll min-h-0 flex-1 space-y-3 overflow-auto p-4">
                <ExecutionSummary task={task} failureCode={failureCode}>
                  {task && (
                    <div className="space-y-2">
                      {command?.message && <p role="alert">{command.message}</p>}
                      {command?.pending
                        ? <Button type="button" className="px-2 py-1 text-xs" onClick={() => commands.run(task, 'reconcile')}>核对停止请求</Button>
                        : task.allowed_actions.includes('cancel') && <Button type="button" className="px-2 py-1 text-xs" disabled={command?.busy}
                            onClick={() => commands.run(task, 'stop')}>{isPreStartExecutionState(task.execution_state) ? '取消排队' : '请求停止'}</Button>}
                      {task.allowed_actions.includes('inspect') && <Button type="button" className="px-2 py-1 text-xs" disabled={command?.busy}
                        onClick={() => commands.run(task, 'inspect')}>核查执行</Button>}
                      {command?.busy && <p role="status">正在联系平台…</p>}
                    </div>
                  )}
                </ExecutionSummary>
                <TaskProgress detail={detail} />
                <ContextSourcePanel detail={detail} />
                {task
                  ? <DeliveryPanel key={task.task_id} task={task} />
                  : <section className="space-y-2 rounded-lg border border-border p-3">
                      <h3 className="text-sm font-semibold">交付物</h3>
                      <p className="text-xs text-muted-foreground">请选择任务以查看交付物。</p>
                    </section>}
              </div>
            )
        }
        historyRef={historyRef}
      >
        {ready && (selectedTask && workspaceId
          ? (
              <TaskConversation
                detail={detail}
                document={document}
                openArtifactId={openArtifactId}
                retry={retryTasks}
                onOpenDocument={artifactId => {
                  if (!task) return
                  setOpenDocument({ taskId: task.task_id, artifactId })
                  layout.current?.revealContext()
                }}
              />
            )
          : (
              <WorkbenchOverview
                result={overviewResult}
                isPending={overviewQuery.isPending}
                isError={overviewQuery.isError}
                onRetry={() => void overviewQuery.refetch()}
                hasNextPage={overviewQuery.hasNextPage}
                isFetchingNextPage={overviewQuery.isFetchingNextPage}
                onLoadMore={() => void overviewQuery.fetchNextPage()}
                tab={overviewTab}
                onTabChange={selectOverviewTab}
                selectedModule={selectedModule}
                onSelectModule={selectModuleCard}
                capabilities={capabilities}
                onOpenTask={selectTaskIn}
                onOpenTaskById={openTaskById}
                onOpenApproval={onOpenApproval}
                onOpenModuleTarget={openModuleTarget}
              />
            ))}
      </WorkbenchLayout>
      {editor && (
        <WorkspaceEditor
          edit={editor}
          refresh={spaces.refresh}
          existingNames={spaces.query.data?.map(item => item.name) ?? []}
          onClose={() => setEditor(null)}
          onAccepted={recordWorkspace}
          onSaved={async (saved, created) => {
            await recordWorkspace(saved, created)
            setEditor(null)
          }}
        />
      )}
    </>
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
