import type { PlatformClient } from '@mofang/client'
import {
  agentRunSummaryOperation, listAgentsOperation, createWorkspaceOperation, getCapabilitiesOperation, getStatusOperation,
  listWorkspacesOperation, lookupRequestOperation,
  cancelTaskOperation, getTaskOperation, inspectTaskOperation, listTasksOperation, sessionEventsOperation, submitTaskOperation,
  renameWorkspaceOperation, type ApiError,
} from '@mofang/contracts/public'

export const desktopOperations = {
  getStatus: getStatusOperation,
  getCapabilities: getCapabilitiesOperation,
  listWorkspaces: listWorkspacesOperation,
  listAgents: listAgentsOperation,
  getAgentRunSummary: agentRunSummaryOperation,
  submitTask: submitTaskOperation,
  listTasks: listTasksOperation,
  getTask: getTaskOperation,
  cancelTask: cancelTaskOperation,
  inspectTask: inspectTaskOperation,
  listSessionEvents: sessionEventsOperation,
  createWorkspace: createWorkspaceOperation,
  renameWorkspace: renameWorkspaceOperation,
  lookupRequest: lookupRequestOperation,
} as const

export const operationChannel = (name: string) => 'mofang:' + name

export type DesktopResult<Data> = { request_id: string; trace_id: string } &
  ({ ok: true; data: Data } | { ok: false; error: ApiError })

type DesktopOperations = Pick<PlatformClient, keyof typeof desktopOperations>
export type DesktopClient = DesktopOperations & Pick<PlatformClient, 'watchSession'>
export type DesktopBridge = {
  [Key in keyof DesktopOperations]: (...input: Parameters<DesktopOperations[Key]>) =>
    Promise<DesktopResult<Awaited<ReturnType<DesktopOperations[Key]>>>>
}
