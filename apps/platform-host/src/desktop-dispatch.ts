// Desktop IPC dispatcher: validates requests and maps public operations to platform services.
import type { z } from 'zod/v4'
import {
  agentRunSummaryOperation, listAgentsOperation, createWorkspaceOperation, getCapabilitiesOperation, getStatusOperation,
  identityCurrentOperation, switchRoleOperation,
  listWorkspacesOperation, lookupRequestOperation, submitTaskOperation, listTasksOperation, recentTasksOperation, getTaskOperation, cancelTaskOperation,
  continueTaskOperation, retryTaskOperation, inspectTaskOperation, listDeliveriesOperation, sessionEventsOperation,
  sessionMessagesOperation, taskTimelineOperation, taskContextOperation, runtimeDiagnosticsOperation, createReviewOperation,
  publishAgentOperation, getAgentOperation, listAgentVersionsOperation, uploadInputsOperation, toolsListOperation,
  approvalsListOperation, approvalGetOperation, approvalDecideOperation, auditListOperation,
  retryDeliveryOperation, artifactProvenanceOperation,
  operationErrorCodes, operationFailure, renameWorkspaceOperation,
  type CommandMetadata, type Operation,
} from '@mofang/contracts/public'
import {
  desktopConsumeArtifactTicket, desktopIssueArtifactTicket, desktopReply, desktopRequest, type DesktopReply, type DesktopRequest,
} from '@mofang/contracts/internal'
import {
  PlatformError, type ApprovalOperations, type InputOperations, type LocalSession, type PiCatalog,
  type ResultDelivery, type TaskOperations, type ToolCatalogOperations, type WorkspacePlatform,
} from '@mofang/platform-core'
import type { createArtifactTickets } from './artifact-tickets.js'

function asPlatformError(error: unknown): PlatformError | undefined {
  if (error instanceof PlatformError) return error
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined
  const code = operationErrorCodes.find(candidate => candidate === error.code)
  if (!code) return undefined
  const fieldErrors = 'fieldErrors' in error && Array.isArray(error.fieldErrors) ? error.fieldErrors : undefined
  return new PlatformError(code, fieldErrors as PlatformError['fieldErrors'])
}

function register<Input extends z.ZodType, Output extends z.ZodType>(
  operation: { name: string; input: Input; output: Output; idempotency: Operation['idempotency'] },
  handle: (session: LocalSession, input: z.output<Input>, metadata: CommandMetadata) => z.output<Output> | Promise<z.output<Output>>,
) {
  return { name: operation.name, async run(session: LocalSession, request: DesktopRequest, traceId: string): Promise<DesktopReply['response']> {
    const data = operation.input.safeParse(request.input)
    if (!data.success) {
      throw new PlatformError('MALFORMED_REQUEST', data.error.issues.map(issue => ({
        field: issue.path.map(String).join('.') || 'input', code: issue.code,
      })))
    }
    if ((operation.idempotency === 'required') !== (request.idempotency_key !== undefined)) {
      throw new PlatformError('MALFORMED_REQUEST', [{ field: 'idempotency_key', code: 'required' }])
    }
    const result = await handle(session, data.data, {
      request_id: request.request_id, idempotency_key: request.idempotency_key ?? '',
    })
    return { ok: true, request_id: request.request_id, trace_id: traceId, data: operation.output.parse(result) }
  } }
}

export function createDesktopDispatch(
  platform: WorkspacePlatform, authorize: (session: LocalSession) => unknown, newId: () => string,
  catalog?: Pick<PiCatalog, 'listAgents' | 'getAgentRunSummary' | 'publishAgent' | 'getAgent' | 'listAgentVersions'>,
  tasks?: TaskOperations,
  executionEnabled = false,
  artifacts?: { delivery: ResultDelivery; tickets: ReturnType<typeof createArtifactTickets> },
  inputs?: InputOperations,
  tools?: Pick<ToolCatalogOperations, 'listTools'>,
  approvals?: Pick<ApprovalOperations, 'listApprovals' | 'getApproval' | 'decideApproval' | 'listAudit'>,
) {
  const registrations = [
    register(getStatusOperation, () => platform.getStatus()),
    register(getCapabilitiesOperation, () => ({ schema_version: 1 as const, model_binding_selection: Boolean(tasks),
      event_versions: executionEnabled ? [1] : [] })),
    register(identityCurrentOperation, platform.currentIdentity),
    register(switchRoleOperation, platform.switchRole),
    register(listWorkspacesOperation, platform.listWorkspaces),
    register(createWorkspaceOperation, platform.createWorkspace),
    register(renameWorkspaceOperation, platform.renameWorkspace),
    register(lookupRequestOperation, (session, input) =>
      tasks && (input.operation === submitTaskOperation.name || input.operation === cancelTaskOperation.name ||
        input.operation === continueTaskOperation.name || input.operation === retryTaskOperation.name)
        ? tasks.lookupTaskRequest(session, input) : platform.lookupRequest(session, input)),
    ...(inputs ? [register(uploadInputsOperation, inputs.uploadInputs)] : []),
    ...(tools ? [register(toolsListOperation, (session, input) => tools.listTools(session, input))] : []),
    ...(approvals ? [
      register(approvalsListOperation, approvals.listApprovals),
      register(approvalGetOperation, approvals.getApproval),
      register(approvalDecideOperation, approvals.decideApproval),
      register(auditListOperation, approvals.listAudit),
    ] : []),
    ...(catalog ? [register(listAgentsOperation, catalog.listAgents),
      register(agentRunSummaryOperation, catalog.getAgentRunSummary),
      register(publishAgentOperation, catalog.publishAgent),
      register(getAgentOperation, catalog.getAgent),
      register(listAgentVersionsOperation, catalog.listAgentVersions)] : []),
    ...(artifacts ? [
      register(listDeliveriesOperation, artifacts.delivery.listDeliveries),
      register(retryDeliveryOperation, artifacts.delivery.retryDelivery),
      register(artifactProvenanceOperation, artifacts.delivery.provenance),
      register(desktopIssueArtifactTicket, artifacts.tickets.issue),
      register(desktopConsumeArtifactTicket, artifacts.tickets.consume),
    ] : []),
    ...(tasks ? [
      register(submitTaskOperation, tasks.submitTask), register(continueTaskOperation, tasks.continueTask),
      register(retryTaskOperation, tasks.retryTask),
      register(listTasksOperation, tasks.listTasks),
      register(recentTasksOperation, tasks.listRecentTasks),
      register(getTaskOperation, tasks.getTask), register(cancelTaskOperation, tasks.cancelTask),
      register(createReviewOperation, tasks.createReview),
      register(sessionMessagesOperation, tasks.listSessionMessages),
      register(taskTimelineOperation, tasks.taskTimeline),
      register(taskContextOperation, tasks.taskContext),
      register(runtimeDiagnosticsOperation, tasks.runtimeDiagnostics),
      ...(executionEnabled ? [register(inspectTaskOperation, tasks.inspectTask),
        register(sessionEventsOperation, tasks.listSessionEvents)] : []),
    ] : []),
  ]
  const operations = new Map(registrations.map(operation => [operation.name, operation.run]))

  return (raw: unknown, session: LocalSession | null, generation: string) => {
    const parsed = desktopRequest.safeParse(raw)
    if (!parsed.success || parsed.data.generation !== generation) return
    const request = parsed.data
    return executeRequest(request, session, generation)
  }

  async function executeRequest(request: DesktopRequest, session: LocalSession | null, generation: string) {
    const trace = newId()
    let response: DesktopReply['response']
    try {
      if (!session || !authorize(session)) throw new PlatformError('SESSION_EXPIRED')
      const execute = operations.get(request.operation)
      if (!execute) throw new PlatformError('CAPABILITY_REQUIRED')
      response = await execute(session, request, trace)
    } catch (error) {
      // Dual module graphs (source TS vs built JS) can produce distinct PlatformError classes; validate by shape.
      const failure = asPlatformError(error)
      const code = failure?.code ?? 'INTERNAL_ERROR'
      response = operationFailure(request.request_id, trace, code, 'platform',
        code === 'INTERNAL_ERROR' && request.idempotency_key !== undefined, failure?.fieldErrors)
    }
    return desktopReply.parse({
      kind: 'desktop.reply', version: 1, generation, id: request.id, operation: request.operation, response,
    })
  }
}
