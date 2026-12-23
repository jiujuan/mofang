import { useCallback, useEffect, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import type { SessionFrame, TaskView } from '@mofang/contracts/public'
import { parseApiError, withDiagnostic } from '../../lib/command-error.js'
import { invalidateTaskViews, removeTaskViews } from '../../state/task-cache.js'
import { queryKeys, type TaskQueryFilterKey } from '../../state/query-keys.js'
import { usePlatformClient } from '../../state/platform-context.js'
import { mergeEvents, newestSnapshot } from './task-progress.js'

type EventFrame = Extract<SessionFrame, { kind: 'event' }>

export function taskAccessError(error: unknown) {
  const apiError = parseApiError(error)
  if (apiError && ['SESSION_EXPIRED', 'RESOURCE_NOT_FOUND', 'ACCESS_DENIED'].includes(apiError.code)) {
    return apiError.message
  }
}

function definedFilter(filter: TaskQueryFilterKey | undefined): TaskQueryFilterKey {
  if (!filter) return {}
  return {
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.agent_id ? { agent_id: filter.agent_id } : {}),
    ...(filter.updated_after ? { updated_after: filter.updated_after } : {}),
    ...(filter.updated_before ? { updated_before: filter.updated_before } : {}),
  }
}

export function useTaskList(
  workspace: string | undefined, query?: string | undefined, enabled = true, filter?: TaskQueryFilterKey,
) {
  const client = usePlatformClient()
  const cleanFilter = definedFilter(filter)
  return useInfiniteQuery({
    queryKey: queryKeys.tasks.list(workspace, query, cleanFilter), enabled: enabled && !!workspace, initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      if (!workspace) throw new Error('Missing workspace')
      return client.listTasks({
        workspace_id: workspace,
        ...(pageParam ? { cursor: pageParam } : {}),
        ...(query ? { query } : {}),
        ...cleanFilter,
      })
    },
    getNextPageParam: page => page.next_cursor,
    retry: false,
    refetchInterval: query => query.state.data?.pages.some(page => page.items.some(task => task.task_result === 'pending')) ? 1500 : false,
  })
}

export function useRecentTasks(enabled: boolean, query?: string | undefined, filter?: TaskQueryFilterKey) {
  const client = usePlatformClient()
  const cleanFilter = definedFilter(filter)
  return useInfiniteQuery({
    queryKey: queryKeys.tasks.recent(query, cleanFilter), enabled, initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => client.listRecentTasks({
      limit: 10,
      ...(pageParam ? { cursor: pageParam } : {}),
      ...(query ? { query } : {}),
      ...cleanFilter,
    }),
    getNextPageParam: page => page.next_cursor,
    retry: false,
    refetchInterval: query => query.state.data?.pages.some(page => page.items.some(task => task.task_result === 'pending')) ? 1500 : false,
  })
}

async function loadHistory(client: PlatformClient, task: TaskView, signal: AbortSignal) {
  const events: EventFrame[] = []
  let after: string | undefined
  let through: number | undefined
  let gap = false
  do {
    signal.throwIfAborted()
    const data = await client.listSessionEvents({
      session_id: task.session_id, ...(after ? { after_event_id: after } : {}), limit: 100,
    })
    through ??= data.high_watermark.sequence
    for (const frame of data.frames) {
      if (frame.kind === 'gap') gap = true
      else if (frame.event.sequence <= through) events.push(frame)
    }
    after = !gap && data.next_cursor && data.next_cursor.sequence < through ? data.next_cursor.event_id : undefined
  } while (after)
  return { events, gap }
}

interface StreamState {
  events: EventFrame[]
  gap: boolean
  error?: string
  revoked?: string
}
const initialStream: StreamState = { events: [], gap: false }

export function useTaskDetail(workspace: string | undefined, id: string | undefined, enabled = true) {
  const client = usePlatformClient()
  const cache = useQueryClient()
  const [scopedStream, setScopedStream] = useState<{ id: string | undefined; state: StreamState }>()
  const stream = scopedStream?.id === id ? scopedStream?.state ?? initialStream : initialStream
  // 按 id 保持稳定，订阅 effect 才能把它列进依赖而不会每次渲染都重新订阅。
  const setStream = useCallback((apply: (previous: StreamState) => StreamState) => {
    setScopedStream(previous => ({ id, state: apply(previous?.id === id ? previous?.state ?? initialStream : initialStream) }))
  }, [id])
  const [retry, setRetry] = useState(0)
  const query = useQuery({
    queryKey: queryKeys.tasks.detail(id), enabled: enabled && !!workspace && !!id, retry: false,
    async queryFn() {
      if (!id || !workspace) throw new Error('Missing task selection')
      const snapshot = await client.getTask({ task_id: id })
      if (snapshot.workspace_id !== workspace || snapshot.task_id !== id) throw new Error('Task does not belong to this workspace')
      return snapshot
    },
    structuralSharing: (previous, next) => newestSnapshot(previous as TaskView | undefined, next as TaskView),
  })
  const revoked = stream.revoked ?? taskAccessError(query.error)
  const task = !enabled || revoked || query.data?.workspace_id !== workspace ? undefined : query.data
  const session = task?.session_id
  const history = useQuery({
    queryKey: queryKeys.sessions.history(session), enabled: enabled && !!task, retry: false,
    queryFn: ({ signal }) => {
      if (!task) throw new Error('Missing task')
      return loadHistory(client, task, signal)
    },
  })
  useEffect(() => {
    if (!enabled || !session || !id || !workspace) return
    const taskId = id
    const scope = { taskId, workspaceId: workspace }
    const initial = cache.getQueryData<TaskView>(queryKeys.tasks.detail(taskId))
    if (!initial) return
    let revision = initial.revision
    function refresh() {
      void invalidateTaskViews(cache, scope)
    }
    // Continuation turns share the task session, so frames from any execution of this task belong to the open conversation.
    return client.watchSession({ session_id: session, after_event_id: initial.event_cursor.event_id }, frame => {
      switch (frame.kind) {
        case 'event':
          if (frame.event.session_id !== session || frame.event.task_id !== id) return
          setStream(previous => ({ ...previous, events: mergeEvents(previous.events, [frame]) }))
          if (frame.task_revision > revision) {
            revision = frame.task_revision
            refresh()
          }
          break
        case 'gap':
        case 'snapshot':
          if (frame.snapshot.session_id !== session || frame.snapshot.task_id !== id ||
              frame.snapshot.workspace_id !== workspace) return
          cache.setQueryData<TaskView>(queryKeys.tasks.detail(taskId), previous => newestSnapshot(previous, frame.snapshot))
          if (frame.kind === 'gap') setStream(previous => ({ ...previous, gap: true }))
          revision = Math.max(revision, frame.snapshot.revision)
          refresh()
          break
        case 'access_revoked':
          setStream(() => ({ ...initialStream, revoked: frame.reason }))
          void removeTaskViews(cache, { ...scope, sessionId: session })
          break
        case 'error':
          setStream(previous => ({ ...previous, error: withDiagnostic(frame.error.message, frame.error.diagnostic_id) }))
          break
        case 'heartbeat':
          setStream(({ events, gap }) => ({ events, gap }))
          refresh()
          break
      }
    })
  }, [cache, client, enabled, id, retry, session, setStream, workspace])

  return {
    query, task, stream, revoked,
    events: mergeEvents(history.data?.events ?? [], stream.events),
    historyIncomplete: stream.gap || !!history.data?.gap,
    historyError: history.isError,
    retryHistory: () => void history.refetch(),
    async reconnect() {
      const latest = await query.refetch()
      if (!latest.isSuccess) return
      setScopedStream(previous => previous?.id === id && previous
        ? { id, state: { events: previous.state.events, gap: previous.state.gap } } : previous)
      setRetry(value => value + 1)
    },
  }
}
