// Browser route table derived from public contract mappings; no host paths or transport internals leak here.
import {
  approvalDecideHttp, approvalGetHttp, approvalsListHttp, archiveWorkspaceHttp, artifactProvenanceHttp, auditListHttp,
  agentRunSummaryHttp, bindDirectoryHttp, browseDirectoriesHttp, cancelTaskHttp, continueTaskHttp,
  createWorkspaceHttp, directoryStatusHttp, getCapabilitiesHttp, getStatusHttp, getTaskHttp,
  identityCurrentHttp, inspectTaskHttp, listAgentsHttp, listDeliveriesHttp, listTasksHttp,
  listWorkspacesHttp, lookupRequestHttp, recentTasksHttp, renameWorkspaceHttp, restoreWorkspaceHttp, retryDeliveryHttp,
  retryTaskHttp, runtimeDiagnosticsHttp, selectDirectoryHttp, sessionEventsHttp, sessionMessagesHttp,
  setIsolationPolicyHttp, submitTaskHttp, switchRoleHttp, taskContextHttp, taskTimelineHttp,
  toolsListHttp, trustDirectoryHttp, uploadInputsHttp,
  saveAgentDraftHttp, discardAgentDraftHttp, publishAgentHttp, getAgentHttp, listAgentVersionsHttp,
  disableAgentHttp, enableAgentHttp, catalogRuntimeOptionsHttp, saveRuntimeProfileHttp,
  runtimeOverviewHttp, runtimeReprobeHttp, workbenchOverviewHttp,
} from '@mofang/contracts/public'

export interface HttpRoute {
  readonly method: 'GET' | 'POST'
  readonly path: string
  readonly successStatus: number
  readonly params?: readonly string[]
  readonly query?: readonly string[]
}

function route(mapping: {
  method: 'GET' | 'POST'; path: string; successStatus: number;
  params?: { shape: Record<string, unknown> }; query?: { shape: Record<string, unknown> };
}): HttpRoute {
  return {
    method: mapping.method,
    path: mapping.path,
    successStatus: mapping.successStatus,
    ...(mapping.params ? { params: Object.keys(mapping.params.shape) } : {}),
    ...(mapping.query ? { query: Object.keys(mapping.query.shape) } : {}),
  }
}

export const httpRoutes: Readonly<Record<string, HttpRoute>> = Object.fromEntries([
  identityCurrentHttp, switchRoleHttp, toolsListHttp, approvalsListHttp, approvalGetHttp, approvalDecideHttp,
  auditListHttp, taskContextHttp, runtimeDiagnosticsHttp, retryTaskHttp, submitTaskHttp, continueTaskHttp,
  getStatusHttp, getCapabilitiesHttp, listWorkspacesHttp, createWorkspaceHttp, renameWorkspaceHttp,
  archiveWorkspaceHttp, restoreWorkspaceHttp,
  bindDirectoryHttp, trustDirectoryHttp, setIsolationPolicyHttp, directoryStatusHttp, uploadInputsHttp,
  listAgentsHttp, agentRunSummaryHttp, listTasksHttp, recentTasksHttp, getTaskHttp, cancelTaskHttp,
  inspectTaskHttp, sessionEventsHttp, sessionMessagesHttp, taskTimelineHttp, listDeliveriesHttp,
  retryDeliveryHttp, artifactProvenanceHttp, lookupRequestHttp, browseDirectoriesHttp, selectDirectoryHttp,
  saveAgentDraftHttp, discardAgentDraftHttp, publishAgentHttp, getAgentHttp, listAgentVersionsHttp,
  disableAgentHttp, enableAgentHttp, catalogRuntimeOptionsHttp, saveRuntimeProfileHttp,
  runtimeOverviewHttp, runtimeReprobeHttp, workbenchOverviewHttp,
].map(mapping => [mapping.operation.name, route(mapping)]))
