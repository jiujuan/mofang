import { createSessionWatcher } from '@mofang/client'
import type { DesktopBridge, DesktopClient, DesktopResult } from '../bridge/public-api.js'

async function unwrap<T>(result: Promise<DesktopResult<T>>): Promise<T> {
  const reply = await result
  if (reply.ok) return reply.data
  throw Object.assign(new Error(reply.error.message), reply.error, { request_id: reply.request_id, trace_id: reply.trace_id })
}

export function createDesktopClient(bridge: DesktopBridge): DesktopClient {
  const readEvents: DesktopClient['listSessionEvents'] = input => unwrap(bridge.listSessionEvents(input))
  return {
    getStatus: () => unwrap(bridge.getStatus()),
    getCapabilities: () => unwrap(bridge.getCapabilities()),
    getIdentityCurrent: () => unwrap(bridge.getIdentityCurrent()),
    switchRole: (input, metadata) => unwrap(bridge.switchRole(input, metadata)),
    listWorkspaces: input => unwrap(bridge.listWorkspaces(input)),
    listAgents: input => unwrap(bridge.listAgents(input)),
    listTools: input => unwrap(bridge.listTools(input)),
    listApprovals: input => unwrap(bridge.listApprovals(input)),
    getApproval: input => unwrap(bridge.getApproval(input)),
    decideApproval: (input, metadata) => unwrap(bridge.decideApproval(input, metadata)),
    listAudit: input => unwrap(bridge.listAudit(input)),
    getAgentRunSummary: input => unwrap(bridge.getAgentRunSummary(input)),
    submitTask: (input, metadata) => unwrap(bridge.submitTask(input, metadata)),
    continueTask: (input, metadata) => unwrap(bridge.continueTask(input, metadata)),
    retryTask: (input, metadata) => unwrap(bridge.retryTask(input, metadata)),
    listTasks: input => unwrap(bridge.listTasks(input)),
    listRecentTasks: input => unwrap(bridge.listRecentTasks(input)),
    getTask: input => unwrap(bridge.getTask(input)),
    cancelTask: (input, metadata) => unwrap(bridge.cancelTask(input, metadata)),
    inspectTask: input => unwrap(bridge.inspectTask(input)),
    listSessionEvents: readEvents,
    listSessionMessages: input => unwrap(bridge.listSessionMessages(input)),
    taskTimeline: input => unwrap(bridge.taskTimeline(input)),
    taskContext: input => unwrap(bridge.taskContext(input)),
    runtimeDiagnostics: input => unwrap(bridge.runtimeDiagnostics(input)),
    runtimeOverview: input => unwrap(bridge.runtimeOverview(input)),
    workbenchOverview: input => unwrap(bridge.workbenchOverview(input)),
    runtimeReprobe: (input, metadata) => unwrap(bridge.runtimeReprobe(input, metadata)),
    listDeliveries: input => unwrap(bridge.listDeliveries(input)),
    retryDelivery: (input, metadata) => unwrap(bridge.retryDelivery(input, metadata)),
    artifactProvenance: input => unwrap(bridge.artifactProvenance(input)),
    chooseAndUpload: workspaceId => unwrap(bridge.chooseAndUpload(workspaceId)),
    previewArtifact: input => unwrap(bridge.previewArtifact(input)),
    copyArtifact: input => unwrap(bridge.copyArtifact(input)),
    saveArtifactAs: input => unwrap(bridge.saveArtifactAs(input)),
    watchSession: createSessionWatcher(readEvents, bridge.onSessionChanged),
    createWorkspace: (input, metadata) => unwrap(bridge.createWorkspace(input, metadata)),
    renameWorkspace: (input, metadata) => unwrap(bridge.renameWorkspace(input, metadata)),
    archiveWorkspace: (input, metadata) => unwrap(bridge.archiveWorkspace(input, metadata)),
    restoreWorkspace: (input, metadata) => unwrap(bridge.restoreWorkspace(input, metadata)),
    bindDirectory: (input, metadata) => unwrap(bridge.bindDirectory(input, metadata)),
    trustDirectory: (input, metadata) => unwrap(bridge.trustDirectory(input, metadata)),
    setIsolationPolicy: (input, metadata) => unwrap(bridge.setIsolationPolicy(input, metadata)),
    directoryStatus: input => unwrap(bridge.directoryStatus(input)),
    workspaceChanges: input => unwrap(bridge.workspaceChanges(input)),
    previewWorkspaceChanges: input => unwrap(bridge.previewWorkspaceChanges(input)),
    resolveWorkspaceChanges: (input, metadata) => unwrap(bridge.resolveWorkspaceChanges(input, metadata)),
    closeWorkspaceChangesRecovery: (input, metadata) => unwrap(bridge.closeWorkspaceChangesRecovery(input, metadata)),
    chooseDirectory: input => unwrap(bridge.chooseDirectory(input)),
    uploadInputs: (input, metadata) => unwrap(bridge.uploadInputs(input, metadata)),
    lookupRequest: input => unwrap(bridge.lookupRequest(input)),
    getAgent: input => unwrap(bridge.getAgent(input)),
    listAgentVersions: input => unwrap(bridge.listAgentVersions(input)),
    saveDraft: (input, metadata) => unwrap(bridge.saveDraft(input, metadata)),
    discardDraft: (input, metadata) => unwrap(bridge.discardDraft(input, metadata)),
    publishAgent: (input, metadata) => unwrap(bridge.publishAgent(input, metadata)),
    disableAgent: (input, metadata) => unwrap(bridge.disableAgent(input, metadata)),
    enableAgent: (input, metadata) => unwrap(bridge.enableAgent(input, metadata)),
    runtimeOptions: input => unwrap(bridge.runtimeOptions(input)),
    saveRuntimeProfile: (input, metadata) => unwrap(bridge.saveRuntimeProfile(input, metadata)),
  }
}
