import { useEffect, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import { apiErrorSchema } from '@mofang/contracts/public'
import type { SessionFrame, TaskView } from '@mofang/contracts/public'
import { mergeEvents, newestSnapshot } from './task-progress.js'

type EventFrame = Extract<SessionFrame, { kind: 'event' }>
export const taskListKey = (workspace: string | undefined) => ['tasks', 'list', workspace] as const
export const recentTasksKey = ['tasks', 'recent'] as const
export const taskKey = (id: string | undefined) => ['tasks', 'detail', id] as const
export const deliveryKey = (id: string | undefined) => ['deliveries', id] as const
export const timelineKey = (id: string | undefined) => ['tasks', 'timeline', id] as const
export const contextKey = (id: string | undefined) => ['tasks', 'context', id] as const
export const diagnosticKey = (id: string | undefined) => ['runtime', 'diagnostics', id] as const
const historyKey = (session: string | undefined) => ['sessions', 'history', session] as const

export function taskAccessError(error: unknown) {
  const parsed = apiErrorSchema.safeParse(error)
  if (parsed.success && ['SESSION_EXPIRED', 'RESOURCE_NOT_FOUND', 'ACCESS_DENIED'].includes(parsed.data.code)) {
    return parsed.data.message
  }
}

export function useTaskList(client: PlatformClient, workspace: string | undefined) {
  return useInfiniteQuery({
    queryKey: taskListKey(workspace), enabled: !!workspace, initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      if (!workspace) throw new Error('Missing workspace')
      return client.listTasks({ workspace_id: workspace, ...(pageParam ? { cursor: pageParam } : {}) })
    },
    getNextPageParam: page => page.next_cursor,
    retry: false,
    refetchInterval: query => query.state.data?.pages.some(page => page.items.some(task => task.task_result === 'pending')) ? 1500 : false,
  })
}

export function useRecentTasks(client: PlatformClient, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: recentTasksKey, enabled, initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => client.listRecentTasks({ limit: 10, ...(pageParam ? { cursor: pageParam } : {}) }),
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
    const data = await client.listSessionEvents({ session_id: task.session_id, ...(after ? { after_event_id: after } : {}) })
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

export function useTaskDetail(client: PlatformClient, workspace: string | undefined, id: string | undefined) {
  const cache = useQueryClient()
  const [scopedStream, setScopedStream] = useState<{ id: string | undefined; state: StreamState }>()
  const stream = scopedStream?.id === id ? scopedStream?.state ?? initialStream : initialStream
  const setStream = (apply: (previous: StreamState) => StreamState) => {
    setScopedStream(previous => ({ id, state: apply(previous?.id === id ? previous?.state ?? initialStream : initialStream) }))
  }
  const [retry, setRetry] = useState(0)
  const query = useQuery({
    queryKey: taskKey(id), enabled: !!workspace && !!id, retry: false,
    async queryFn() {
      if (!id || !workspace) throw new Error('Missing task selection')
      const snapshot = await client.getTask({ task_id: id })
      if (snapshot.workspace_id !== workspace || snapshot.task_id !== id) throw new Error('Task does not belong to this workspace')
      return snapshot
    },
    structuralSharing: (previous, next) => newestSnapshot(previous as TaskView | undefined, next as TaskView),
  })
  const revoked = stream.revoked ?? taskAccessError(query.error)
  const task = revoked || query.data?.workspace_id !== workspace ? undefined : query.data
  const session = task?.session_id
  const history = useQuery({
    queryKey: historyKey(session), enabled: !!task, retry: false,
    queryFn: ({ signal }) => {
      if (!task) throw new Error('Missing task')
      return loadHistory(client, task, signal)
    },
  })
  useEffect(() => {
    if (!session || !id || !workspace) return
    const initial = cache.getQueryData<TaskView>(taskKey(id))
    if (!initial) return
    let revision = initial.revision
    function refresh() {
      void cache.invalidateQueries({ queryKey: taskKey(id) })
      void cache.invalidateQueries({ queryKey: taskListKey(workspace) })
      void cache.invalidateQueries({ queryKey: recentTasksKey })
      void cache.invalidateQueries({ queryKey: deliveryKey(id) })
      void cache.invalidateQueries({ queryKey: timelineKey(id) })
      void cache.invalidateQueries({ queryKey: contextKey(id) })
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
          cache.setQueryData<TaskView>(taskKey(id), previous => newestSnapshot(previous, frame.snapshot))
          if (frame.kind === 'gap') setStream(previous => ({ ...previous, gap: true }))
          revision = Math.max(revision, frame.snapshot.revision)
          refresh()
          break
        case 'access_revoked':
          setStream(() => ({ ...initialStream, revoked: frame.reason }))
          cache.removeQueries({ queryKey: taskKey(id) })
          cache.removeQueries({ queryKey: historyKey(session) })
          cache.removeQueries({ queryKey: deliveryKey(id) })
          cache.removeQueries({ queryKey: timelineKey(id) })
          cache.removeQueries({ queryKey: contextKey(id) })
          void cache.invalidateQueries({ queryKey: taskListKey(workspace) })
          void cache.invalidateQueries({ queryKey: recentTasksKey })
          break
        case 'error':
          setStream(previous => ({ ...previous, error: frame.error.message + ' 诊断编号 ' + frame.error.diagnostic_id }))
          break
        case 'heartbeat':
          setStream(({ events, gap }) => ({ events, gap }))
          refresh()
          break
      }
    })
  }, [cache, client, id, retry, session, workspace])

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
