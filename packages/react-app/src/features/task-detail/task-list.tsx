// Left-panel task list: task goal, status dot, turn count hook and same-workspace queue notices.
import type { PlatformClient } from '@mofang/client'
import type { QueueWait, TaskReceipt, TurnSummary } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { cn } from '../../lib/utils.js'
import { taskStatus, taskStatusTone } from './task-progress.js'
import type { TaskStatusTone } from './task-progress.js'
import { taskAccessError, useTaskList } from './use-tasks.js'
import { taskEmptyMessage, taskSearchTotal } from './task-search.js'

const toneDot: Record<TaskStatusTone, string> = {
  running: 'bg-primary',
  success: 'bg-emerald-500',
  danger: 'bg-red-500',
  neutral: 'bg-muted-foreground/40',
}

type TaskRowItem = Pick<TaskReceipt, 'execution_state' | 'task_result'> & {
  task_id: string
  goal: string
  turn_summaries?: TurnSummary[] | undefined
  queue_wait?: QueueWait | undefined
}

interface TaskRowProps {
  task: TaskRowItem
  selected: boolean
  indent?: boolean
  onSelect(): void
}

export function TaskRow({ task, selected, indent = false, onSelect }: TaskRowProps) {
  const status = taskStatus(task)
  const tone = taskStatusTone(task)
  const queued = task.execution_state === 'Queued'
  const waitReason = queued && task.queue_wait
    ? (task.queue_wait.reason === 'rate_limited' ? '请求受限，等待模型冷却' : '额度用尽，等待恢复')
    : undefined
  // The row keeps only the task goal; status detail stays in the dot's accessible label and tooltip.
  const detail = (task.task_result === 'awaiting_input' ? '等待补充信息' : status)
    + (waitReason ? ' · ' + waitReason : '')
  return (
    <Button type="button" data-task-id={task.task_id} data-queued={queued || undefined} data-turn-count={task.turn_summaries?.length}
      aria-current={selected ? 'true' : undefined}
      title={task.goal} onClick={onSelect}
      className={cn('w-full min-w-0 justify-start gap-2 border-transparent bg-transparent py-1.5 text-left', indent ? 'pl-8 pr-2' : 'px-2', selected ? 'bg-selected text-primary hover:bg-selected' : 'hover:bg-hover')}>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] font-medium">{task.goal}</span>
      </span>
      <span role="img" aria-label={`状态：${status}`} title={detail} data-status-tone={tone}
        className="grid size-3.5 shrink-0 place-items-center">
        <span className={cn('size-1.5 rounded-full', toneDot[tone], tone === 'running' && 'animate-pulse')} />
      </span>
    </Button>
  )
}

interface WorkspaceTasksProps {
  client: PlatformClient
  workspaceId: string
  selectedId: string | undefined
  query?: string | undefined
  onSelect(id: string): void
}

export function WorkspaceTasks({ client, workspaceId, selectedId, query, onSelect }: WorkspaceTasksProps) {
  const list = useTaskList(client, workspaceId, query)
  return <TaskList query={list} search={query} selectedId={selectedId} indent onSelect={onSelect} />
}

interface TaskListProps {
  query: ReturnType<typeof useTaskList>
  search?: string | undefined
  selectedId: string | undefined
  indent?: boolean
  onSelect(id: string): void
}

export function TaskList({ query, search, selectedId, indent = false, onSelect }: TaskListProps) {
  const denied = taskAccessError(query.error)
  const tasks = denied ? [] : query.data?.pages.flatMap(page => page.items) ?? []
  const unique = new Map(tasks.map(task => [task.task_id, task]))
  const queued = [...unique.values()].filter(task => task.execution_state === 'Queued').length
  const total = query.data?.pages.at(-1)?.total
  return (
    <div className="space-y-0.5">
      {query.isPending && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">正在加载任务…</p>}
      {query.isError && (
        <div className="px-2 py-1 text-xs">
          <p role="alert">{denied ?? '任务列表读取失败。'}</p>
          <Button type="button" className="mt-1 px-2 py-1 text-xs" onClick={() => void query.refetch()}>重试</Button>
        </div>
      )}
      {search && query.isSuccess && (
        <p role="status" data-search-total={total} className="px-2 py-1 text-[11px] text-muted-foreground">
          {taskSearchTotal(total, unique.size)}
        </p>
      )}
      {query.isSuccess && !unique.size && (
        <p className="px-2 py-1 text-xs text-muted-foreground">{taskEmptyMessage(!!search)}</p>
      )}
      {queued > 0 && (
        <p role="status" data-queued-count={queued} className="px-2 py-1 text-[11px] text-muted-foreground">
          同空间 {queued} 个任务排队中
        </p>
      )}
      {!!unique.size && (
        <ul aria-label="任务列表" className="space-y-0.5">
          {[...unique.values()].map(task => (
            <li key={task.task_id}>
              <TaskRow task={task} selected={selectedId === task.task_id} indent={indent} onSelect={() => onSelect(task.task_id)} />
            </li>
          ))}
        </ul>
      )}
      {!denied && query.hasNextPage && <Button type="button" className="w-full px-2 py-1 text-xs" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>加载更多</Button>}
    </div>
  )
}
