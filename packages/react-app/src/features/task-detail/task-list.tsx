// Left-panel task list: task goal, status dot, turn count hook and same-workspace queue notices.
import { Button } from '../../ui/button.js'
import type { TaskQueryFilterKey } from '../../state/query-keys.js'
import { TaskRow } from '../../components/task-row.js'
import { taskAccessError, useTaskList } from './use-tasks.js'
import { taskFilterEmptyMessage, taskSearchTotal } from './task-search.js'

export { TaskRow }

function hasActiveFilter(filter: TaskQueryFilterKey | undefined): boolean {
  return !!(filter && (filter.status || filter.agent_id || filter.updated_after || filter.updated_before))
}

interface WorkspaceTasksProps {
  workspaceId: string
  selectedId: string | undefined
  query?: string | undefined
  filter?: TaskQueryFilterKey | undefined
  onSelect(id: string): void
}

export function WorkspaceTasks({ workspaceId, selectedId, query, filter, onSelect }: WorkspaceTasksProps) {
  const list = useTaskList(workspaceId, query, true, filter)
  return <TaskList query={list} search={query} filter={filter} selectedId={selectedId} indent onSelect={onSelect} />
}

interface TaskListProps {
  query: ReturnType<typeof useTaskList>
  search?: string | undefined
  filter?: TaskQueryFilterKey | undefined
  selectedId: string | undefined
  indent?: boolean
  onSelect(id: string): void
}

export function TaskList({ query, search, filter, selectedId, indent = false, onSelect }: TaskListProps) {
  const denied = taskAccessError(query.error)
  const tasks = denied ? [] : query.data?.pages.flatMap(page => page.items) ?? []
  const unique = new Map(tasks.map(task => [task.task_id, task]))
  const queued = [...unique.values()].filter(task => task.execution_state === 'Queued').length
  const total = query.data?.pages.at(-1)?.total
  const filtering = hasActiveFilter(filter)
  return (
    <div className="space-y-0.5">
      {query.isPending && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">正在加载任务…</p>}
      {query.isError && (
        <div className="px-2 py-1 text-xs">
          <p role="alert">{denied ?? '任务列表读取失败。'}</p>
          <Button type="button" className="mt-1 px-2 py-1 text-xs" onClick={() => void query.refetch()}>重试</Button>
        </div>
      )}
      {(search || filtering) && query.isSuccess && (
        <p role="status" data-search-total={total} className="px-2 py-1 text-[11px] text-muted-foreground">
          {taskSearchTotal(total, unique.size)}
        </p>
      )}
      {query.isSuccess && !unique.size && (
        <p className="px-2 py-1 text-xs text-muted-foreground" data-filter-empty={filtering || undefined}>
          {taskFilterEmptyMessage(filtering, !!search)}
        </p>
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
