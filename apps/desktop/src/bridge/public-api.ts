import type { HostFiles, PlatformClient } from '@mofang/client'
import {
  agentRunSummaryOperation, listAgentsOperation, createWorkspaceOperation, getCapabilitiesOperation, getStatusOperation,
  identityCurrentOperation, switchRoleOperation,
  listWorkspacesOperation, lookupRequestOperation,
  cancelTaskOperation, continueTaskOperation, getTaskOperation, inspectTaskOperation, listTasksOperation, recentTasksOperation,
  retryTaskOperation,
  sessionEventsOperation, sessionMessagesOperation, submitTaskOperation, taskContextOperation, taskTimelineOperation,
  runtimeDiagnosticsOperation,
  artifactPreviewSchema, artifactReferenceSchema, artifactSaveResultSchema, listDeliveriesOperation, apiErrorSchema,
  artifactProvenanceOperation, retryDeliveryOperation, inputRefListSchema, renameWorkspaceOperation, uploadInputsOperation,
  toolsListOperation, approvalsListOperation, approvalGetOperation, approvalDecideOperation, auditListOperation,
  type ApiError, type Operation,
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
  listDeliveries: listDeliveriesOperation,
  retryDelivery: retryDeliveryOperation,
  artifactProvenance: artifactProvenanceOperation,
  createWorkspace: createWorkspaceOperation,
  renameWorkspace: renameWorkspaceOperation,
  uploadInputs: uploadInputsOperation,
  lookupRequest: lookupRequestOperation,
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

export const desktopUploadOperation = {
  name: 'inputs.chooseAndUpload', kind: 'command', idempotency: 'none',
  input: uploadInputsOperation.input.pick({ workspace_id: true }),
  output: inputRefListSchema,
  error: apiErrorSchema,
} as const

export const operationChannel = (name: string) => 'mofang:' + name
export const sessionChangedChannel = 'mofang:session-changed'
export type SessionChangedListener = (sessionId: string) => void

export type DesktopResult<Data> = { request_id: string; trace_id: string } &
  ({ ok: true; data: Data } | { ok: false; error: ApiError })

type DesktopOperations = Pick<PlatformClient, keyof typeof desktopOperations>
export type DesktopClient = DesktopOperations & Pick<PlatformClient, 'watchSession'> & HostFiles
export type DesktopBridge = {
  [Key in keyof (DesktopOperations & HostFiles)]: (...input: Parameters<(DesktopOperations & HostFiles)[Key]>) =>
    Promise<DesktopResult<Awaited<ReturnType<(DesktopOperations & HostFiles)[Key]>>>>
} & {
  onSessionChanged(listener: SessionChangedListener): () => void
}
