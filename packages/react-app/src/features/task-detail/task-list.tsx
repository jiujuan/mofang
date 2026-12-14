import { Button } from '../../ui/button.js'
import { cn } from '../../lib/utils.js'
import { taskStatus } from './task-progress.js'
import { taskAccessError, type useTaskList } from './use-tasks.js'

interface TaskListProps {
  query: ReturnType<typeof useTaskList>
  selectedId: string | undefined
  onSelect(id: string): void
}

export function TaskList({ query, selectedId, onSelect }: TaskListProps) {
  const denied = taskAccessError(query.error)
  const tasks = denied ? [] : query.data?.pages.flatMap(page => page.items) ?? []
  const unique = new Map(tasks.map(task => [task.task_id, task]))
  return (
    <div className="space-y-1">
      {query.isPending && <p role="status" className="px-1.5 text-xs text-muted-foreground">正在加载任务…</p>}
      {query.isError && (
        <div className="px-1.5 text-xs">
          <p role="alert">{denied ?? '任务列表读取失败。'}</p>
          <Button type="button" className="mt-1 px-2 py-1 text-xs" onClick={() => void query.refetch()}>重试</Button>
        </div>
      )}
      {query.isSuccess && !unique.size && <p className="px-1.5 text-xs text-muted-foreground">暂无任务</p>}
      {!!unique.size && (
        <ul aria-label="任务列表" className="space-y-1">
          {[...unique.values()].map(task => (
            <li key={task.task_id}>
              <Button type="button" data-task-id={task.task_id} aria-current={selectedId === task.task_id ? 'true' : undefined}
                title={task.goal} onClick={() => onSelect(task.task_id)}
                className={cn('w-full min-w-0 flex-col items-start gap-0.5 border-transparent bg-transparent px-2 py-1.5', selectedId === task.task_id && 'bg-selected text-primary hover:bg-selected')}>
                <span className="w-full truncate text-left text-xs font-medium">{task.goal}</span>
                <span className="text-xs text-muted-foreground">{taskStatus(task)}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!denied && query.hasNextPage && <Button type="button" className="w-full px-2 py-1 text-xs" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>加载更多</Button>}
    </div>
  )
}
