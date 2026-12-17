import { useState } from 'react'
import { ChevronsUp, Ellipsis } from 'lucide-react'
import type { PlatformClient } from '@mofang/client'
import { Button } from '../../ui/button.js'
import { TaskRow } from './task-list.js'
import { taskEmptyMessage, taskSearchTotal } from './task-search.js'
import { useRecentTasks } from './use-tasks.js'

const pageSize = 10

interface RecentTasksProps {
  client: PlatformClient
  selectedId: string | undefined
  search?: string | undefined
  onSelect(workspaceId: string, taskId: string): void
}

export function RecentTasks({ client, selectedId, search, onSelect }: RecentTasksProps) {
  const query = useRecentTasks(client, true, search)
  const [visible, setVisible] = useState(pageSize)
  const tasks = query.data?.pages.flatMap(page => page.items) ?? []
  const unique = [...new Map(tasks.map(task => [task.task_id, task])).values()]
  const shown = unique.slice(0, visible)
  const canMore = unique.length > shown.length || query.hasNextPage
  const canCollapse = shown.length > pageSize
  const total = query.data?.pages.at(-1)?.total

  async function showMore() {
    if (unique.length <= visible && query.hasNextPage) {
      try {
        await query.fetchNextPage()
      } catch {
        return
      }
    }
    setVisible(value => value + pageSize)
  }

  return (
    <div className="space-y-0.5">
      {query.isPending && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">正在加载任务…</p>}
      {query.isError && !unique.length && (
        <div className="px-2 py-1 text-xs">
          <p role="alert">最近任务读取失败。</p>
          <Button type="button" className="mt-1 px-2 py-1 text-xs" onClick={() => void query.refetch()}>重试</Button>
        </div>
      )}
      {search && query.isSuccess && (
        <p role="status" data-search-total={total} className="px-2 py-1 text-[11px] text-muted-foreground">
          {taskSearchTotal(total, unique.length)}
        </p>
      )}
      {query.isSuccess && !unique.length && (
        <p className="px-2 py-1 text-xs text-muted-foreground">{taskEmptyMessage(!!search)}</p>
      )}
      {!!unique.length && (
        <ul aria-label="最近任务列表" className="space-y-0.5">
          {shown.map(task => (
            <li key={task.task_id}>
              <TaskRow task={task} selected={selectedId === task.task_id} onSelect={() => onSelect(task.workspace_id, task.task_id)} />
            </li>
          ))}
        </ul>
      )}
      {(canMore || canCollapse) && (
        <div className="flex items-center justify-between gap-1">
          {canMore && (
            <Button type="button" className="px-2 py-1 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
              disabled={query.isFetchingNextPage} onClick={() => void showMore()}>
              更多 <Ellipsis size={14} aria-hidden />
            </Button>
          )}
          {canCollapse && (
            <Button type="button" className="ml-auto px-2 py-1 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
              onClick={() => setVisible(pageSize)}>
              收起 <ChevronsUp size={14} aria-hidden />
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
