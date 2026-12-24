import type { DirectoryHost, HostFiles, PlatformClient } from '@mofang/client'
import {
  archiveWorkspaceOperation, restoreWorkspaceOperation,
  agentRunSummaryOperation, bindDirectoryOperation, listAgentsOperation, createWorkspaceOperation, directoryStatusOperation,
  getCapabilitiesOperation, getStatusOperation, identityCurrentOperation, switchRoleOperation,
  closeWorkspaceChangesRecoveryOperation, previewWorkspaceChangesOperation, resolveWorkspaceChangesOperation,
  listWorkspacesOperation, lookupRequestOperation, setIsolationPolicyOperation, trustDirectoryOperation,
  cancelTaskOperation, continueTaskOperation, getTaskOperation, inspectTaskOperation, listTasksOperation, recentTasksOperation,
  retryTaskOperation,
  sessionEventsOperation, sessionMessagesOperation, submitTaskOperation, taskContextOperation, taskTimelineOperation,
  runtimeDiagnosticsOperation,
  artifactPreviewSchema, artifactReferenceSchema, artifactSaveResultSchema, copyTextInputSchema, copyTextOutputSchema,
  listDeliveriesOperation, apiErrorSchema,
  artifactProvenanceOperation, retryDeliveryOperation, chooseDirectoryInputSchema, directoryGrantViewSchema,
  inputRefListSchema, renameWorkspaceOperation, uploadInputsOperation, workspaceChangesOperation,
  toolsListOperation, approvalsListOperation, approvalGetOperation, approvalDecideOperation, auditListOperation,
  type ApiError, type Operation,
  getAgentOperation, listAgentVersionsOperation, saveAgentDraftOperation, discardAgentDraftOperation,
  publishAgentOperation, disableAgentOperation, enableAgentOperation,
  catalogRuntimeOptionsOperation, saveRuntimeProfileOperation,
  runtimeOverviewOperation, runtimeReprobeOperation, workbenchOverviewOperation,
} from '@mofang/contracts/public'

export const desktopOperations = {
  getStatus: getStatusOperation,
  getCapabilities: getCapabilitiesOperation,
  getIdentityCurrent: identityCurrentOperation,
  switchRole: switchRoleOperation,
  listWorkspaces: listWorkspacesOperation,
  listAgents: listAgentsOperation,
  listTools: toolsListOperation,
  listApprovals: approvalsListOperation,
  getApproval: approvalGetOperation,
  decideApproval: approvalDecideOperation,
  listAudit: auditListOperation,
  getAgentRunSummary: agentRunSummaryOperation,
  submitTask: submitTaskOperation,
  continueTask: continueTaskOperation,
  retryTask: retryTaskOperation,
  listTasks: listTasksOperation,
  listRecentTasks: recentTasksOperation,
  getTask: getTaskOperation,
  cancelTask: cancelTaskOperation,
  inspectTask: inspectTaskOperation,
  listSessionEvents: sessionEventsOperation,
  listSessionMessages: sessionMessagesOperation,
  taskTimeline: taskTimelineOperation,
  taskContext: taskContextOperation,
  runtimeDiagnostics: runtimeDiagnosticsOperation,
  runtimeOverview: runtimeOverviewOperation,
  runtimeReprobe: runtimeReprobeOperation,
  workbenchOverview: workbenchOverviewOperation,
  listDeliveries: listDeliveriesOperation,
  retryDelivery: retryDeliveryOperation,
  artifactProvenance: artifactProvenanceOperation,
  createWorkspace: createWorkspaceOperation,
  renameWorkspace: renameWorkspaceOperation,
  archiveWorkspace: archiveWorkspaceOperation,
  restoreWorkspace: restoreWorkspaceOperation,
  bindDirectory: bindDirectoryOperation,
  trustDirectory: trustDirectoryOperation,
  setIsolationPolicy: setIsolationPolicyOperation,
  directoryStatus: directoryStatusOperation,
  workspaceChanges: workspaceChangesOperation,
  previewWorkspaceChanges: previewWorkspaceChangesOperation,
  resolveWorkspaceChanges: resolveWorkspaceChangesOperation,
  closeWorkspaceChangesRecovery: closeWorkspaceChangesRecoveryOperation,
  uploadInputs: uploadInputsOperation,
  lookupRequest: lookupRequestOperation,
  getAgent: getAgentOperation,
  listAgentVersions: listAgentVersionsOperation,
  saveDraft: saveAgentDraftOperation,
  discardDraft: discardAgentDraftOperation,
  publishAgent: publishAgentOperation,
  disableAgent: disableAgentOperation,
  enableAgent: enableAgentOperation,
  runtimeOptions: catalogRuntimeOptionsOperation,
  saveRuntimeProfile: saveRuntimeProfileOperation,
} as const satisfies Record<string, Operation>

type AssertNever<T extends never> = T
// The explicit bridge whitelist must cover every PlatformClient operation except session watching.
export type DesktopOperationCoverage = AssertNever<
  Exclude<keyof PlatformClient, keyof typeof desktopOperations | 'watchSession'>
>

export const desktopFileOperations = {
  previewArtifact: { name: 'artifacts.preview', kind: 'query', idempotency: 'none',
    input: artifactReferenceSchema, output: artifactPreviewSchema, error: apiErrorSchema },
  copyArtifact: { name: 'artifacts.copy', kind: 'command', idempotency: 'none',
    input: artifactReferenceSchema, output: artifactPreviewSchema.pick({ name: true }), error: apiErrorSchema },
  saveArtifactAs: { name: 'artifacts.saveAs', kind: 'command', idempotency: 'none',
    input: artifactReferenceSchema, output: artifactSaveResultSchema, error: apiErrorSchema },
} as const

export const desktopClipboardOperation = {
  name: 'clipboard.writeText', kind: 'command', idempotency: 'none',
  input: copyTextInputSchema, output: copyTextOutputSchema, error: apiErrorSchema,
} as const

export const desktopUploadOperation = {
  name: 'inputs.chooseAndUpload', kind: 'command', idempotency: 'none',
  input: uploadInputsOperation.input.pick({ workspace_id: true }),
  output: inputRefListSchema,
  error: apiErrorSchema,
} as const

export const desktopDirectoryOperation = {
  name: 'directories.choose', kind: 'command', idempotency: 'none',
  input: chooseDirectoryInputSchema,
  output: directoryGrantViewSchema.nullable(),
  error: apiErrorSchema,
} as const

export const operationChannel = (name: string) => 'mofang:' + name
export const sessionChangedChannel = 'mofang:session-changed'
export type SessionChangedListener = (sessionId: string) => void

export type DesktopResult<Data> = { request_id: string; trace_id: string } &
  ({ ok: true; data: Data } | { ok: false; error: ApiError })

type DesktopOperations = Pick<PlatformClient, keyof typeof desktopOperations>
type HostCapabilities = HostFiles & DirectoryHost
export type DesktopClient = DesktopOperations & Pick<PlatformClient, 'watchSession'> & HostCapabilities
export type DesktopBridge = {
  [Key in keyof (DesktopOperations & HostCapabilities)]: (...input: Parameters<(DesktopOperations & HostCapabilities)[Key]>) =>
    Promise<DesktopResult<Awaited<ReturnType<(DesktopOperations & HostCapabilities)[Key]>>>>
} & {
  onSessionChanged(listener: SessionChangedListener): () => void
}
