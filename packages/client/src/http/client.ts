// Browser PlatformClient implementation backed by the public HTTP route table and SSE change hints.
import {
  agentRunSummaryOperation, approvalDecideOperation, approvalGetOperation, approvalsListOperation,
  archiveWorkspaceOperation,
  artifactProvenanceOperation, auditListOperation, bindDirectoryOperation, cancelTaskOperation,
  closeWorkspaceChangesRecoveryOperation, continueTaskOperation, createWorkspaceOperation,
  directoryStatusOperation,   getCapabilitiesOperation, getStatusOperation, getTaskOperation,
  identityCurrentOperation, inspectTaskOperation, listAgentsOperation,
  listDeliveriesOperation, listTasksOperation,
  listWorkspacesOperation, lookupRequestOperation, previewWorkspaceChangesOperation,
  recentTasksOperation, renameWorkspaceOperation, resolveWorkspaceChangesOperation, restoreWorkspaceOperation, retryDeliveryOperation,
  retryTaskOperation, runtimeDiagnosticsOperation, sessionEventsOperation, sessionMessagesOperation,
  setIsolationPolicyOperation, submitTaskOperation, switchRoleOperation, taskContextOperation,
  taskTimelineOperation, toolsListOperation, trustDirectoryOperation, uploadInputsOperation,
  workspaceChangesOperation, getAgentOperation, listAgentVersionsOperation, saveAgentDraftOperation,
  discardAgentDraftOperation, publishAgentOperation, disableAgentOperation, enableAgentOperation,
  catalogRuntimeOptionsOperation, saveRuntimeProfileOperation,
  runtimeOverviewOperation, runtimeReprobeOperation, workbenchOverviewOperation,
} from '@mofang/contracts/public'
import type { PlatformClient } from '../index.js'
import { createSessionWatcher } from '../subscriptions/session-events.js'
import { HttpTransport, type HttpTransportOptions } from './transport.js'

export function createHttpPlatformClient(options: HttpTransportOptions = {}): PlatformClient {
  const transport = new HttpTransport(options)
  const readEvents: PlatformClient['listSessionEvents'] = input => transport.invoke(sessionEventsOperation, input)
  const subscribe = (listener: (sessionId: string) => void) => {
    if (typeof EventSource === 'undefined') return () => {}
    const source = new EventSource('/api/v1/events/stream', { withCredentials: true })
    source.onmessage = message => {
      try {
        const data = JSON.parse(message.data) as { session_id?: unknown }
        if (typeof data.session_id === 'string') listener(data.session_id)
      } catch {
        // Invalid hints are ignored; the watcher still reconciles by polling.
      }
    }
    return () => source.close()
  }
  return {
    getStatus: () => transport.invoke(getStatusOperation, {}),
    getCapabilities: () => transport.invoke(getCapabilitiesOperation, {}),
    getIdentityCurrent: () => transport.invoke(identityCurrentOperation, {}),
    switchRole: (input, metadata) => transport.invoke(switchRoleOperation, input, metadata),
    listWorkspaces: input => transport.invoke(listWorkspacesOperation, input),
    createWorkspace: (input, metadata) => transport.invoke(createWorkspaceOperation, input, metadata),
    renameWorkspace: (input, metadata) => transport.invoke(renameWorkspaceOperation, input, metadata),
    archiveWorkspace: (input, metadata) => transport.invoke(archiveWorkspaceOperation, input, metadata),
    restoreWorkspace: (input, metadata) => transport.invoke(restoreWorkspaceOperation, input, metadata),
    bindDirectory: (input, metadata) => transport.invoke(bindDirectoryOperation, input, metadata),
    trustDirectory: (input, metadata) => transport.invoke(trustDirectoryOperation, input, metadata),
    setIsolationPolicy: (input, metadata) => transport.invoke(setIsolationPolicyOperation, input, metadata),
    directoryStatus: input => transport.invoke(directoryStatusOperation, input),
    workspaceChanges: input => transport.invoke(workspaceChangesOperation, input),
    previewWorkspaceChanges: input => transport.invoke(previewWorkspaceChangesOperation, input),
    resolveWorkspaceChanges: (input, metadata) => transport.invoke(resolveWorkspaceChangesOperation, input, metadata),
    closeWorkspaceChangesRecovery: (input, metadata) => transport.invoke(closeWorkspaceChangesRecoveryOperation, input, metadata),
    uploadInputs: (input, metadata) => transport.invoke(uploadInputsOperation, input, metadata),
    listAgents: input => transport.invoke(listAgentsOperation, input),
    getAgent: input => transport.invoke(getAgentOperation, input),
    listAgentVersions: input => transport.invoke(listAgentVersionsOperation, input),
    saveDraft: (input, metadata) => transport.invoke(saveAgentDraftOperation, input, metadata),
    discardDraft: (input, metadata) => transport.invoke(discardAgentDraftOperation, input, metadata),
    publishAgent: (input, metadata) => transport.invoke(publishAgentOperation, input, metadata),
    disableAgent: (input, metadata) => transport.invoke(disableAgentOperation, input, metadata),
    enableAgent: (input, metadata) => transport.invoke(enableAgentOperation, input, metadata),
    runtimeOptions: input => transport.invoke(catalogRuntimeOptionsOperation, input),
    saveRuntimeProfile: (input, metadata) => transport.invoke(saveRuntimeProfileOperation, input, metadata),
    listTools: input => transport.invoke(toolsListOperation, input),
    listApprovals: input => transport.invoke(approvalsListOperation, input),
    getApproval: input => transport.invoke(approvalGetOperation, input),
    decideApproval: (input, metadata) => transport.invoke(approvalDecideOperation, input, metadata),
    listAudit: input => transport.invoke(auditListOperation, input),
    getAgentRunSummary: input => transport.invoke(agentRunSummaryOperation, input),
    submitTask: (input, metadata) => transport.invoke(submitTaskOperation, input, metadata),
    continueTask: (input, metadata) => transport.invoke(continueTaskOperation, input, metadata),
    retryTask: (input, metadata) => transport.invoke(retryTaskOperation, input, metadata),
    listTasks: input => transport.invoke(listTasksOperation, input),
    listRecentTasks: input => transport.invoke(recentTasksOperation, input),
    getTask: input => transport.invoke(getTaskOperation, input),
    cancelTask: (input, metadata) => transport.invoke(cancelTaskOperation, input, metadata),
    inspectTask: input => transport.invoke(inspectTaskOperation, input),
    lookupRequest: input => transport.invoke(lookupRequestOperation, input),
    listSessionEvents: readEvents,
    listSessionMessages: input => transport.invoke(sessionMessagesOperation, input),
    taskTimeline: input => transport.invoke(taskTimelineOperation, input),
    taskContext: input => transport.invoke(taskContextOperation, input),
    runtimeDiagnostics: input => transport.invoke(runtimeDiagnosticsOperation, input),
    runtimeOverview: input => transport.invoke(runtimeOverviewOperation, input),
    workbenchOverview: input => transport.invoke(workbenchOverviewOperation, input),
    runtimeReprobe: (input, metadata) => transport.invoke(runtimeReprobeOperation, input, metadata),
    watchSession: createSessionWatcher(readEvents, subscribe),
    listDeliveries: input => transport.invoke(listDeliveriesOperation, input),
    retryDelivery: (input, metadata) => transport.invoke(retryDeliveryOperation, input, metadata),
    artifactProvenance: input => transport.invoke(artifactProvenanceOperation, input),
  }
}
