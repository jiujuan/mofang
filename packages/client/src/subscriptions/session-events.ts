// Transport-neutral session watcher: push hints wake reads immediately, while polling reconciles
// missed hints. Streaming turns use a shorter fallback and a larger page without changing the
// IPC/SSE hint channels or the session event contract.
import { apiErrorSchema } from '@mofang/contracts/public'
import type { ApiError, SessionFrame, SessionWatch } from '@mofang/contracts/public'
import type { PlatformClient } from '../index.js'

export type SessionChangeSubscribe = (listener: (sessionId: string) => void) => () => void

export interface StreamingPollOptions {
  fallbackMs: number
  /** Bounded by pageLimitSchema (max 100). */
  limit: number
}

const defaultStreamingPoll: StreamingPollOptions = { fallbackMs: 600, limit: 100 }
const streamingEventTypes = new Set(['assistant.answer', 'assistant.thinking'])
const terminalEventTypes = new Set(['runtime.finished', 'runtime.failed', 'delivery.updated', 'task.accepted', 'task.retried'])
const terminalExecutionStates = new Set(['Delivered', 'Failed', 'Interrupted', 'Cancelled'])

function isStreamingFrame(frame: SessionFrame): boolean | undefined {
  if (frame.kind !== 'event') return false
  const event = frame.event
  if (streamingEventTypes.has(event.event_type)) return true
  if (terminalEventTypes.has(event.event_type)) return false
  if (event.event_type === 'execution.state_changed') {
    const state = (event.payload as unknown as { execution_state?: unknown } | undefined)?.execution_state
    if (typeof state === 'string' && terminalExecutionStates.has(state)) return false
  }
  return undefined
}

export function createSessionWatcher(
  read: PlatformClient['listSessionEvents'],
  subscribe?: SessionChangeSubscribe,
  fallbackMs = subscribe ? 2000 : 450,
  streaming: StreamingPollOptions = defaultStreamingPoll,
): PlatformClient['watchSession'] {
  return (input: SessionWatch, onFrame: (frame: SessionFrame) => void) => {
    let closed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let cursor = input.after_event_id
    let sequence = 0
    let errorCode: string | undefined
    let running = false
    let queued = false
    let inStream = false
    const cancelTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
    const schedule = (ms: number) => {
      if (closed) return
      cancelTimer()
      timer = setTimeout(poll, ms)
    }
    function fail(error: ApiError) {
      if (closed) return
      if (['SESSION_EXPIRED', 'RESOURCE_NOT_FOUND', 'ACCESS_DENIED'].includes(error.code)) {
        closed = true
        onFrame({ kind: 'access_revoked', reason: error.message })
        return
      }
      if (errorCode !== error.code) onFrame({ kind: 'error', error })
      errorCode = error.code
      schedule(1000)
    }
    async function follow() {
      const data = await read({
        session_id: input.session_id,
        ...(cursor ? { after_event_id: cursor } : {}),
        ...(inStream ? { limit: streaming.limit } : {}),
      })
      if (closed) return
      if (errorCode) onFrame({ kind: 'heartbeat' })
      errorCode = undefined
      let pendingGapCursor: { event_id: string; sequence: number } | undefined
      for (const frame of data.frames) {
        if (closed) return
        const streamState = isStreamingFrame(frame)
        if (streamState !== undefined) inStream = streamState
        if (frame.kind === 'event') {
          const next = { event_id: frame.event.event_id, sequence: frame.event.sequence }
          if (next.sequence <= sequence) continue
          sequence = next.sequence
          cursor = next.event_id
          pendingGapCursor = undefined
          onFrame(frame)
        } else {
          if (frame.to_sequence < sequence) continue
          sequence = Math.max(sequence, frame.to_sequence)
          pendingGapCursor = frame.snapshot.event_cursor
          onFrame(frame)
        }
      }
      // A gap-only response carries the trusted snapshot cursor; continue from that high watermark
      // so the same missing range is not requested forever.
      if (pendingGapCursor) {
        cursor = pendingGapCursor.event_id
        sequence = Math.max(sequence, pendingGapCursor.sequence)
      }
      schedule(data.next_cursor ? 0 : inStream ? streaming.fallbackMs : fallbackMs)
    }
    function poll() {
      if (closed) return
      if (running) {
        queued = true
        return
      }
      running = true
      cancelTimer()
      void follow().catch((error: unknown) => {
        const parsed = apiErrorSchema.safeParse(error)
        fail(parsed.success ? parsed.data : {
          code: 'PLATFORM_UNAVAILABLE', phase: 'transport', message: '无法读取任务事件。', diagnostic_id: crypto.randomUUID(),
        })
      }).finally(() => {
        running = false
        if (queued && !closed) {
          queued = false
          poll()
        }
      })
    }
    let unsubscribe: (() => void) | undefined
    if (subscribe) {
      try {
        unsubscribe = subscribe(sessionId => {
          if (closed || sessionId !== input.session_id) return
          if (running) {
            queued = true
            return
          }
          poll()
        })
      } catch {
        unsubscribe = undefined
      }
    }
    poll()
    return () => {
      closed = true
      cancelTimer()
      try {
        unsubscribe?.()
      } catch {
        // The transport may already be gone; closing stays idempotent.
      }
    }
  }
}
