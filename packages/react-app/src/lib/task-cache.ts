// Shared cache-scope helpers: a task command changes the task view, its list/recent rows and every derived panel.
// Keeping the key set in one place prevents a newly added query from being left stale after a command.
import type { QueryClient } from '@tanstack/react-query'
import {
  contextKey, deliveryKey, historyKey, recentTasksBaseKey, taskKey, taskListBaseKey, timelineKey,
} from '../features/task-detail/query-keys.js'

export interface TaskCacheScope {
  taskId: string
  workspaceId?: string | undefined
  sessionId?: string | undefined
}

// A newly accepted task has no selection yet; only the workspace list and recent rows need refreshing.
export function invalidateTaskLists(cache: QueryClient, workspaceId: string): Promise<unknown> {
  return Promise.all([
    cache.invalidateQueries({ queryKey: taskListBaseKey(workspaceId) }),
    cache.invalidateQueries({ queryKey: recentTasksBaseKey }),
  ])
}

export function invalidateTaskViews(cache: QueryClient, scope: TaskCacheScope): Promise<unknown> {
  const { taskId, workspaceId } = scope
  const jobs = [
    cache.invalidateQueries({ queryKey: taskKey(taskId) }),
    cache.invalidateQueries({ queryKey: recentTasksBaseKey }),
    cache.invalidateQueries({ queryKey: deliveryKey(taskId) }),
    cache.invalidateQueries({ queryKey: timelineKey(taskId) }),
    cache.invalidateQueries({ queryKey: contextKey(taskId) }),
  ]
  if (workspaceId) jobs.push(cache.invalidateQueries({ queryKey: taskListBaseKey(workspaceId) }))
  return Promise.all(jobs)
}

// Access revocation removes cached bodies instead of refetching them, so a stale task never reappears from cache.
export function removeTaskViews(cache: QueryClient, scope: TaskCacheScope): Promise<unknown> {
  const { taskId, workspaceId, sessionId } = scope
  const jobs = [
    Promise.resolve(cache.removeQueries({ queryKey: taskKey(taskId) })),
    Promise.resolve(cache.removeQueries({ queryKey: deliveryKey(taskId) })),
    Promise.resolve(cache.removeQueries({ queryKey: timelineKey(taskId) })),
    Promise.resolve(cache.removeQueries({ queryKey: contextKey(taskId) })),
  ]
  if (sessionId) jobs.push(Promise.resolve(cache.removeQueries({ queryKey: historyKey(sessionId) })))
  if (workspaceId) jobs.push(cache.invalidateQueries({ queryKey: taskListBaseKey(workspaceId) }))
  jobs.push(cache.invalidateQueries({ queryKey: recentTasksBaseKey }))
  return Promise.all(jobs)
}
