// Static host handler table: desktop IPC dispatch and HTTP routes are both generated from this table.
import type { z } from 'zod/v4'
import {
  agentRunSummaryOperation, approvalDecideHttp, approvalDecideOperation, approvalGetHttp, approvalGetOperation,
  approvalsListHttp, approvalsListOperation, artifactProvenanceOperation, auditListHttp, auditListOperation,
  archiveWorkspaceOperation, restoreWorkspaceOperation, archiveWorkspaceHttp, restoreWorkspaceHttp,
  bindDirectoryOperation, cancelTaskOperation, closeWorkspaceChangesRecoveryOperation, continueTaskOperation,
  createReviewOperation, createWorkspaceOperation,
  directoryStatusOperation, disableAgentOperation, discardAgentDraftOperation, enableAgentOperation,
  getAgentOperation, getCapabilitiesOperation, getStatusOperation, getTaskOperation,
  previewWorkspaceChangesOperation, resolveWorkspaceChangesOperation,
  identityCurrentHttp, identityCurrentOperation, inspectTaskOperation, listAgentsOperation, listAgentVersionsOperation,
  listDeliveriesOperation, listTasksOperation, listWorkspacesOperation, lookupRequestOperation, publishAgentOperation,
  saveAgentDraftOperation,
  recentTasksOperation, renameWorkspaceOperation, retryDeliveryOperation, retryTaskHttp, retryTaskOperation,
  runtimeDiagnosticsHttp, runtimeDiagnosticsOperation, runtimeOverviewHttp, runtimeOverviewOperation,
  runtimeReprobeHttp, runtimeReprobeOperation, setIsolationPolicyOperation, sessionEventsOperation,
  sessionMessagesOperation, submitTaskOperation, switchRoleHttp, switchRoleOperation, taskContextHttp,
  taskContextOperation, taskTimelineOperation, toolsListHttp, toolsListOperation, trustDirectoryOperation,
  uploadInputsOperation, workspaceChangesOperation,
  browseDirectoriesHttp, browseDirectoriesOperation, selectDirectoryHttp, selectDirectoryOperation,
  getStatusHttp, getCapabilitiesHttp, listWorkspacesHttp, createWorkspaceHttp, renameWorkspaceHttp,
  bindDirectoryHttp, trustDirectoryHttp, setIsolationPolicyHttp, directoryStatusHttp, uploadInputsHttp,
  listAgentsHttp, agentRunSummaryHttp, saveAgentDraftHttp, discardAgentDraftHttp, publishAgentHttp,
  getAgentHttp, listAgentVersionsHttp, disableAgentHttp, enableAgentHttp, catalogRuntimeOptionsHttp, saveRuntimeProfileHttp,
  catalogRuntimeOptionsOperation, saveRuntimeProfileOperation,
  listTasksHttp, recentTasksHttp, getTaskHttp, cancelTaskHttp,
  inspectTaskHttp, sessionEventsHttp, sessionMessagesHttp, taskTimelineHttp, listDeliveriesHttp,
  retryDeliveryHttp, artifactProvenanceHttp, lookupRequestHttp, continueTaskHttp, submitTaskHttp,
  workbenchOverviewHttp, workbenchOverviewOperation,
  type CommandMetadata, type Operation, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import { desktopConsumeArtifactTicket, desktopIssueArtifactTicket, desktopIssueDirectoryGrant } from '@mofang/contracts/internal'
import {
  operationCapabilities, PlatformError,
  type ApprovalOperations, type Capability, type DirectoryGrants, type DirectorySelection, type InputOperations, type LocalSession, type PiCatalog,
  type ResultDelivery, type RuntimeOverviewOperations, type TaskOperations, type ToolCatalogOperations, type WorkspacePlatform, type ArtifactTickets,
  type WorkbenchOverviewOperations,
} from '@mofang/platform-core'

export interface HttpRouteMapping {
  readonly operation: Operation
  readonly method: 'GET' | 'POST'
  readonly path: string
  readonly successStatus: number
  readonly headers?: z.ZodType
  readonly params?: z.ZodType
  readonly query?: z.ZodType
}

export type OperationHandler = (
  session: LocalSession,
  input: unknown,
  metadata: CommandMetadata,
) => unknown | Promise<unknown>

export interface HandlerEntry {
  readonly operation: Operation
  readonly capability: Capability | null
  readonly http?: HttpRouteMapping
  readonly handle?: OperationHandler
}

export type HandlerTable = readonly HandlerEntry[]

type OperationHandle<Op extends Operation> = (
  session: LocalSession,
  input: OperationInput<Op>,
  metadata: CommandMetadata,
) => OperationOutput<Op> | Promise<OperationOutput<Op>>

export interface HandlerServices {
  platform?: Partial<WorkspacePlatform>
  catalog?: Partial<Pick<PiCatalog, 'listAgents' | 'getAgentRunSummary' | 'publishAgent' | 'getAgent' |
    'listAgentVersions' | 'saveDraft' | 'discardDraft' | 'disableAgent' | 'enableAgent' |
    'runtimeOptions' | 'saveRuntimeProfile'>>
  tasks?: Partial<TaskOperations>
  artifacts?: {
    delivery?: Partial<ResultDelivery>
    tickets?: Partial<ArtifactTickets>
  }
  inputs?: Partial<InputOperations>
  grants?: Partial<Pick<DirectoryGrants, 'issueGrant'>>
  directories?: Partial<DirectorySelection>
  tools?: Partial<Pick<ToolCatalogOperations, 'listTools'>>
  approvals?: Partial<Pick<ApprovalOperations, 'listApprovals' | 'getApproval' | 'decideApproval' | 'listAudit'>>
  runtime?: Partial<Pick<RuntimeOverviewOperations, 'overview' | 'reprobe'>>
  workbench?: Partial<Pick<WorkbenchOverviewOperations, 'overview'>>
}

function entry<Op extends Operation>(
  operation: Op,
  capability: Capability | null,
  handle: OperationHandle<Op> | undefined,
  http?: HttpRouteMapping,
): HandlerEntry {
  return {
    operation,
    capability,
    ...(http ? { http } : {}),
    ...(handle ? { handle: handle as unknown as OperationHandler } : {}),
  }
}

function isTaskLookup(operation: string) {
  return operation === submitTaskOperation.name || operation === cancelTaskOperation.name ||
    operation === continueTaskOperation.name || operation === retryTaskOperation.name
}

// The composition root calls this once and hands the same table to every transport.
export function createHandlerTable(services: HandlerServices = {}): HandlerTable {
  const { platform, catalog, tasks, artifacts, inputs, grants, directories, tools, approvals, runtime, workbench } = services
  const delivery = artifacts?.delivery
  const tickets = artifacts?.tickets
  const lookupWorkspace = platform?.lookupRequest
  const lookupChangeset = platform?.lookupChangeset
  const lookupTask = tasks?.lookupTaskRequest
  const lookupDelivery = delivery?.lookupRetryRequest
  const changesetLookup = (operation: string) => operation === resolveWorkspaceChangesOperation.name ||
    operation === closeWorkspaceChangesRecoveryOperation.name
  const lookupRequest = lookupWorkspace || lookupChangeset || lookupTask || lookupDelivery
    ? (session: LocalSession, input: OperationInput<typeof lookupRequestOperation>) => {
      if (lookupDelivery && input.operation === retryDeliveryOperation.name) return lookupDelivery(session, input)
      if (lookupTask && isTaskLookup(input.operation)) return lookupTask(session, input)
      if (lookupChangeset && changesetLookup(input.operation)) {
        const found = lookupChangeset(session, {
          operation: input.operation, idempotency_key: input.idempotency_key,
          changeset_id: input.changeset_id ?? '',
        })
        if (found) return { status: 'found' as const, resource: found }
        return { status: 'not_found' as const }
      }
      if (lookupWorkspace) return lookupWorkspace(session, input)
      throw new PlatformError('CAPABILITY_REQUIRED')
    }
    : undefined
  const getStatus = platform?.getStatus
  const issueGrant = grants?.issueGrant
  const issueDirectoryGrant = issueGrant
    ? (session: LocalSession, input: OperationInput<typeof desktopIssueDirectoryGrant>) =>
      issueGrant(session, {
        path: input.path, purpose: input.purpose,
        ...(input.workspace_id ? { workspace_id: input.workspace_id } : {}),
      })
    : undefined
  const getCapabilities = platform
    ? () => ({
      schema_version: 1 as const,
      model_binding_selection: Boolean(tasks),
      event_versions: tasks ? [1] : [],
    })
    : undefined

  // HTTP-mapped entries come first in contract path order so OpenAPI output stays stable.
  return [
    entry(getStatusOperation, null, getStatus && (() => getStatus()), getStatusHttp),
    entry(getCapabilitiesOperation, null, getCapabilities, getCapabilitiesHttp),
    entry(browseDirectoriesOperation, operationCapabilities['directories.browse'], directories?.browse, browseDirectoriesHttp),
    entry(selectDirectoryOperation, operationCapabilities['directories.select'], directories?.select, selectDirectoryHttp),
    entry(listWorkspacesOperation, operationCapabilities['workspaces.list'], platform?.listWorkspaces, listWorkspacesHttp),
    entry(createWorkspaceOperation, operationCapabilities['workspaces.create'], platform?.createWorkspace, createWorkspaceHttp),
    entry(renameWorkspaceOperation, operationCapabilities['workspaces.rename'], platform?.renameWorkspace, renameWorkspaceHttp),
    entry(archiveWorkspaceOperation, operationCapabilities['workspaces.archive'], platform?.archiveWorkspace, archiveWorkspaceHttp),
    entry(restoreWorkspaceOperation, operationCapabilities['workspaces.restore'], platform?.restoreWorkspace, restoreWorkspaceHttp),
    entry(bindDirectoryOperation, operationCapabilities['workspaces.bindDirectory'], platform?.bindDirectory, bindDirectoryHttp),
    entry(trustDirectoryOperation, operationCapabilities['workspaces.trustDirectory'], platform?.trustDirectory, trustDirectoryHttp),
    entry(setIsolationPolicyOperation, operationCapabilities['workspaces.setIsolationPolicy'], platform?.setIsolationPolicy, setIsolationPolicyHttp),
    entry(directoryStatusOperation, operationCapabilities['workspaces.directoryStatus'], platform?.directoryStatus, directoryStatusHttp),
    entry(uploadInputsOperation, operationCapabilities['inputs.upload'], inputs?.uploadInputs, uploadInputsHttp),
    entry(listAgentsOperation, operationCapabilities['agents.list'], catalog?.listAgents, listAgentsHttp),
    entry(catalogRuntimeOptionsOperation, operationCapabilities['agents.runtimeOptions'], catalog?.runtimeOptions,
      catalogRuntimeOptionsHttp),
    entry(saveRuntimeProfileOperation, operationCapabilities['agents.saveRuntimeProfile'], catalog?.saveRuntimeProfile,
      saveRuntimeProfileHttp),
    entry(agentRunSummaryOperation, operationCapabilities['agents.runSummary'], catalog?.getAgentRunSummary, agentRunSummaryHttp),
    entry(submitTaskOperation, operationCapabilities['tasks.submit'], tasks?.submitTask, submitTaskHttp),
    entry(continueTaskOperation, operationCapabilities['tasks.continue'], tasks?.continueTask, continueTaskHttp),
    entry(listTasksOperation, operationCapabilities['tasks.list'], tasks?.listTasks, listTasksHttp),
    entry(recentTasksOperation, operationCapabilities['tasks.recent'], tasks?.listRecentTasks, recentTasksHttp),
    entry(getTaskOperation, operationCapabilities['tasks.get'], tasks?.getTask, getTaskHttp),
    entry(cancelTaskOperation, operationCapabilities['tasks.cancel'], tasks?.cancelTask, cancelTaskHttp),
    entry(inspectTaskOperation, operationCapabilities['tasks.inspect'], tasks?.inspectTask, inspectTaskHttp),
    entry(sessionEventsOperation, operationCapabilities['sessions.events'], tasks?.listSessionEvents, sessionEventsHttp),
    entry(sessionMessagesOperation, operationCapabilities['sessions.messages'], tasks?.listSessionMessages, sessionMessagesHttp),
    entry(taskTimelineOperation, operationCapabilities['tasks.timeline'], tasks?.taskTimeline, taskTimelineHttp),
    entry(listDeliveriesOperation, operationCapabilities['deliveries.list'], delivery?.listDeliveries, listDeliveriesHttp),
    entry(retryDeliveryOperation, operationCapabilities['deliveries.retry'], delivery?.retryDelivery, retryDeliveryHttp),
    entry(artifactProvenanceOperation, operationCapabilities['deliveries.provenance'], delivery?.provenance, artifactProvenanceHttp),
    entry(lookupRequestOperation, operationCapabilities['requests.lookup'], lookupRequest, lookupRequestHttp),
    entry(retryTaskOperation, operationCapabilities['tasks.retry'], tasks?.retryTask, retryTaskHttp),
    entry(taskContextOperation, operationCapabilities['tasks.context'], tasks?.taskContext, taskContextHttp),
    entry(runtimeDiagnosticsOperation, operationCapabilities['runtime.diagnostics'], tasks?.runtimeDiagnostics,
      runtimeDiagnosticsHttp),
    entry(runtimeOverviewOperation, operationCapabilities['runtime.overview'], runtime?.overview, runtimeOverviewHttp),
    entry(workbenchOverviewOperation, operationCapabilities['workbench.overview'], workbench?.overview, workbenchOverviewHttp),
    entry(runtimeReprobeOperation, operationCapabilities['runtime.reprobe'], runtime?.reprobe, runtimeReprobeHttp),
    entry(identityCurrentOperation, operationCapabilities['identity.current'], platform?.currentIdentity, identityCurrentHttp),
    entry(switchRoleOperation, operationCapabilities['identity.switchRole'], platform?.switchRole, switchRoleHttp),
    entry(toolsListOperation, operationCapabilities['tools.list'], tools?.listTools, toolsListHttp),
    entry(approvalsListOperation, operationCapabilities['approvals.list'], approvals?.listApprovals, approvalsListHttp),
    entry(approvalGetOperation, operationCapabilities['approvals.get'], approvals?.getApproval, approvalGetHttp),
    entry(approvalDecideOperation, operationCapabilities['approvals.decide'], approvals?.decideApproval, approvalDecideHttp),
    entry(auditListOperation, operationCapabilities['audit.list'], approvals?.listAudit, auditListHttp),
    entry(workspaceChangesOperation, operationCapabilities['executions.workspaceChanges'], platform?.workspaceChanges),
    entry(previewWorkspaceChangesOperation, operationCapabilities['executions.previewWorkspaceChanges'],
      platform?.previewWorkspaceChanges),
    entry(resolveWorkspaceChangesOperation, operationCapabilities['executions.resolveWorkspaceChanges'],
      platform?.resolveWorkspaceChanges),
    entry(closeWorkspaceChangesRecoveryOperation, operationCapabilities['executions.closeWorkspaceChangesRecovery'],
      platform?.closeWorkspaceChangesRecovery),
    entry(desktopIssueDirectoryGrant, operationCapabilities['directories.issueGrant'], issueDirectoryGrant),
    entry(saveAgentDraftOperation, operationCapabilities['agents.saveDraft'], catalog?.saveDraft, saveAgentDraftHttp),
    entry(discardAgentDraftOperation, operationCapabilities['agents.discardDraft'], catalog?.discardDraft, discardAgentDraftHttp),
    entry(publishAgentOperation, operationCapabilities['agents.publish'], catalog?.publishAgent, publishAgentHttp),
    entry(getAgentOperation, operationCapabilities['agents.get'], catalog?.getAgent, getAgentHttp),
    entry(listAgentVersionsOperation, operationCapabilities['agents.versions'], catalog?.listAgentVersions, listAgentVersionsHttp),
    entry(disableAgentOperation, operationCapabilities['agents.disable'], catalog?.disableAgent, disableAgentHttp),
    entry(enableAgentOperation, operationCapabilities['agents.enable'], catalog?.enableAgent, enableAgentHttp),
    entry(desktopIssueArtifactTicket, operationCapabilities['artifacts.issueTicket'], tickets?.issue),
    entry(desktopConsumeArtifactTicket, operationCapabilities['artifacts.consumeTicket'], tickets?.consume),
    entry(createReviewOperation, operationCapabilities['reviews.create'], tasks?.createReview),
  ]
}
