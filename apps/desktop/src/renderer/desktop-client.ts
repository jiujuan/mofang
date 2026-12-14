import type { SessionFrame } from '@mofang/contracts/public'
import type { DesktopBridge, DesktopClient, DesktopResult } from '../bridge/public-api.js'

async function unwrap<T>(result: Promise<DesktopResult<T>>): Promise<T> {
  const reply = await result
  if (reply.ok) return reply.data
  throw Object.assign(new Error(reply.error.message), reply.error, { request_id: reply.request_id, trace_id: reply.trace_id })
}

export function createDesktopClient(bridge: DesktopBridge): DesktopClient {
  return {
    getStatus: () => unwrap(bridge.getStatus()),
    getCapabilities: () => unwrap(bridge.getCapabilities()),
    listWorkspaces: input => unwrap(bridge.listWorkspaces(input)),
    listAgents: input => unwrap(bridge.listAgents(input)),
    getAgentRunSummary: input => unwrap(bridge.getAgentRunSummary(input)),
    submitTask: (input, metadata) => unwrap(bridge.submitTask(input, metadata)),
    listTasks: input => unwrap(bridge.listTasks(input)),
    getTask: input => unwrap(bridge.getTask(input)),
    cancelTask: (input, metadata) => unwrap(bridge.cancelTask(input, metadata)),
    inspectTask: input => unwrap(bridge.inspectTask(input)),
    listSessionEvents: input => unwrap(bridge.listSessionEvents(input)),
    listDeliveries: input => unwrap(bridge.listDeliveries(input)),
    previewArtifact: input => unwrap(bridge.previewArtifact(input)),
    saveArtifactAs: input => unwrap(bridge.saveArtifactAs(input)),
    watchSession(input, onFrame) {
      let closed = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let cursor = input.after_event_id
      let lastSequence = 0
      let lastError: string | undefined
      async function follow() {
        const reply = await bridge.listSessionEvents({
          session_id: input.session_id, ...(cursor ? { after_event_id: cursor } : {}),
        })
        if (closed) return
        if (reply.ok) {
          if (lastError && !reply.data.frames.length) onFrame({ kind: 'heartbeat' })
          lastError = undefined
          for (const frame of reply.data.frames) {
            if (closed) return
            if (frame.kind === 'event' && frame.event.sequence <= lastSequence) continue
            const next = frame.kind === 'event' ? frame.event : frame.snapshot.event_cursor
            lastSequence = next.sequence
            cursor = next.event_id
            onFrame(frame)
          }
          if (!closed) timer = setTimeout(poll, reply.data.next_cursor ? 0 : 450)
          return
        }
        const { error } = reply
        if (['SESSION_EXPIRED', 'RESOURCE_NOT_FOUND', 'ACCESS_DENIED'].includes(error.code)) {
          closed = true
          onFrame({ kind: 'access_revoked', reason: error.message })
          return
        }
        if (lastError !== error.code) onFrame({ kind: 'error', error })
        lastError = error.code
        if (!closed) timer = setTimeout(poll, 1000)
      }
      function poll() {
        void follow().catch(() => {
          if (closed) return
          const frame: SessionFrame = { kind: 'error', error: {
            code: 'PLATFORM_UNAVAILABLE', phase: 'transport', message: '无法读取任务事件。', diagnostic_id: crypto.randomUUID(),
          } }
          if (lastError !== frame.error.code) onFrame(frame)
          lastError = frame.error.code
          if (!closed) timer = setTimeout(poll, 1000)
        })
      }
      poll()
      return () => {
        closed = true
        clearTimeout(timer)
      }
    },
    createWorkspace: (input, metadata) => unwrap(bridge.createWorkspace(input, metadata)),
    renameWorkspace: (input, metadata) => unwrap(bridge.renameWorkspace(input, metadata)),
    lookupRequest: input => unwrap(bridge.lookupRequest(input)),
  }
}
