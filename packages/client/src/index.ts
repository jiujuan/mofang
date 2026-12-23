import type {
  agentRunSummaryOperation, archiveWorkspaceOperation, bindDirectoryOperation, cancelTaskOperation, closeWorkspaceChangesRecoveryOperation,
  CommandMetadata, continueTaskOperation, createWorkspaceOperation,
  directoryStatusOperation, getCapabilitiesOperation, previewWorkspaceChangesOperation, resolveWorkspaceChangesOperation,
  identityCurrentOperation,
  retryTaskOperation,
  getTaskOperation, inspectTaskOperation, listAgentsOperation, listDeliveriesOperation, listTasksOperation, recentTasksOperation,
  listWorkspacesOperation, lookupRequestOperation, Operation, OperationInput, OperationOutput, PlatformStatus,
  renameWorkspaceOperation, restoreWorkspaceOperation, sessionEventsOperation, sessionMessagesOperation, SessionFrame, SessionWatch, switchRoleOperation,
  setIsolationPolicyOperation, trustDirectoryOperation,
  artifactProvenanceOperation, retryDeliveryOperation, runtimeDiagnosticsOperation, submitTaskOperation,
  taskContextOperation, taskTimelineOperation, toolsListOperation, uploadInputsOperation, workspaceChangesOperation,
  approvalGetOperation, approvalsListOperation, approvalDecideOperation, auditListOperation,
  getAgentOperation, listAgentVersionsOperation, saveAgentDraftOperation, discardAgentDraftOperation,
  publishAgentOperation, disableAgentOperation, enableAgentOperation,
  catalogRuntimeOptionsOperation, saveRuntimeProfileOperation,
  runtimeOverviewOperation, runtimeReprobeOperation, workbenchOverviewOperation,
} from '@mofang/contracts/public'

type Query<T extends Operation> = (input: OperationInput<T>) => Promise<OperationOutput<T>>
type Command<T extends Operation> = (input: OperationInput<T>, metadata: CommandMetadata) => Promise<OperationOutput<T>>

export interface PlatformClient {
  getStatus(): Promise<PlatformStatus>
  getCapabilities(): Promise<OperationOutput<typeof getCapabilitiesOperation>>
  getIdentityCurrent(): Promise<OperationOutput<typeof identityCurrentOperation>>
  switchRole: Command<typeof switchRoleOperation>
  listWorkspaces: Query<typeof listWorkspacesOperation>
  createWorkspace: Command<typeof createWorkspaceOperation>
  renameWorkspace: Command<typeof renameWorkspaceOperation>
  archiveWorkspace: Command<typeof archiveWorkspaceOperation>
  restoreWorkspace: Command<typeof restoreWorkspaceOperation>
  bindDirectory: Command<typeof bindDirectoryOperation>
  trustDirectory: Command<typeof trustDirectoryOperation>
  setIsolationPolicy: Command<typeof setIsolationPolicyOperation>
  directoryStatus: Query<typeof directoryStatusOperation>
  workspaceChanges: Query<typeof workspaceChangesOperation>
  previewWorkspaceChanges: Query<typeof previewWorkspaceChangesOperation>
  resolveWorkspaceChanges: Command<typeof resolveWorkspaceChangesOperation>
  closeWorkspaceChangesRecovery: Command<typeof closeWorkspaceChangesRecoveryOperation>
  uploadInputs: Command<typeof uploadInputsOperation>
  listAgents: Query<typeof listAgentsOperation>
  getAgent: Query<typeof getAgentOperation>
  listAgentVersions: Query<typeof listAgentVersionsOperation>
  saveDraft: Command<typeof saveAgentDraftOperation>
  discardDraft: Command<typeof discardAgentDraftOperation>
  publishAgent: Command<typeof publishAgentOperation>
  disableAgent: Command<typeof disableAgentOperation>
  enableAgent: Command<typeof enableAgentOperation>
  runtimeOptions: Query<typeof catalogRuntimeOptionsOperation>
  saveRuntimeProfile: Command<typeof saveRuntimeProfileOperation>
  listTools: Query<typeof toolsListOperation>
  listApprovals: Query<typeof approvalsListOperation>
  getApproval: Query<typeof approvalGetOperation>
  decideApproval: Command<typeof approvalDecideOperation>
  listAudit: Query<typeof auditListOperation>
  getAgentRunSummary: Query<typeof agentRunSummaryOperation>
  submitTask: Command<typeof submitTaskOperation>
  continueTask: Command<typeof continueTaskOperation>
  retryTask: Command<typeof retryTaskOperation>
  listTasks: Query<typeof listTasksOperation>
  listRecentTasks: Query<typeof recentTasksOperation>
  getTask: Query<typeof getTaskOperation>
  cancelTask: Command<typeof cancelTaskOperation>
  inspectTask: Query<typeof inspectTaskOperation>
  lookupRequest: Query<typeof lookupRequestOperation>
  listSessionEvents: Query<typeof sessionEventsOperation>
  listSessionMessages: Query<typeof sessionMessagesOperation>
  taskTimeline: Query<typeof taskTimelineOperation>
  taskContext: Query<typeof taskContextOperation>
  runtimeDiagnostics: Query<typeof runtimeDiagnosticsOperation>
  runtimeOverview: Query<typeof runtimeOverviewOperation>
  workbenchOverview: Query<typeof workbenchOverviewOperation>
  runtimeReprobe: Command<typeof runtimeReprobeOperation>
  watchSession(input: SessionWatch, onFrame: (frame: SessionFrame) => void): () => void
  listDeliveries: Query<typeof listDeliveriesOperation>
  retryDelivery: Command<typeof retryDeliveryOperation>
  artifactProvenance: Query<typeof artifactProvenanceOperation>
}

export type { HostFiles } from './host-files.js'
export type { DirectoryHost } from './directory-host.js'
export { createSessionWatcher, type SessionChangeSubscribe } from './subscriptions/session-events.js'
export { HttpTransport, type HttpTransportOptions } from './http/transport.js'
export { createHttpPlatformClient } from './http/client.js'
export { createHttpDirectoryHost } from './http/directory-host.js'
export { createBrowserHostFiles } from './http/host-files.js'
