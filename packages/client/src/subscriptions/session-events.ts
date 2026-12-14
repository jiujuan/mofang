import { apiErrorSchema } from '@mofang/contracts/public'
import type { ApiError, SessionFrame, SessionWatch } from '@mofang/contracts/public'
import type { PlatformClient } from '../index.js'

export function createSessionWatcher(read: PlatformClient['listSessionEvents']): PlatformClient['watchSession'] {
  return (input: SessionWatch, onFrame: (frame: SessionFrame) => void) => {
    let closed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let cursor = input.after_event_id
    let sequence = 0
    let errorCode: string | undefined
    const schedule = (ms: number) => { if (!closed) timer = setTimeout(poll, ms) }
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
      const data = await read({ session_id: input.session_id, ...(cursor ? { after_event_id: cursor } : {}) })
      if (closed) return
      if (errorCode) onFrame({ kind: 'heartbeat' })
      errorCode = undefined
      for (const frame of data.frames) {
        if (closed) return
        const next = frame.kind === 'event' ? frame.event : frame.snapshot.event_cursor
        if (next.sequence < sequence || (frame.kind === 'event' && next.sequence === sequence)) continue
        sequence = next.sequence
        cursor = next.event_id
        onFrame(frame)
      }
      schedule(data.next_cursor ? 0 : 450)
    }
    function poll() {
      void follow().catch((error: unknown) => {
        const parsed = apiErrorSchema.safeParse(error)
        fail(parsed.success ? parsed.data : {
          code: 'PLATFORM_UNAVAILABLE', phase: 'transport', message: '无法读取任务事件。', diagnostic_id: crypto.randomUUID(),
        })
      })
    }
    poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }
}
