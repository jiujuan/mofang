// Agent center page: list with status/engine filters, row action dispatch, lifecycle confirmation, version
// drawer entry and editor navigation; "使用" returns to the workbench with a preselected Agent.
import { useId, useMemo, useRef, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import type { AgentStatusResult, IdentityCapability } from '@mofang/contracts/public'
import { formatApiError, parseApiError } from '../../../lib/command-error.js'
import { Button } from '../../../ui/button.js'
import { Modal } from '../../../ui/modal.js'
import { AgentStatusBadge, AgentTag } from './agent-badge.js'
import { AgentEditor } from './agent-editor.js'
import { disableConfirmMessage, enableConfirmMessage } from './agent-editor-model.js'
import type { AgentEditorTarget } from './agent-editor-model.js'
import { describeAgentError } from './agent-errors.js'
import {
  agentRowAccess, agentRowView, AGENT_PERMISSION_REASON, filterAgentSummaries,
} from './agent-list-model.js'
import type {
  AgentEngineFilter, AgentRowAction, AgentStatusFilter,
} from './agent-list-model.js'
import type { CommandState } from '../../../state/command-flow.js'
import type { AgentLifecycleIntent } from './use-agent-commands.js'
import { useAgentLifecycleCommands } from './use-agent-commands.js'
import { useAgentList, useInvalidateAgentQueries } from './use-agent-queries.js'
import { AgentVersionsDrawer, type AgentLifecycleRequest } from './versions-drawer.js'

export interface AgentsPageProps {
  capabilities: readonly IdentityCapability[]
  onUseAgent(agentId: string): void
}

const statusFilterOptions: readonly { value: AgentStatusFilter; label: string }[] = [
  { value: 'all', label: '全部状态' },
  { value: 'draft', label: '草稿' },
  { value: 'active', label: '活动' },
  { value: 'disabled', label: '停用' },
]

const engineFilterOptions: readonly { value: AgentEngineFilter; label: string }[] = [
  { value: 'all', label: '全部引擎' },
  { value: 'pi', label: 'Pi' },
  { value: 'codex', label: 'Codex' },
]

function formatTime(value: string): string {
  const time = Date.parse(value)
  return Number.isNaN(time) ? value : new Date(time).toLocaleString()
}

function LifecycleConfirmModal({
  request, busy, outcome, onConfirm, onReconcile, onClose,
}: {
  request: AgentLifecycleRequest
  busy: boolean
  outcome: CommandState<AgentLifecycleIntent, AgentStatusResult> | undefined
  onConfirm(): void
  onReconcile(): void
  onClose(): void
}) {
  const titleId = useId()
  const disable = request.action === 'disable'
  const presentation = outcome?.state === 'error' ? describeAgentError(outcome.error) : undefined
  return (
    <Modal labelId={titleId} className="workspace-editor max-w-md" onClose={() => { if (!busy) onClose() }}>
      <div className="space-y-3 text-sm" data-agent-lifecycle-confirm data-lifecycle-action={request.action}>
        <h2 id={titleId} className="text-base font-semibold">{disable ? '停用 Agent' : '恢复 Agent'}</h2>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {disable ? disableConfirmMessage(request.label) : enableConfirmMessage(request.label)}
        </p>
        {busy && <p role="status" className="text-xs text-muted-foreground">正在提交…</p>}
        {presentation && (
          <p role="alert" className="text-xs text-red-600 wrap-anywhere">
            {presentation.message}
            {presentation.diagnosticId ? ` 诊断编号 ${presentation.diagnosticId}` : ''}
          </p>
        )}
        {outcome?.state === 'uncertain' && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <p role="alert" className="min-w-0 flex-1 text-muted-foreground wrap-anywhere">
              请求结果待核对。{outcome.message}
            </p>
            <Button type="button" className="shrink-0 px-2 py-1 text-xs" disabled={busy} onClick={onReconcile}>
              核对原请求
            </Button>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" data-initial-focus disabled={busy} onClick={onClose}>取消</Button>
          <Button
            type="button"
            data-lifecycle-confirm-action={request.action}
            disabled={busy || outcome?.state === 'uncertain'}
            className={disable
              ? 'border-red-600 bg-red-600 text-white hover:bg-red-700'
              : 'border-primary bg-primary text-primary-foreground hover:bg-primary-hover'}
            onClick={onConfirm}
          >
            {busy ? '正在提交…' : disable ? '确认停用' : '确认恢复'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function AgentsPage({ capabilities, onUseAgent }: AgentsPageProps) {
  const access = agentRowAccess(capabilities)
  const [statusFilter, setStatusFilter] = useState<AgentStatusFilter>('all')
  const [engineFilter, setEngineFilter] = useState<AgentEngineFilter>('all')
  const [editor, setEditor] = useState<{ key: number; target: AgentEditorTarget }>()
  const [versionsAgent, setVersionsAgent] = useState<{ agentId: string; label: string }>()
  const [lifecycleTarget, setLifecycleTarget] = useState<AgentLifecycleRequest>()
  const [lifecycleOutcome, setLifecycleOutcome] = useState<
    CommandState<AgentLifecycleIntent, AgentStatusResult> | undefined
  >()
  const [lifecycleBusy, setLifecycleBusy] = useState(false)
  const [notice, setNotice] = useState<string>()
  const editorSequence = useRef(0)
  const lifecycle = useAgentLifecycleCommands()
  const invalidate = useInvalidateAgentQueries()
  const query = useAgentList(editor === undefined, statusFilter === 'all' ? undefined : statusFilter)

  const items = useMemo(() => query.data?.pages.flatMap(page => page.items) ?? [], [query.data])
  const filtered = useMemo(
    () => filterAgentSummaries(items, { status: statusFilter, engine: engineFilter }),
    [items, statusFilter, engineFilter],
  )
  const hasFilters = statusFilter !== 'all' || engineFilter !== 'all'
  const listApiError = query.isError ? parseApiError(query.error) : undefined
  const denied = listApiError?.code === 'ROLE_FORBIDDEN' || listApiError?.code === 'ACCESS_DENIED'

  function openEditor(target: AgentEditorTarget) {
    if (target.kind !== 'new' && !access.canManage) return
    editorSequence.current += 1
    setEditor({ key: editorSequence.current, target })
  }

  function requestLifecycle(request: AgentLifecycleRequest) {
    setLifecycleOutcome(undefined)
    setLifecycleTarget(request)
  }

  function finishLifecycle(target: AgentLifecycleRequest) {
    setLifecycleTarget(undefined)
    setLifecycleOutcome(undefined)
    setNotice(target.action === 'disable'
      ? `已停用「${target.label}」。新任务不能再选择该 Agent，在途任务继续使用原版本。`
      : `已恢复「${target.label}」，成员可重新选择该 Agent。`)
    void invalidate()
  }

  async function confirmLifecycle() {
    if (!lifecycleTarget || lifecycleBusy) return
    const target = lifecycleTarget
    setLifecycleBusy(true)
    setLifecycleOutcome(undefined)
    const outcome = await lifecycle.run(target.action, target.agentId, target.revision)
    setLifecycleBusy(false)
    if (outcome?.state === 'accepted') finishLifecycle(target)
    else setLifecycleOutcome(outcome)
  }

  async function reconcileLifecycle() {
    if (!lifecycleTarget || lifecycleBusy) return
    const target = lifecycleTarget
    setLifecycleBusy(true)
    const outcome = await lifecycle.reconcile(target.agentId)
    setLifecycleBusy(false)
    if (outcome?.state === 'accepted') finishLifecycle(target)
    else setLifecycleOutcome(outcome)
  }

  function runAction(action: AgentRowAction, agentId: string, label: string, status: string, revision: number) {
    if (!action.enabled) return
    if (action.kind === 'edit') openEditor({ kind: 'edit', agentId })
    else if (action.kind === 'clone') openEditor({ kind: 'clone', presetId: agentId })
    else if (action.kind === 'versions') setVersionsAgent({ agentId, label })
    else if (action.kind === 'lifecycle') {
      requestLifecycle({
        agentId, label, action: status === 'disabled' ? 'enable' : 'disable', revision,
      })
    } else if (action.kind === 'use') onUseAgent(agentId)
  }

  if (editor) {
    return (
      <AgentEditor
        key={editor.key}
        target={editor.target}
        capabilities={capabilities}
        onBack={() => setEditor(undefined)}
      />
    )
  }

  const permissionNoticeId = 'agent-list-permission'
  const permissionReason = AGENT_PERMISSION_REASON

  return (
    <div className="mx-auto max-w-6xl space-y-4" data-agents-page>
      <header className="space-y-2">
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-lg font-semibold">Agent 中心</h2>
            <p className="text-sm text-muted-foreground">
              管理 Agent 草稿、发布版本与停用状态；内置 Pi / Codex 预设只读展示，可基于预设新建草稿。
            </p>
          </div>
          <Button
            type="button"
            data-agent-new
            disabled={!access.canManage}
            title={!access.canManage ? permissionReason : undefined}
            aria-describedby={!access.canManage ? permissionNoticeId : undefined}
            className="border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
            onClick={() => openEditor({ kind: 'new' })}
          >
            <Plus size={15} aria-hidden />新建 Agent
          </Button>
          <Button
            type="button"
            data-agent-refresh
            disabled={query.isFetching}
            title="刷新 Agent 列表"
            aria-label="刷新 Agent 列表"
            className="px-2 py-2"
            onClick={() => void query.refetch()}
          >
            <RefreshCw size={14} aria-hidden className={query.isFetching ? 'animate-spin' : undefined} />
          </Button>
        </div>
        {!access.canManage && (
          <p
            id={permissionNoticeId}
            role="status"
            data-agent-permission-notice
            className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 wrap-anywhere"
          >
            {permissionReason}列表中的编辑、发布与停用操作已禁用。
          </p>
        )}
      </header>

      {notice && (
        <div role="status" data-agent-notice className="flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs">
          <p className="min-w-0 flex-1 text-muted-foreground wrap-anywhere">{notice}</p>
          <Button type="button" className="shrink-0 border-transparent bg-transparent px-2 py-1 text-xs" onClick={() => setNotice(undefined)}>
            关闭
          </Button>
        </div>
      )}

      <section aria-label="筛选" className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-muted/30 p-3 text-xs">
        <label className="flex items-center gap-2">
          <span className="font-medium">状态</span>
          <select
            data-agent-status-filter
            value={statusFilter}
            className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-primary"
            onChange={event => setStatusFilter(event.target.value as AgentStatusFilter)}
          >
            {statusFilterOptions.map(option => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <span className="font-medium">引擎</span>
          <select
            data-agent-engine-filter
            value={engineFilter}
            className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-primary"
            onChange={event => setEngineFilter(event.target.value as AgentEngineFilter)}
          >
            {engineFilterOptions.map(option => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        {hasFilters && (
          <Button
            type="button"
            data-agent-clear-filter
            className="px-2 py-1 text-xs"
            onClick={() => { setStatusFilter('all'); setEngineFilter('all') }}
          >
            清除筛选
          </Button>
        )}
        <span className="ml-auto text-muted-foreground" data-agent-count>
          共 {filtered.length} 个 Agent{hasFilters ? ` / 已加载 ${items.length} 个` : ''}
        </span>
      </section>

      {query.isPending && (
        <p role="status" className="text-sm text-muted-foreground">正在读取 Agent 列表…</p>
      )}

      {query.isError && (
        <div role="alert" data-agent-list-error className="space-y-2 rounded-xl border border-border p-4 text-sm">
          <p className="wrap-anywhere text-red-600">
            {denied ? '当前角色无权查看 Agent 列表。' : formatApiError(query.error, '无法读取 Agent 列表。')}
          </p>
          {!denied && <Button type="button" onClick={() => void query.refetch()}>重试读取</Button>}
        </div>
      )}

      {query.isSuccess && items.length === 0 && (
        <div data-agent-empty role="status" className="space-y-2 rounded-xl border border-border p-6 text-sm">
          <p>还没有 Agent，创建第一个 Agent 并发布后成员即可选择。</p>
          <Button
            type="button"
            data-agent-empty-create
            disabled={!access.canManage}
            title={!access.canManage ? permissionReason : undefined}
            aria-describedby={!access.canManage ? permissionNoticeId : undefined}
            className="border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
            onClick={() => openEditor({ kind: 'new' })}
          >
            新建 Agent
          </Button>
        </div>
      )}

      {query.isSuccess && items.length > 0 && filtered.length === 0 && (
        <div data-agent-filter-empty role="status" className="space-y-2 rounded-xl border border-border p-6 text-sm">
          <p>没有符合筛选条件的 Agent。</p>
          <Button
            type="button"
            className="px-2 py-1 text-xs"
            onClick={() => { setStatusFilter('all'); setEngineFilter('all') }}
          >
            清除筛选
          </Button>
        </div>
      )}

      {query.isSuccess && filtered.length > 0 && (
        <div className="overflow-auto rounded-xl border border-border">
          <table className="w-full min-w-[58rem] text-left text-xs">
            <thead className="bg-muted text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">名称</th>
                <th scope="col" className="px-3 py-2 font-medium">职责摘要</th>
                <th scope="col" className="px-3 py-2 font-medium">引擎</th>
                <th scope="col" className="px-3 py-2 font-medium">当前版本</th>
                <th scope="col" className="px-3 py-2 font-medium">状态</th>
                <th scope="col" className="px-3 py-2 font-medium">更新时间</th>
                <th scope="col" className="px-3 py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(agent => {
                const view = agentRowView(agent, capabilities)
                const label = agent.label || '未命名 Agent'
                return (
                  <tr key={agent.agent_id} data-agent-row data-agent-id={agent.agent_id} className="border-t border-border align-top">
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{label}</span>
                        {view.isBuiltin && <AgentTag>内置</AgentTag>}
                        {view.hasDraft && <AgentTag tone="warning">有草稿</AgentTag>}
                      </div>
                      <code className="mt-1 block text-[11px] text-muted-foreground">{agent.agent_id}</code>
                    </td>
                    <td className="max-w-[16rem] px-3 py-2.5 text-muted-foreground">
                      <span className="block truncate" title={agent.responsibility}>
                        {agent.responsibility || '未填写'}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <AgentTag>{view.engineLabel}</AgentTag>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span data-agent-version>{view.versionLabel}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <AgentStatusBadge status={agent.status} />
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-muted-foreground">
                      <time dateTime={agent.updated_at}>{formatTime(agent.updated_at)}</time>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1" role="group" aria-label={`${label} 操作`}>
                        {view.actions.map(action => (
                          <Button
                            key={action.kind}
                            type="button"
                            data-agent-action={action.kind}
                            disabled={!action.enabled}
                            title={action.reason}
                            className="px-2 py-1 text-xs"
                            onClick={() => runAction(action, agent.agent_id, label, agent.status, agent.revision)}
                          >
                            {action.label}
                          </Button>
                        ))}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {query.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            data-agent-load-more
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? '正在加载…' : '加载更多'}
          </Button>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        停用或草稿状态的 Agent 不能用于新任务；内置预设只读，可从其配置新建草稿。「使用」会返回工作台并预选该 Agent 新建任务。
      </p>

      {versionsAgent && (
        <AgentVersionsDrawer
          agentId={versionsAgent.agentId}
          fallbackLabel={versionsAgent.label}
          capabilities={capabilities}
          onClose={() => setVersionsAgent(undefined)}
          onRequestLifecycle={requestLifecycle}
        />
      )}

      {lifecycleTarget && (
        <LifecycleConfirmModal
          request={lifecycleTarget}
          busy={lifecycleBusy}
          outcome={lifecycleOutcome}
          onConfirm={() => void confirmLifecycle()}
          onReconcile={() => void reconcileLifecycle()}
          onClose={() => { if (!lifecycleBusy) { setLifecycleTarget(undefined); setLifecycleOutcome(undefined) } }}
        />
      )}
    </div>
  )
}
