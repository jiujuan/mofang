import type { PlatformClient } from '@mofang/client'
import {
  agentRunSummaryOperation, listAgentsOperation, createWorkspaceOperation, getCapabilitiesOperation, getStatusOperation,
  listWorkspacesOperation, lookupRequestOperation,
  cancelTaskOperation, getTaskOperation, listTasksOperation, submitTaskOperation,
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
  createWorkspace: createWorkspaceOperation,
  renameWorkspace: renameWorkspaceOperation,
  lookupRequest: lookupRequestOperation,
} as const

export const operationChannel = (name: string) => 'mofang:' + name

export type DesktopResult<Data> = { request_id: string; trace_id: string } &
  ({ ok: true; data: Data } | { ok: false; error: ApiError })

export type DesktopClient = Pick<PlatformClient, keyof typeof desktopOperations>
export type DesktopBridge = {
  [Key in keyof DesktopClient]: (...input: Parameters<DesktopClient[Key]>) =>
    Promise<DesktopResult<Awaited<ReturnType<DesktopClient[Key]>>>>
}
