// Shared cache-scope helpers: a task command changes the task view, its list/recent rows and every derived panel.
// Keeping the key set in one place prevents a newly added query from being left stale after a command.
import type { QueryClient } from '@tanstack/react-query'
import { queryKeys } from './query-keys.js'

export interface TaskCacheScope {
  taskId: string
  workspaceId?: string | undefined
  sessionId?: string | undefined
}

// A newly accepted task has no selection yet; only the workspace list and recent rows need refreshing.
export function invalidateTaskLists(cache: QueryClient, workspaceId: string): Promise<unknown> {
  return Promise.all([
    cache.invalidateQueries({ queryKey: queryKeys.tasks.listBase(workspaceId) }),
    cache.invalidateQueries({ queryKey: queryKeys.tasks.recentBase }),
    cache.invalidateQueries({ queryKey: queryKeys.workbench.overviewBase }),
  ])
}

export function invalidateTaskViews(cache: QueryClient, scope: TaskCacheScope): Promise<unknown> {
  const { taskId, workspaceId } = scope
  const jobs = [
    cache.invalidateQueries({ queryKey: queryKeys.tasks.detail(taskId) }),
    cache.invalidateQueries({ queryKey: queryKeys.tasks.recentBase }),
    cache.invalidateQueries({ queryKey: queryKeys.deliveries.list(taskId) }),
    cache.invalidateQueries({ queryKey: queryKeys.tasks.timeline(taskId) }),
    cache.invalidateQueries({ queryKey: queryKeys.tasks.context(taskId) }),
    cache.invalidateQueries({ queryKey: queryKeys.workbench.overviewBase }),
  ]
  if (workspaceId) jobs.push(cache.invalidateQueries({ queryKey: queryKeys.tasks.listBase(workspaceId) }))
  return Promise.all(jobs)
}

// Access revocation removes cached bodies instead of refetching them, so a stale task never reappears from cache.
export function removeTaskViews(cache: QueryClient, scope: TaskCacheScope): Promise<unknown> {
  const { taskId, workspaceId, sessionId } = scope
  const jobs = [
    Promise.resolve(cache.removeQueries({ queryKey: queryKeys.tasks.detail(taskId) })),
    Promise.resolve(cache.removeQueries({ queryKey: queryKeys.deliveries.list(taskId) })),
    Promise.resolve(cache.removeQueries({ queryKey: queryKeys.tasks.timeline(taskId) })),
    Promise.resolve(cache.removeQueries({ queryKey: queryKeys.tasks.context(taskId) })),
  ]
  if (sessionId) jobs.push(Promise.resolve(cache.removeQueries({ queryKey: queryKeys.sessions.history(sessionId) })))
  if (workspaceId) jobs.push(cache.invalidateQueries({ queryKey: queryKeys.tasks.listBase(workspaceId) }))
  jobs.push(cache.invalidateQueries({ queryKey: queryKeys.tasks.recentBase }))
  jobs.push(cache.invalidateQueries({ queryKey: queryKeys.workbench.overviewBase }))
  return Promise.all(jobs)
}
