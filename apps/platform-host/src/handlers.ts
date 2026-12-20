// Static host handler table: desktop IPC dispatch and HTTP routes are both generated from this table.
import type { z } from 'zod/v4'
import {
  agentRunSummaryOperation, approvalDecideHttp, approvalDecideOperation, approvalGetHttp, approvalGetOperation,
  approvalsListHttp, approvalsListOperation, artifactProvenanceOperation, auditListHttp, auditListOperation,
  bindDirectoryOperation, cancelTaskOperation, closeWorkspaceChangesRecoveryOperation, continueTaskOperation,
  createReviewOperation, createWorkspaceOperation,
  directoryStatusOperation, getAgentOperation, getCapabilitiesOperation, getStatusOperation, getTaskOperation,
  previewWorkspaceChangesOperation, resolveWorkspaceChangesOperation,
  identityCurrentHttp, identityCurrentOperation, inspectTaskOperation, listAgentsOperation, listAgentVersionsOperation,
  listDeliveriesOperation, listTasksOperation, listWorkspacesOperation, lookupRequestOperation, publishAgentOperation,
  recentTasksOperation, renameWorkspaceOperation, retryDeliveryOperation, retryTaskHttp, retryTaskOperation,
  runtimeDiagnosticsHttp, runtimeDiagnosticsOperation, setIsolationPolicyOperation, sessionEventsOperation,
  sessionMessagesOperation, submitTaskOperation, switchRoleHttp, switchRoleOperation, taskContextHttp,
  taskContextOperation, taskTimelineOperation, toolsListHttp, toolsListOperation, trustDirectoryOperation,
  uploadInputsOperation, workspaceChangesOperation,
  type CommandMetadata, type Operation, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import { desktopConsumeArtifactTicket, desktopIssueArtifactTicket, desktopIssueDirectoryGrant } from '@mofang/contracts/internal'
import {
  operationCapabilities, PlatformError,
  type ApprovalOperations, type Capability, type DirectoryGrants, type InputOperations, type LocalSession, type PiCatalog,
  type ResultDelivery, type TaskOperations, type ToolCatalogOperations, type WorkspacePlatform, type ArtifactTickets,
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
  catalog?: Partial<Pick<PiCatalog, 'listAgents' | 'getAgentRunSummary' | 'publishAgent' | 'getAgent' | 'listAgentVersions'>>
  tasks?: Partial<TaskOperations>
  artifacts?: {
    delivery?: Partial<ResultDelivery>
    tickets?: Partial<ArtifactTickets>
  }
  inputs?: Partial<InputOperations>
  grants?: Partial<Pick<DirectoryGrants, 'issueGrant'>>
  tools?: Partial<Pick<ToolCatalogOperations, 'listTools'>>
  approvals?: Partial<Pick<ApprovalOperations, 'listApprovals' | 'getApproval' | 'decideApproval' | 'listAudit'>>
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
  const { platform, catalog, tasks, artifacts, inputs, grants, tools, approvals } = services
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
    entry(retryTaskOperation, operationCapabilities['tasks.retry'], tasks?.retryTask, retryTaskHttp),
    entry(taskContextOperation, operationCapabilities['tasks.context'], tasks?.taskContext, taskContextHttp),
    entry(runtimeDiagnosticsOperation, operationCapabilities['runtime.diagnostics'], tasks?.runtimeDiagnostics,
      runtimeDiagnosticsHttp),
    entry(identityCurrentOperation, operationCapabilities['identity.current'], platform?.currentIdentity, identityCurrentHttp),
    entry(switchRoleOperation, operationCapabilities['identity.switchRole'], platform?.switchRole, switchRoleHttp),
    entry(toolsListOperation, operationCapabilities['tools.list'], tools?.listTools, toolsListHttp),
    entry(approvalsListOperation, operationCapabilities['approvals.list'], approvals?.listApprovals, approvalsListHttp),
    entry(approvalGetOperation, operationCapabilities['approvals.get'], approvals?.getApproval, approvalGetHttp),
    entry(approvalDecideOperation, operationCapabilities['approvals.decide'], approvals?.decideApproval, approvalDecideHttp),
    entry(auditListOperation, operationCapabilities['audit.list'], approvals?.listAudit, auditListHttp),
    entry(getStatusOperation, null, getStatus && (() => getStatus())),
    entry(getCapabilitiesOperation, null, getCapabilities),
    entry(listWorkspacesOperation, operationCapabilities['workspaces.list'], platform?.listWorkspaces),
    entry(createWorkspaceOperation, operationCapabilities['workspaces.create'], platform?.createWorkspace),
    entry(renameWorkspaceOperation, operationCapabilities['workspaces.rename'], platform?.renameWorkspace),
    entry(bindDirectoryOperation, operationCapabilities['workspaces.bindDirectory'], platform?.bindDirectory),
    entry(trustDirectoryOperation, operationCapabilities['workspaces.trustDirectory'], platform?.trustDirectory),
    entry(setIsolationPolicyOperation, operationCapabilities['workspaces.setIsolationPolicy'], platform?.setIsolationPolicy),
    entry(directoryStatusOperation, operationCapabilities['workspaces.directoryStatus'], platform?.directoryStatus),
    entry(workspaceChangesOperation, operationCapabilities['executions.workspaceChanges'], platform?.workspaceChanges),
    entry(previewWorkspaceChangesOperation, operationCapabilities['executions.previewWorkspaceChanges'],
      platform?.previewWorkspaceChanges),
    entry(resolveWorkspaceChangesOperation, operationCapabilities['executions.resolveWorkspaceChanges'],
      platform?.resolveWorkspaceChanges),
    entry(closeWorkspaceChangesRecoveryOperation, operationCapabilities['executions.closeWorkspaceChangesRecovery'],
      platform?.closeWorkspaceChangesRecovery),
    entry(desktopIssueDirectoryGrant, operationCapabilities['directories.issueGrant'], issueDirectoryGrant),
    entry(lookupRequestOperation, operationCapabilities['requests.lookup'], lookupRequest),
    entry(uploadInputsOperation, operationCapabilities['inputs.upload'], inputs?.uploadInputs),
    entry(listAgentsOperation, operationCapabilities['agents.list'], catalog?.listAgents),
    entry(agentRunSummaryOperation, operationCapabilities['agents.runSummary'], catalog?.getAgentRunSummary),
    entry(publishAgentOperation, operationCapabilities['agents.publish'], catalog?.publishAgent),
    entry(getAgentOperation, operationCapabilities['agents.get'], catalog?.getAgent),
    entry(listAgentVersionsOperation, operationCapabilities['agents.versions'], catalog?.listAgentVersions),
    entry(listDeliveriesOperation, operationCapabilities['deliveries.list'], delivery?.listDeliveries),
    entry(retryDeliveryOperation, operationCapabilities['deliveries.retry'], delivery?.retryDelivery),
    entry(artifactProvenanceOperation, operationCapabilities['deliveries.provenance'], delivery?.provenance),
    entry(desktopIssueArtifactTicket, operationCapabilities['artifacts.issueTicket'], tickets?.issue),
    entry(desktopConsumeArtifactTicket, operationCapabilities['artifacts.consumeTicket'], tickets?.consume),
    entry(submitTaskOperation, operationCapabilities['tasks.submit'], tasks?.submitTask),
    entry(continueTaskOperation, operationCapabilities['tasks.continue'], tasks?.continueTask),
    entry(listTasksOperation, operationCapabilities['tasks.list'], tasks?.listTasks),
    entry(recentTasksOperation, operationCapabilities['tasks.recent'], tasks?.listRecentTasks),
    entry(getTaskOperation, operationCapabilities['tasks.get'], tasks?.getTask),
    entry(cancelTaskOperation, operationCapabilities['tasks.cancel'], tasks?.cancelTask),
    entry(createReviewOperation, operationCapabilities['reviews.create'], tasks?.createReview),
    entry(sessionMessagesOperation, operationCapabilities['sessions.messages'], tasks?.listSessionMessages),
    entry(taskTimelineOperation, operationCapabilities['tasks.timeline'], tasks?.taskTimeline),
    entry(inspectTaskOperation, operationCapabilities['tasks.inspect'], tasks?.inspectTask),
    entry(sessionEventsOperation, operationCapabilities['sessions.events'], tasks?.listSessionEvents),
  ]
}
