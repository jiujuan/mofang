// Workbench overview canvas (KPIs, attention todos, module health cards, recent-task tabs) and right context panel.
import type {
  IdentityCapability, WorkbenchModuleCard, WorkbenchModuleKey, WorkbenchModuleTarget,
  WorkbenchOverviewResult, WorkbenchOverviewTab,
} from '@mofang/contracts/public'
import { ArrowUpRight, Inbox, RefreshCw } from 'lucide-react'
import { Button } from '../../ui/button.js'
import { cn } from '../../lib/utils.js'
import { approvalRiskLabels, toolDisplayName } from '../../lib/approval-presentation.js'
import { taskStatus, taskStatusTone, taskResultLabels } from '../../lib/status-presentation.js'
import { TaskRow } from '../../components/task-row.js'
import {
  approvalTodoAction, attentionTotal, moduleActionLabel, moduleHealthBadgeClass, moduleHealthLabels,
  moduleSummaryText, overviewEmptyMessage, overviewTabLabels, overviewTabOrder, workbenchModuleLabels,
} from './overview-model.js'

const toneDotClass: Record<ReturnType<typeof taskStatusTone>, string> = {
  running: 'bg-blue-500',
  success: 'bg-emerald-500',
  danger: 'bg-red-500',
  neutral: 'bg-muted-foreground/50',
}

function ModuleStatusCapsule({ status }: { status: WorkbenchModuleCard['status'] }) {
  return (
    <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', moduleHealthBadgeClass[status])}>
      {moduleHealthLabels[status]}
    </span>
  )
}

export interface WorkbenchOverviewProps {
  result: WorkbenchOverviewResult | undefined
  isPending: boolean
  isError: boolean
  onRetry(): void
  hasNextPage: boolean
  isFetchingNextPage: boolean
  onLoadMore(): void
  tab: WorkbenchOverviewTab
  onTabChange(tab: WorkbenchOverviewTab): void
  selectedModule: WorkbenchModuleKey | undefined
  onSelectModule(module: WorkbenchModuleKey): void
  capabilities: readonly IdentityCapability[]
  onOpenTask(workspaceId: string, taskId: string): void
  onOpenTaskById(taskId: string): void
  onOpenApproval(approvalId: string): void
  onOpenModuleTarget(target: WorkbenchModuleTarget): void
  onOpenWorkspace(): void
}

export function WorkbenchOverview({
  result, isPending, isError, onRetry, hasNextPage, isFetchingNextPage, onLoadMore,
  tab, onTabChange, selectedModule, onSelectModule, capabilities,
  onOpenTask, onOpenTaskById, onOpenApproval, onOpenModuleTarget, onOpenWorkspace,
}: WorkbenchOverviewProps) {
  const kpi = result?.kpi
  const todos = result?.todos
  const modules = result?.modules ?? []
  const totalAttention = result ? attentionTotal(result) : 0
  const recentItems = result?.recent.items ?? []

  return (
    <section aria-label="项目总览" data-workbench-overview className="mx-auto w-full max-w-4xl space-y-6 px-4 py-5 sm:px-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">项目总览</h2>
        <p className="text-xs text-muted-foreground">汇总你有权查看的任务、待办与模块状态。</p>
      </div>

      {isPending && <p role="status" className="text-xs text-muted-foreground">正在加载项目总览…</p>}
      {isError && !result && (
        <div className="flex items-center gap-3 rounded-lg border border-border bg-muted p-3 text-xs">
          <p role="alert" className="flex-1">总览数据读取失败。</p>
          <Button type="button" className="px-2 py-1 text-xs" onClick={onRetry}>
            <RefreshCw size={12} aria-hidden />重试
          </Button>
        </div>
      )}

      <div aria-label="关键指标" className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-overview-kpis>
        {([
          { key: 'in_progress', label: '进行中', value: kpi?.in_progress, hint: '正在执行的任务' },
          { key: 'awaiting_me', label: '待我处理', value: kpi?.awaiting_me, hint: kpi ? `待确认 ${kpi.awaiting_confirm} · 待补充 ${kpi.awaiting_input}` : '待确认与待补充' },
          { key: 'delivered', label: '已交付', value: kpi?.delivered, hint: '已核验交付的任务' },
          { key: 'abnormal', label: '异常', value: kpi?.abnormal, hint: '执行失败或需核查' },
        ] as const).map(item => (
          <div key={item.key} data-kpi={item.key} className="min-w-0 rounded-xl border border-border bg-background p-3">
            <p className="text-xs text-muted-foreground">{item.label}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums" data-kpi-value={item.key}>{item.value ?? '—'}</p>
            <p className="mt-1 truncate text-[11px] text-muted-foreground" title={item.hint}>{item.hint}</p>
          </div>
        ))}
      </div>

      <section aria-labelledby="overview-attention-title" className="space-y-2.5">
        <div className="flex items-center gap-2">
          <h3 id="overview-attention-title" className="text-sm font-semibold">需要你处理</h3>
          {result && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground" data-attention-count={totalAttention}>{totalAttention}</span>}
        </div>
        {result && totalAttention === 0 && (
          <div data-attention-empty className="flex items-center gap-2 rounded-xl border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">
            <Inbox size={15} aria-hidden />暂无待确认或待补充的任务。
          </div>
        )}
        {todos && totalAttention > 0 && (
          <ul aria-label="待办列表" className="space-y-2">
            {todos.approvals.map(item => {
              const action = approvalTodoAction(item, capabilities)
              return (
                <li key={item.approval.approval_id} className="flex items-center gap-3 rounded-xl border border-border bg-background p-3 text-xs" data-approval-todo={item.approval.approval_id}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={cn('rounded px-1.5 py-0.5 text-[10px]', item.approval.risk_level === 'high' ? 'bg-red-50 text-red-700' : 'bg-muted text-muted-foreground')}>
                        {approvalRiskLabels[item.approval.risk_level]}
                      </span>
                      <span className="font-medium">{toolDisplayName(item.approval.tool_name)}</span>
                    </div>
                    <p className="truncate text-muted-foreground" title={item.approval.task_title}>{item.approval.task_title || item.approval.argument_summary}</p>
                  </div>
                  {action.kind !== 'unavailable' && (
                    <Button
                      type="button"
                      className="shrink-0 px-2.5 py-1 text-xs"
                      data-approval-action={action.kind}
                      onClick={() => {
                        if (action.kind === 'open_admin_approval') onOpenApproval(action.approval_id)
                        else if (item.task_id) onOpenTaskById(item.task_id)
                      }}
                    >
                      去确认
                    </Button>
                  )}
                </li>
              )
            })}
            {todos.awaiting_input.map(item => (
              <li key={item.task_id} className="flex items-center gap-3 rounded-xl border border-border bg-background p-3 text-xs" data-input-todo={item.task_id}>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-[11px] text-amber-700">{taskResultLabels.awaiting_input}</p>
                  <p className="truncate font-medium" title={item.goal}>{item.goal}</p>
                </div>
                <Button type="button" className="shrink-0 px-2.5 py-1 text-xs" onClick={() => onOpenTask(item.workspace_id, item.task_id)}>
                  去回复
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="overview-modules-title" className="space-y-2.5">
        <h3 id="overview-modules-title" className="text-sm font-semibold">模块健康</h3>
        {result && modules.length === 0 && (
          <p data-modules-empty className="rounded-xl border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">当前角色暂无可展示的模块。</p>
        )}
        {modules.length > 0 && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-module-grid>
            {modules.map(card => {
              const selected = selectedModule === card.module
              return (
                <div key={card.module} className={cn('min-w-0 rounded-xl border bg-background transition-colors', selected ? 'border-primary' : 'border-border hover:border-primary/50')}>
                  <button
                    type="button"
                    data-module-card={card.module}
                    aria-pressed={selected}
                    onClick={() => onSelectModule(card.module)}
                    className="block w-full min-w-0 space-y-2.5 rounded-t-xl p-3 text-left outline-none focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold">{workbenchModuleLabels[card.module]}</span>
                      <ModuleStatusCapsule status={card.status} />
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                      {card.metrics.map(metric => (
                        <span key={metric.label}>
                          {metric.label} <strong className="font-semibold text-foreground">{metric.value}</strong>
                        </span>
                      ))}
                    </span>
                  </button>
                  <div className="flex justify-end px-3 pb-2.5">
                    <Button type="button" data-module-enter={card.module} onClick={() => onOpenModuleTarget(card.target)}
                      className="border-transparent bg-transparent px-1.5 py-0.5 text-[11px] text-primary hover:bg-hover">
                      {moduleActionLabel(card.target)} <ArrowUpRight size={12} aria-hidden />
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      <section aria-labelledby="overview-tasks-title" className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="overview-tasks-title" className="text-sm font-semibold">最近任务</h3>
          <div role="tablist" aria-label="最近任务标签页" className="flex flex-wrap gap-1">
            {overviewTabOrder.map(item => {
              const active = tab === item
              return (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-overview-tab={item}
                  onClick={() => onTabChange(item)}
                  className={cn('rounded-lg px-2.5 py-1 text-xs outline-none focus-visible:outline-2 focus-visible:outline-primary',
                    active ? 'bg-selected font-medium text-primary' : 'text-muted-foreground hover:bg-hover hover:text-foreground')}
                >
                  {overviewTabLabels[item]}{result ? ` ${result.tabs[item]}` : ''}
                </button>
              )
            })}
          </div>
        </div>
        {result && recentItems.length === 0 && (
          <div data-overview-empty className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-3 py-5 text-center text-xs text-muted-foreground">
            <p>{overviewEmptyMessage(tab)}</p>
            {tab === 'all' && (
              <Button type="button" className="px-2.5 py-1 text-xs" onClick={onOpenWorkspace}>前往工作空间</Button>
            )}
          </div>
        )}
        {recentItems.length > 0 && (
          <ul aria-label="总览最近任务" className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
            {recentItems.map(item => (
              <li key={item.task_id} className="flex items-center gap-2 px-2">
                <span className={cn('ml-2 size-2 shrink-0 rounded-full', toneDotClass[taskStatusTone(item)])} aria-hidden />
                <div className="min-w-0 flex-1">
                  <TaskRow task={item} selected={false} onSelect={() => onOpenTask(item.workspace_id, item.task_id)} />
                </div>
                <span className="mr-2 shrink-0 text-[11px] text-muted-foreground">{taskStatus(item)}</span>
              </li>
            ))}
          </ul>
        )}
        {hasNextPage && (
          <div className="flex justify-center pt-1">
            <Button type="button" className="px-3 py-1 text-xs" disabled={isFetchingNextPage} onClick={onLoadMore}>
              {isFetchingNextPage ? '正在加载…' : '加载更多'}
            </Button>
          </div>
        )}
      </section>
    </section>
  )
}

export interface WorkbenchOverviewContextProps {
  result: WorkbenchOverviewResult | undefined
  selectedModule: WorkbenchModuleKey | undefined
  workspaceName?: string | undefined
  onOpenModuleTarget(target: WorkbenchModuleTarget): void
  onClearModule(): void
}

export function WorkbenchOverviewContext({
  result, selectedModule, workspaceName, onOpenModuleTarget, onClearModule,
}: WorkbenchOverviewContextProps) {
  const card = result?.modules.find(item => item.module === selectedModule)
  if (selectedModule && card) {
    return (
      <div className="workbench-context-scroll min-h-0 flex-1 space-y-4 overflow-auto p-4 text-xs" data-module-detail={card.module}>
        <section className="space-y-2 rounded-lg border border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{workbenchModuleLabels[card.module]}</h3>
            <ModuleStatusCapsule status={card.status} />
          </div>
          <p className="text-muted-foreground">{moduleSummaryText(card)}</p>
          <dl className="divide-y divide-border">
            {card.metrics.map(metric => (
              <div key={metric.label} className="flex justify-between py-1.5">
                <dt className="text-muted-foreground">{metric.label}</dt>
                <dd className="font-medium tabular-nums">{metric.value}</dd>
              </div>
            ))}
          </dl>
        </section>
        <div className="flex flex-wrap gap-2">
          <Button type="button" className="px-3 py-1.5 text-xs" data-module-detail-enter onClick={() => onOpenModuleTarget(card.target)}>
            {moduleActionLabel(card.target)}
          </Button>
          <Button type="button" className="px-3 py-1.5 text-xs" onClick={onClearModule}>返回项目概况</Button>
        </div>
      </div>
    )
  }

  return (
    <div className="workbench-context-scroll min-h-0 flex-1 space-y-3 overflow-auto p-4 text-xs" data-project-summary>
      <section className="space-y-2 rounded-lg border border-border p-3">
        <h3 className="text-sm font-semibold">项目概况</h3>
        <p className="text-muted-foreground">{workspaceName ? `当前工作空间：${workspaceName}` : '汇总当前账号有权查看的任务。'}</p>
        {result ? (
          <dl className="divide-y divide-border">
            {([
              ['任务总数', result.tabs.all],
              ['进行中', result.tabs.in_progress],
              ['待处理', result.tabs.pending],
              ['已交付', result.tabs.delivered],
              ['交付失败', result.tabs.delivery_failed],
              ['异常任务', result.kpi.abnormal],
              ['待我处理', result.kpi.awaiting_me],
            ] as const).map(([label, value]) => (
              <div key={label} className="flex justify-between py-1.5">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-medium tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        ) : <p className="text-muted-foreground">正在读取概况…</p>}
      </section>
      <p className="text-muted-foreground">点击模块卡查看模块详情；切换角色后按新角色权限重新汇总。</p>
    </div>
  )
}
