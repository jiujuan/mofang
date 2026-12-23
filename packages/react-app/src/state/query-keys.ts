import type { TaskFilterStatus, WorkbenchOverviewTab } from '@mofang/contracts/public'

export interface TaskQueryFilterKey {
  status?: TaskFilterStatus | undefined
  agent_id?: string | undefined
  updated_after?: string | undefined
  updated_before?: string | undefined
}

// Single React Query key factory: every feature reads keys from here so cache scopes cannot drift.
export const queryKeys = {
  identity: ['identity', 'current'] as const,
  platformStatus: ['platform', 'status'] as const,
  agentsList: ['agents', 'list'] as const,
  agentSummary: (agentId: string, agentVersionId: string) => ['agents', agentId, agentVersionId, 'run-summary'] as const,
  agents: {
    listBase: ['agents', 'list'] as const,
    list: (status: string) => ['agents', 'list', status] as const,
    detailBase: ['agents', 'detail'] as const,
    detail: (agentId: string | undefined, versionId?: string | undefined) =>
      ['agents', 'detail', agentId ?? '', versionId ?? 'current'] as const,
    versionsBase: ['agents', 'versions'] as const,
    versions: (agentId: string | undefined) => ['agents', 'versions', agentId ?? ''] as const,
    runtimeOptions: ['agents', 'catalog', 'runtime-options'] as const,
  },
  toolsList: ['tools', 'list'] as const,
  workspacesList: ['workspaces', 'list'] as const,
  workspaceDirectory: (workspaceId: string | undefined) => ['workspaces', 'directory', workspaceId] as const,
  tasks: {
    listBase: (workspace: string | undefined) => ['tasks', 'list', workspace] as const,
    list: (workspace: string | undefined, query?: string | undefined, filter?: TaskQueryFilterKey) =>
      ['tasks', 'list', workspace, query, filter] as const,
    recentBase: ['tasks', 'recent'] as const,
    recent: (query?: string | undefined, filter?: TaskQueryFilterKey) => ['tasks', 'recent', query, filter] as const,
    detail: (id: string | undefined) => ['tasks', 'detail', id] as const,
    timeline: (id: string | undefined) => ['tasks', 'timeline', id] as const,
    context: (id: string | undefined) => ['tasks', 'context', id] as const,
    workspaceChanges: (executionId: string | undefined) => ['tasks', 'workspace-changes', executionId] as const,
    workspaceChangePreview: (changesetId: string | undefined, key: string) =>
      ['tasks', 'workspace-change-preview', changesetId, key] as const,
  },
  deliveries: {
    list: (taskId: string | undefined) => ['deliveries', taskId] as const,
  },
  artifacts: {
    previewPrefix: ['artifacts', 'preview'] as const,
    preview: (id: string | undefined) => ['artifacts', 'preview', id] as const,
  },
  runtime: {
    overview: ['runtime', 'overview'] as const,
    diagnostics: (id: string | undefined) => ['runtime', 'diagnostics', id] as const,
  },
  approvals: {
    list: ['approvals', 'list'] as const,
  },
  workbench: {
    overviewBase: ['workbench', 'overview'] as const,
    overview: (tab: WorkbenchOverviewTab) => ['workbench', 'overview', tab] as const,
  },
  audit: {
    listBase: ['audit', 'list'] as const,
    list: (filter: { operation?: string | undefined; since?: number | undefined; until?: number | undefined }) =>
      ['audit', 'list', filter] as const,
  },
  sessions: {
    history: (session: string | undefined) => ['sessions', 'history', session] as const,
  },
} as const

export const taskListBaseKey = queryKeys.tasks.listBase
export const taskListKey = queryKeys.tasks.list
export const recentTasksBaseKey = queryKeys.tasks.recentBase
export const recentTasksKey = queryKeys.tasks.recent
export const taskKey = queryKeys.tasks.detail
export const deliveryKey = queryKeys.deliveries.list
export const timelineKey = queryKeys.tasks.timeline
export const contextKey = queryKeys.tasks.context
export const diagnosticKey = queryKeys.runtime.diagnostics
export const historyKey = queryKeys.sessions.history
