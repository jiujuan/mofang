// Workspace page: the four-zone task workspace with space grouping, task list, composer, conversation and detail panel.
// View state is local to the `${account}:${revision}` keyed subtree while drafts and task filters stay in the account session store.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { isPreStartExecutionState, type Workspace } from '@mofang/contracts/public'
import { WorkbenchLayout, type WorkbenchLayoutHandle } from '../layouts/workbench-layout.js'
import { TaskFilterBar, TaskFilterChipList, useWorkbenchFilter } from '../features/workbench/index.js'
import {
  TaskCanvas, useWorkspaces, WorkspaceArchiveDialog, WorkspaceEditor, WorkspaceSidebar,
  type WorkspaceArchiveTarget, type WorkspaceEdit,
} from '../features/workspaces/index.js'
import { appendComposerLine, emptyDraft, TaskComposer, useTaskSubmission } from '../features/task-create/index.js'
import { DeliveryPanel, DocumentViewer, useTaskDocument } from '../features/deliveries/index.js'
import {
  commandForExecution, ContextSourcePanel, ExecutionSummary, failureCodeFromTurns, RecentTasks,
  TaskContinueComposer, TaskConversation, TaskProgress, useContinueSubmission, useFollowOutput,
  useRetryTask, useTaskCommands, useTaskDetail, useTaskList, useTaskTimeline, WorkspaceTasks,
} from '../features/task-detail/index.js'
import { ClipboardTextProvider } from '../state/clipboard-text.js'
import { invalidateTaskLists, invalidateTaskViews } from '../state/task-cache.js'
import { Button } from '../ui/button.js'
import { useWorkbenchStatus, WorkbenchStatus } from './workbench-status.js'

export interface WorkspacePageProps {
  canAdmin: boolean
  onAdmin(): void
  roleSwitcher: ReactNode
  notice?: string | undefined
  onDismissNotice(): void
  preselectedAgentId?: string | undefined
  onPreselectedAgentApplied?(): void
  onOverview(): void
  initialTask?: { workspaceId: string; taskId: string } | undefined
  onInitialTaskApplied?(): void
}

export function WorkspacePage({
  canAdmin, onAdmin, roleSwitcher, notice, onDismissNotice, preselectedAgentId, onPreselectedAgentApplied,
  onOverview, initialTask, onInitialTaskApplied,
}: WorkspacePageProps) {
  const cache = useQueryClient()
  const status = useWorkbenchStatus()
  const spaces = useWorkspaces(status.localReady)
  const filter = useWorkbenchFilter()
  const [editor, setEditor] = useState<WorkspaceEdit | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<WorkspaceArchiveTarget | null>(null)
  const [workspaceDrawer, setWorkspaceDrawer] = useState(false)
  const [selectedTasks, setSelectedTasks] = useState<Partial<Record<string, string>>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [workspacesCollapsed, setWorkspacesCollapsed] = useState(false)
  const [openDocument, setOpenDocument] = useState<{ taskId: string; artifactId: string }>()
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

  // Only a real selection change clears previews; remounting already resets every workspace-local state.
  const previousTaskId = useRef(task?.task_id)
  useEffect(() => {
    const currentTaskId = task?.task_id
    if (previousTaskId.current === currentTaskId) return
    previousTaskId.current = currentTaskId
    setOpenDocument(undefined)
  }, [task?.task_id])

  // Deep link from the overview: open the exact task in its workspace on first mount.
  const appliedTask = useRef<string | undefined>(undefined)
  const selectWorkspace = spaces.select
  useEffect(() => {
    if (!initialTask || !ready) return
    const key = `${initialTask.workspaceId}:${initialTask.taskId}`
    if (appliedTask.current === key) return
    appliedTask.current = key
    navigation.current++
    selectWorkspace(initialTask.workspaceId)
    setExpanded(previous => ({ ...previous, [initialTask.workspaceId]: true }))
    setSelectedTasks(previous => ({ ...previous, [initialTask.workspaceId]: initialTask.taskId }))
    onInitialTaskApplied?.()
  }, [initialTask, ready, selectWorkspace, onInitialTaskApplied])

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
    return filter.search || filter.filterActive ? true : expanded[id] ?? id === workspaceId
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

  function selectWorkspaceRow(id: string) {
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
    const target = spaces.query.data?.find(item => item.workspace_id === id)
    if (target?.archived_at) return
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
    <ClipboardTextProvider>
      <WorkbenchLayout
        ref={layout}
        ready={ready}
        view="workspace"
        workspace={workspace}
        taskTitle={taskTitle}
        workspaceDrawer={workspaceDrawer}
        onWorkspaceDrawer={setWorkspaceDrawer}
        onCreateWorkspace={ready ? () => setEditor({ kind: 'create' }) : undefined}
        workspacesCollapsed={workspacesCollapsed}
        onToggleWorkspaces={() => setWorkspacesCollapsed(value => !value)}
        workspaceCount={ready ? spaces.query.data?.length : undefined}
        onOverview={onOverview}
        onWorkspace={() => {}}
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
            onSelect={selectWorkspaceRow}
            onRename={item => setEditor({ kind: 'rename', workspace: item })}
            onArchive={item => setArchiveTarget({ action: 'archive', workspace: item })}
            onRestore={item => setArchiveTarget({ action: 'restore', workspace: item })}
            onNewTask={startNewTask}
            tasks={id => (
              <WorkspaceTasks
                workspaceId={id}
                selectedId={id === workspaceId ? selectedTasks[id] : undefined}
                query={filter.search}
                filter={filter.filterInput}
                onSelect={taskId => selectTaskIn(id, taskId)}
              />
            )}
            recent={ready && (
              <RecentTasks selectedId={selectedTask} search={filter.search} filter={filter.filterInput} onSelect={selectTaskIn} />
            )}
            searchValue={filter.searchDraft}
            onSearchChange={filter.setSearchDraft}
            searchTrailing={<TaskFilterBar filter={filter.taskFilter} agents={agentOptions} onChange={filter.setFilter} />}
            filterChips={<TaskFilterChipList filter={filter.taskFilter} agents={agentOptions} onClear={filter.clearFilter} />}
          />
        }
        status={(
          <>
            {notice && <ShellNotice message={notice} onDismiss={onDismissNotice} />}
            <WorkbenchStatus status={status} workspaces={spaces.query} onRetry={retry} />
          </>
        )}
        composer={selectedTask && workspaceId
          ? task && (
              <TaskContinueComposer
                key={task.task_id}
                workspaceId={workspaceId}
                archived={!!workspace?.archived_at}
                task={task}
                agents={agentStates}
                continueSubmission={continueSubmission}
                commands={commands}
                inputRef={input}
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
        contextTitle={activeMarkdown ? '文档内容' : '任务详情'}
        documentOpen={!!activeMarkdown}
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
                onCopyToComposer={text => {
                  if (!task) return
                  const current = continueSubmission.drafts[task.task_id]?.message ?? ''
                  continueSubmission.edit(task.task_id, { message: appendComposerLine(current, text) })
                  requestAnimationFrame(() => input.current?.focus())
                }}
              />
            )
          : (
              <TaskCanvas
                workspace={workspace}
                loading={!ready}
                failed={spaces.query.isError}
                onCreate={() => setEditor({ kind: 'create' })}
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
      {archiveTarget && (
        <WorkspaceArchiveDialog
          target={archiveTarget}
          refresh={spaces.refresh}
          onClose={() => setArchiveTarget(null)}
          onSaved={async saved => {
            await spaces.accept(saved, false)
            setArchiveTarget(null)
            if (!saved.archived_at) {
              setExpanded(previous => ({ ...previous, [saved.workspace_id]: previous[saved.workspace_id] ?? true }))
            }
          }}
        />
      )}
    </ClipboardTextProvider>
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
