// React Query key definitions. Kept separate from hooks so cache helpers can share them without a module cycle.
export const taskListBaseKey = (workspace: string | undefined) => ['tasks', 'list', workspace] as const
export const taskListKey = (workspace: string | undefined, query?: string | undefined) => ['tasks', 'list', workspace, query] as const
export const recentTasksBaseKey = ['tasks', 'recent'] as const
export const recentTasksKey = (query?: string | undefined) => ['tasks', 'recent', query] as const
export const taskKey = (id: string | undefined) => ['tasks', 'detail', id] as const
export const deliveryKey = (id: string | undefined) => ['deliveries', id] as const
export const timelineKey = (id: string | undefined) => ['tasks', 'timeline', id] as const
export const contextKey = (id: string | undefined) => ['tasks', 'context', id] as const
export const diagnosticKey = (id: string | undefined) => ['runtime', 'diagnostics', id] as const
export const historyKey = (session: string | undefined) => ['sessions', 'history', session] as const
