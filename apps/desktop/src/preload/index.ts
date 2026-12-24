import { contextBridge, ipcRenderer } from 'electron'
import {
  commandMetadataSchema, operationFailure, operationResponseSchema,
  type CommandMetadata, type Operation, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import {
  desktopClipboardOperation, desktopDirectoryOperation, desktopFileOperations, desktopOperations, desktopUploadOperation,
  operationChannel, sessionChangedChannel,
  type DesktopBridge, type DesktopResult,
} from '../bridge/public-api.js'

async function invoke<T extends Operation>(operation: T, input: OperationInput<T>, metadata?: CommandMetadata): Promise<DesktopResult<OperationOutput<T>>> {
  const trace = globalThis.crypto.randomUUID()
  const requestId = commandMetadataSchema.safeParse(metadata).data?.request_id
  const checkedInput = operation.input.safeParse(input)
  if (!checkedInput.success || (operation.idempotency === 'required') !== Boolean(requestId)) {
    return operationFailure(requestId ?? trace, trace, 'MALFORMED_REQUEST', 'transport')
  }
  try {
    const raw: unknown = await ipcRenderer.invoke(operationChannel(operation.name), checkedInput.data, metadata)
    const checked = operationResponseSchema<T['output']>(operation).safeParse(raw)
    if (checked.success && (!requestId || checked.data.request_id === requestId)) {
      return checked.data as DesktopResult<OperationOutput<T>>
    }
    return operationFailure(requestId ?? trace, trace, 'INTERNAL_ERROR', 'transport', Boolean(requestId))
  } catch {
    return operationFailure(requestId ?? trace, trace, 'PLATFORM_UNAVAILABLE', 'transport', Boolean(requestId))
  }
}

const desktop: DesktopBridge = {
  getStatus: () => invoke(desktopOperations.getStatus, {}),
  getCapabilities: () => invoke(desktopOperations.getCapabilities, {}),
  getIdentityCurrent: () => invoke(desktopOperations.getIdentityCurrent, {}),
  switchRole: (input, metadata) => invoke(desktopOperations.switchRole, input, metadata),
  listWorkspaces: input => invoke(desktopOperations.listWorkspaces, input),
  listAgents: input => invoke(desktopOperations.listAgents, input),
  listTools: input => invoke(desktopOperations.listTools, input),
  listApprovals: input => invoke(desktopOperations.listApprovals, input),
  getApproval: input => invoke(desktopOperations.getApproval, input),
  decideApproval: (input, metadata) => invoke(desktopOperations.decideApproval, input, metadata),
  listAudit: input => invoke(desktopOperations.listAudit, input),
  getAgentRunSummary: input => invoke(desktopOperations.getAgentRunSummary, input),
  submitTask: (input, metadata) => invoke(desktopOperations.submitTask, input, metadata),
  continueTask: (input, metadata) => invoke(desktopOperations.continueTask, input, metadata),
  retryTask: (input, metadata) => invoke(desktopOperations.retryTask, input, metadata),
  listTasks: input => invoke(desktopOperations.listTasks, input),
  listRecentTasks: input => invoke(desktopOperations.listRecentTasks, input),
  getTask: input => invoke(desktopOperations.getTask, input),
  cancelTask: (input, metadata) => invoke(desktopOperations.cancelTask, input, metadata),
  inspectTask: input => invoke(desktopOperations.inspectTask, input),
  listSessionEvents: input => invoke(desktopOperations.listSessionEvents, input),
  listSessionMessages: input => invoke(desktopOperations.listSessionMessages, input),
  taskTimeline: input => invoke(desktopOperations.taskTimeline, input),
  taskContext: input => invoke(desktopOperations.taskContext, input),
  runtimeDiagnostics: input => invoke(desktopOperations.runtimeDiagnostics, input),
  runtimeOverview: input => invoke(desktopOperations.runtimeOverview, input),
  workbenchOverview: input => invoke(desktopOperations.workbenchOverview, input),
  runtimeReprobe: (input, metadata) => invoke(desktopOperations.runtimeReprobe, input, metadata),
  listDeliveries: input => invoke(desktopOperations.listDeliveries, input),
  retryDelivery: (input, metadata) => invoke(desktopOperations.retryDelivery, input, metadata),
  artifactProvenance: input => invoke(desktopOperations.artifactProvenance, input),
  chooseAndUpload: workspaceId => invoke(desktopUploadOperation, { workspace_id: workspaceId }),
  previewArtifact: input => invoke(desktopFileOperations.previewArtifact, input),
  copyArtifact: input => invoke(desktopFileOperations.copyArtifact, input),
  copyText: async text => {
    const result = await invoke(desktopClipboardOperation, { text })
    return result.ok ? { ...result, data: undefined } : result
  },
  saveArtifactAs: input => invoke(desktopFileOperations.saveArtifactAs, input),
  createWorkspace: (input, metadata) => invoke(desktopOperations.createWorkspace, input, metadata),
  renameWorkspace: (input, metadata) => invoke(desktopOperations.renameWorkspace, input, metadata),
  archiveWorkspace: (input, metadata) => invoke(desktopOperations.archiveWorkspace, input, metadata),
  restoreWorkspace: (input, metadata) => invoke(desktopOperations.restoreWorkspace, input, metadata),
  bindDirectory: (input, metadata) => invoke(desktopOperations.bindDirectory, input, metadata),
  trustDirectory: (input, metadata) => invoke(desktopOperations.trustDirectory, input, metadata),
  setIsolationPolicy: (input, metadata) => invoke(desktopOperations.setIsolationPolicy, input, metadata),
  directoryStatus: input => invoke(desktopOperations.directoryStatus, input),
  workspaceChanges: input => invoke(desktopOperations.workspaceChanges, input),
  previewWorkspaceChanges: input => invoke(desktopOperations.previewWorkspaceChanges, input),
  resolveWorkspaceChanges: (input, metadata) => invoke(desktopOperations.resolveWorkspaceChanges, input, metadata),
  closeWorkspaceChangesRecovery: (input, metadata) =>
    invoke(desktopOperations.closeWorkspaceChangesRecovery, input, metadata),
  chooseDirectory: input => invoke(desktopDirectoryOperation, input),
  uploadInputs: (input, metadata) => invoke(desktopOperations.uploadInputs, input, metadata),
  lookupRequest: input => invoke(desktopOperations.lookupRequest, input),
  getAgent: input => invoke(desktopOperations.getAgent, input),
  listAgentVersions: input => invoke(desktopOperations.listAgentVersions, input),
  saveDraft: (input, metadata) => invoke(desktopOperations.saveDraft, input, metadata),
  discardDraft: (input, metadata) => invoke(desktopOperations.discardDraft, input, metadata),
  publishAgent: (input, metadata) => invoke(desktopOperations.publishAgent, input, metadata),
  disableAgent: (input, metadata) => invoke(desktopOperations.disableAgent, input, metadata),
  enableAgent: (input, metadata) => invoke(desktopOperations.enableAgent, input, metadata),
  runtimeOptions: input => invoke(desktopOperations.runtimeOptions, input),
  saveRuntimeProfile: (input, metadata) => invoke(desktopOperations.saveRuntimeProfile, input, metadata),
  onSessionChanged(listener) {
    const handler = (_event: unknown, payload: unknown) => {
      if (typeof payload === 'string' && payload.length > 0 && payload.length <= 128) listener(payload)
    }
    ipcRenderer.on(sessionChangedChannel, handler)
    return () => { ipcRenderer.removeListener(sessionChangedChannel, handler) }
  },
}
contextBridge.exposeInMainWorld('desktop', desktop)
