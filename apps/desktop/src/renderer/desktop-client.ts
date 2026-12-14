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
    createWorkspace: (input, metadata) => unwrap(bridge.createWorkspace(input, metadata)),
    renameWorkspace: (input, metadata) => unwrap(bridge.renameWorkspace(input, metadata)),
    lookupRequest: input => unwrap(bridge.lookupRequest(input)),
  }
}
