import { useEffect, useRef, useState } from 'react'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import type { HostFiles, PlatformClient } from '@mofang/client'
import type { LocalRole } from '@mofang/contracts/public'
import { WorkbenchLayout } from '../layouts/workbench-layout.js'
import { TaskCanvas } from '../features/workbench/task-canvas.js'
import { useWorkspaces } from '../features/workspaces/use-workspaces.js'
import { WorkspaceEditor } from '../features/workspaces/workspace-editor.js'
import type { WorkspaceEdit } from '../features/workspaces/workspace-editor.js'
import { WorkspaceSidebar } from '../features/workspaces/workspace-sidebar.js'
import { TaskComposer } from '../features/task-create/task-composer.js'
import { emptyDraft } from '../features/task-create/task-intent.js'
import { useTaskSubmission } from '../features/task-create/use-task-submission.js'
import { DeliveryPanel } from '../features/deliveries/delivery-panel.js'
import { DocumentViewer } from '../features/deliveries/document-viewer.js'
import { useTaskDocument } from '../features/deliveries/use-task-document.js'
import { ExecutionSummary, TaskProgress } from '../features/task-detail/task-details.js'
import { ContextSourcePanel } from '../features/task-detail/context-source-panel.js'
import { TaskConversation } from '../features/task-detail/task-conversation.js'
import { TaskContinueComposer } from '../features/task-detail/task-continue-composer.js'
import { WorkspaceTasks } from '../features/task-detail/task-list.js'
import { RecentTasks } from '../features/task-detail/recent-tasks.js'
import { useTaskCommands } from '../features/task-detail/use-task-commands.js'
import { useContinueSubmission } from '../features/task-detail/use-continue-submission.js'
import { useRetryTask } from '../features/task-detail/use-retry-task.js'
import { invalidateTaskLists, invalidateTaskViews } from '../lib/task-cache.js'
import { commandForExecution, failureCodeFromTurns } from '../features/task-detail/task-progress.js'
import { useTaskDetail, useTaskList } from '../features/task-detail/use-tasks.js'
import { useTaskTimeline } from '../features/task-detail/use-task-timeline.js'
import { normalizeTaskSearch } from '../features/task-detail/task-search.js'
import { AdminLayout } from '../features/admin/admin-layout.js'
import { canAccessAdmin, hasCapability, resolveAdminView } from '../features/admin/admin-menu.js'
import { roleSwitchTransition } from '../features/admin/role-switch.js'
import { RoleSwitchDialog, RoleSwitcher } from '../features/admin/role-switcher.js'
import { useIdentity } from '../features/admin/use-identity.js'
import { WorkbenchUnavailable } from '../features/admin/workbench-unavailable.js'
import { formatApiError } from '../lib/command-error.js'
import { Button } from '../ui/button.js'
import { MofangLogo } from '../ui/mofang-logo.js'
import { useWorkbenchStatus, WorkbenchStatus } from './workbench-status.js'

interface AppProps { client: PlatformClient; files: HostFiles; initialAdminSection?: string | undefined }

export function App({ client, files, initialAdminSection }: AppProps) {
  const [queries] = useState(() => new QueryClient())
  return (
    <QueryClientProvider client={queries}>
      <Workbench client={client} files={files} initialAdminSection={initialAdminSection} />
    </QueryClientProvider>
  )
}

function Workbench({ client, files, initialAdminSection }: AppProps) {
  const cache = useQueryClient()
  const identity = useIdentity(client)
  const activeIdentity = identity.identity
  const [view, setView] = useState<'workbench' | 'admin'>(() => initialAdminSection !== undefined ? 'admin' : 'workbench')
  const [adminSection, setAdminSection] = useState<string | undefined>(initialAdminSection)
  const [switchIntent, setSwitchIntent] = useState<LocalRole>()
  const [notice, setNotice] = useState<string>()
  const canAdmin = !!activeIdentity && canAccessAdmin(activeIdentity.capabilities)
  const workbenchAllowed = view === 'workbench' && !!activeIdentity && hasCapability(activeIdentity.capabilities, 'workbench.use')
  const status = useWorkbenchStatus(client, workbenchAllowed)
  const spaces = useWorkspaces(client, workbenchAllowed && status.localReady)
  const [editor, setEditor] = useState<WorkspaceEdit | null>(null)
  const [workspaceDrawer, setWorkspaceDrawer] = useState(false)
  const [selectedTasks, setSelectedTasks] = useState<Partial<Record<string, string>>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [workspacesCollapsed, setWorkspacesCollapsed] = useState(false)
  const [openDocument, setOpenDocument] = useState<{ taskId: string; artifactId: string }>()
  const [revealContext, setRevealContext] = useState(0)
  const [searchDraft, setSearchDraft] = useState('')
  const [search, setSearch] = useState<string | undefined>(undefined)
  const navigation = useRef(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const workspace = workbenchAllowed && status.localReady && !spaces.query.isError ? spaces.selected : undefined
  const workspaceId = workspace?.workspace_id
  const ready = workbenchAllowed && status.localReady && spaces.query.isSuccess
  const retry = () => void (status.localReady ? spaces.query.refetch() : status.connection.refetch())
  const selectedTask = workspaceId ? selectedTasks[workspaceId] : undefined
  const list = useTaskList(client, workspaceId, undefined, workbenchAllowed)
  const detail = useTaskDetail(client, workspaceId, selectedTask, workbenchAllowed)
  const commands = useTaskCommands(client)
  const retryTasks = useRetryTask(client)
  const refreshCatalog = () => void status.refreshCatalog()
  const submission = useTaskSubmission(client, (space, task, originalNavigation) => {
    void invalidateTaskLists(cache, space)
    setExpanded(previous => ({ ...previous, [space]: true }))
    if (originalNavigation === navigation.current) setSelectedTasks(previous => ({ ...previous, [space]: task }))
  }, refreshCatalog)
  const draft = (workspaceId ? submission.drafts[workspaceId] : undefined) ?? emptyDraft
  const task = detail.task
  const timeline = useTaskTimeline(client, task, workbenchAllowed)
  const failureCode = failureCodeFromTurns(timeline.data?.turns, task?.diagnostic_id)
  // Fall back to the list cache so the middle header keeps the title while the task view is loading.
  const taskTitle = task?.goal ?? (selectedTask
    ? list.data?.pages.flatMap(page => page.items).find(item => item.task_id === selectedTask)?.goal
    : undefined)
  const document = useTaskDocument(client, files, task?.task_id, workbenchAllowed)
  const rawCommand = task ? commands.states[task.task_id] : undefined
  // Command feedback belongs to the execution that produced it; an old turn's stop notice never carries into a new turn.
  const command = commandForExecution(rawCommand, task?.execution_id)
  const agentStates = status.workerReady && !status.agents.isError ? status.agentStates : []
  const continueSubmission = useContinueSubmission(client, taskId => {
    void invalidateTaskViews(cache, { taskId, workspaceId })
  })
  const openArtifactId = openDocument?.taskId === task?.task_id ? openDocument?.artifactId : undefined
  const activeMarkdown = document.markdown && openArtifactId === document.markdown.artifact.artifact_id
    ? document.markdown : undefined

  // Pausing task queries in the admin view also drops the derived task; only a real selection change clears previews.
  const previousTaskId = useRef(task?.task_id)
  useEffect(() => {
    if (!workbenchAllowed) return
    const currentTaskId = task?.task_id
    if (previousTaskId.current === currentTaskId) return
    previousTaskId.current = currentTaskId
    setOpenDocument(undefined)
  }, [task?.task_id, workbenchAllowed])

  // Debounce the raw input so each keystroke does not dispatch a list query; invalid input keeps
  // the previous result instead of turning the list into a failed request.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(normalizeTaskSearch(searchDraft)), 250)
    return () => clearTimeout(timer)
  }, [searchDraft])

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

  function isExpanded(id: string) {
    // Searching temporarily opens every group so a hit in a collapsed space stays visible.
    return search ? true : expanded[id] ?? id === workspaceId
  }

  function switchWorkspace(id: string) {
    setExpanded(previous => ({
      ...previous,
      ...(workspaceId && workspaceId !== id ? { [workspaceId]: previous[workspaceId] ?? true } : {}),
      [id]: true,
    }))
    navigation.current++
    spaces.select(id)
    setWorkspaceDrawer(false)
  }

  function selectWorkspace(id: string) {
    if (id === workspaceId) {
      setExpanded(previous => ({ ...previous, [id]: !(previous[id] ?? true) }))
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
    setSelectedTasks(previous => ({ ...previous, [target]: id }))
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
    requestAnimationFrame(() => input.current?.focus())
  }

  function openAdmin() {
    if (!activeIdentity || !canAccessAdmin(activeIdentity.capabilities)) return
    setNotice(undefined)
    setView('admin')
  }

  function backToWorkbench() {
    setView('workbench')
  }

  function selectAdminSection(id: string) {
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
      view,
      section,
    })
    if (transition.status === 'rejected') return
    setSwitchIntent(undefined)
    if (transition.clearOpenDocument) setOpenDocument(undefined)
    if (!transition.navigation) return
    if (transition.navigation.view === 'admin' && transition.navigation.section) {
      setView('admin')
      setAdminSection(transition.navigation.section)
      setNotice(undefined)
      return
    }
    setView('workbench')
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

  if (view === 'admin' && resolvedAdmin) {
    return (
      <>
        <AdminLayout
          identity={activeIdentity}
          resolved={resolvedAdmin}
          switchingTo={identity.switchingTo}
          onSelectSection={selectAdminSection}
          onBack={backToWorkbench}
          onRequestRoleSwitch={requestRoleSwitch}
          roleSwitcher={roleSwitcher}
        />
        {switchDialog}
      </>
    )
  }

  if (!workbenchAllowed) {
    return (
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
  }

  return (
    <>
      <WorkbenchLayout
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
        onAdmin={openAdmin}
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
                client={client}
                workspaceId={id}
                selectedId={id === workspaceId ? selectedTasks[id] : undefined}
                query={search}
                onSelect={taskId => selectTaskIn(id, taskId)}
              />
            )}
            recent={ready && (
              <RecentTasks client={client} selectedId={selectedTask} search={search} onSelect={selectTaskIn} />
            )}
            searchValue={searchDraft}
            onSearchChange={setSearchDraft}
          />
        }
        status={(
          <>
            {notice && <ShellNotice message={notice} onDismiss={() => setNotice(undefined)} />}
            <WorkbenchStatus status={status} workspaces={spaces.query} onRetry={retry} />
          </>
        )}
        composer={selectedTask && workspaceId
          ? task && (
              <TaskContinueComposer
                key={task.task_id}
                files={files}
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
                files={files}
                refreshing={status.connection.isFetching || status.agents.isFetching || status.runtime.isFetching || status.summarizing}
                submission={workspaceId ? submission.submissions[workspaceId] : undefined}
                onChange={patch => { if (workspaceId) submission.edit(workspaceId, patch) }}
                onSubmit={data => submission.submit(data, draft.revision, navigation.current)}
                onReconcile={() => { if (workspaceId) submission.reconcile(workspaceId) }}
                onRefresh={refreshCatalog}
              />
            )}
        contextTitle={activeMarkdown ? '文档内容' : '任务详情'}
        documentOpen={!!activeMarkdown}
        revealContextSignal={revealContext}
        context={activeMarkdown && task
          ? (
              <div className="workbench-context-scroll min-h-0 flex-1 overflow-auto p-4">
                <DocumentViewer markdown={activeMarkdown} document={document} onBack={() => setOpenDocument(undefined)} />
              </div>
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
                            onClick={() => commands.run(task, 'stop')}>{['Queued', 'Preparing'].includes(task.execution_state) ? '取消排队' : '请求停止'}</Button>}
                      {task.allowed_actions.includes('inspect') && <Button type="button" className="px-2 py-1 text-xs" disabled={command?.busy}
                        onClick={() => commands.run(task, 'inspect')}>核查执行</Button>}
                      {command?.busy && <p role="status">正在联系平台…</p>}
                    </div>
                  )}
                </ExecutionSummary>
                <TaskProgress client={client} detail={detail} />
                <ContextSourcePanel client={client} detail={detail} />
                {task
                  ? <DeliveryPanel key={task.task_id} client={client} files={files} task={task} />
                  : <section className="space-y-2 rounded-lg border border-border p-3">
                      <h3 className="text-sm font-semibold">交付物</h3>
                      <p className="text-xs text-muted-foreground">请选择任务以查看交付物。</p>
                    </section>}
              </div>
            )
        }
      >
        {ready && (selectedTask && workspaceId
          ? (
              <TaskConversation
                client={client}
                detail={detail}
                document={document}
                openArtifactId={openArtifactId}
                retry={retryTasks}
                onOpenDocument={artifactId => {
                  if (!task) return
                  setOpenDocument({ taskId: task.task_id, artifactId })
                  setRevealContext(value => value + 1)
                }}
              />
            )
          : <TaskCanvas workspace={workspace}
              loading={!!workspace && list.isPending} failed={list.isError} onCreate={() => setEditor({ kind: 'create' })} />)}
      </WorkbenchLayout>
      {editor && (
        <WorkspaceEditor
          edit={editor}
          client={client}
          refresh={spaces.refresh}
          onClose={() => setEditor(null)}
          onSaved={async (saved, created) => {
            await spaces.accept(saved, created)
            setEditor(null)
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
          }}
        />
      )}
      {switchDialog}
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
