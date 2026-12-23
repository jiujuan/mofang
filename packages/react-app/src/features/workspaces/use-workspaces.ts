import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import type { Workspace } from '@mofang/contracts/public'
import { queryKeys } from '../../state/query-keys.js'
import { usePlatformClient } from '../../state/platform-context.js'

const workspaceKey = queryKeys.workspacesList
const selectionKey = 'mofang:last-workspace'

export type WorkspaceListItem = Awaited<ReturnType<PlatformClient['listWorkspaces']>>['items'][number]

async function readWorkspaces(client: PlatformClient, signal: AbortSignal) {
  const workspaces: WorkspaceListItem[] = []
  let cursor: string | null = null
  do {
    signal.throwIfAborted()
    const page = await client.listWorkspaces(cursor ? { cursor, limit: 100 } : { limit: 100 })
    workspaces.push(...page.items)
    cursor = page.next_cursor
  } while (cursor)
  return workspaces
}

function readSelection() {
  try {
    return localStorage.getItem(selectionKey)
  } catch {
    return null
  }
}

export function useWorkspaces(enabled: boolean) {
  const client = usePlatformClient()
  const queries = useQueryClient()
  const [selectedId, select] = useState(readSelection)
  const query = useQuery({
    queryKey: workspaceKey, enabled, retry: false,
    queryFn: ({ signal }) => readWorkspaces(client, signal),
  })
  const selected = query.data?.find(item => item.workspace_id === selectedId)
    ?? query.data?.find(item => item.is_default && !item.archived_at)
    ?? query.data?.find(item => !item.archived_at)
    ?? query.data?.[0]
  const validId = selected?.workspace_id ?? null

  // 有效选择在渲染时派生（见上面的回退链），effect 只负责把它写回本机偏好。
  useEffect(() => {
    if (!enabled || !query.isSuccess) return
    try {
      if (validId) localStorage.setItem(selectionKey, validId)
      else localStorage.removeItem(selectionKey)
    } catch {
      // The workbench can still switch spaces without local preferences.
    }
  }, [enabled, query.isSuccess, validId])

  async function accept(workspace: Workspace, created: boolean) {
    await queries.cancelQueries({ queryKey: workspaceKey, exact: true })
    queries.setQueryData<WorkspaceListItem[]>(workspaceKey, (current = []) => {
      const previous = current.find(item => item.workspace_id === workspace.workspace_id)
      if (!previous) return [...current, { ...workspace, task_count: 0, delivered_count: 0 }]
      if (previous.revision > workspace.revision) return current
      return current.map(item => item === previous ? { ...item, ...workspace } : item)
    })
    if (created) select(workspace.workspace_id)
    void queries.invalidateQueries({ queryKey: workspaceKey, exact: true })
  }

  return {
    query, selected, select, accept,
    async refresh() {
      const latest = await query.refetch({ throwOnError: true })
      return latest.data ?? []
    },
  }
}
