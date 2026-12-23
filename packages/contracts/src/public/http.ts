// HTTP mappings for the public operations exposed by the local Web entry.
// A mapping only describes a route; the host handler table decides whether it is enabled.
import { z } from 'zod/v4'
import { idSchema } from '../shared/fields.js'
import {
  agentRunSummaryOperation, catalogRuntimeOptionsOperation, disableAgentOperation, discardAgentDraftOperation,
  enableAgentOperation, getAgentOperation, listAgentVersionsOperation, listAgentsOperation, publishAgentOperation,
  saveAgentDraftOperation, saveRuntimeProfileOperation,
} from './agents.js'
import {
  artifactProvenanceOperation, listDeliveriesOperation, retryDeliveryOperation,
} from './deliveries.js'
import {
  sessionEventsOperation, sessionMessagesOperation, taskTimelineOperation,
} from './events.js'
import {
  getCapabilitiesOperation, getStatusOperation,
} from './platform.js'
import { lookupRequestOperation } from './requests.js'
import {
  cancelTaskOperation, getTaskOperation, inspectTaskOperation, listTasksOperation, recentTasksOperation,
} from './tasks.js'
import {
  archiveWorkspaceOperation, bindDirectoryOperation, createWorkspaceOperation, directoryStatusOperation,
  renameWorkspaceOperation, restoreWorkspaceOperation,
  setIsolationPolicyOperation, trustDirectoryOperation, uploadInputsOperation, listWorkspacesOperation,
} from './workspaces.js'

export const commandHeadersSchema = z.object({
  'x-request-id': idSchema,
  'idempotency-key': idSchema,
})

const workspaceParamsSchema = z.strictObject({ workspace_id: idSchema })
const taskParamsSchema = z.strictObject({ task_id: idSchema })
const sessionParamsSchema = z.strictObject({ session_id: idSchema })
const agentParamsSchema = z.strictObject({ agent_id: idSchema })

export const getStatusHttp = {
  operation: getStatusOperation, method: 'GET', path: '/api/v1/status', query: getStatusOperation.input, successStatus: 200,
} as const

export const getCapabilitiesHttp = {
  operation: getCapabilitiesOperation, method: 'GET', path: '/api/v1/capabilities', query: getCapabilitiesOperation.input, successStatus: 200,
} as const

export const listWorkspacesHttp = {
  operation: listWorkspacesOperation, method: 'GET', path: '/api/v1/workspaces', query: listWorkspacesOperation.input, successStatus: 200,
} as const

export const createWorkspaceHttp = {
  operation: createWorkspaceOperation, method: 'POST', path: '/api/v1/workspaces', headers: commandHeadersSchema, successStatus: 200,
} as const

export const renameWorkspaceHttp = {
  operation: renameWorkspaceOperation, method: 'POST', path: '/api/v1/workspaces/:workspace_id/rename',
  params: workspaceParamsSchema, headers: commandHeadersSchema, successStatus: 200,
} as const

export const archiveWorkspaceHttp = {
  operation: archiveWorkspaceOperation, method: 'POST', path: '/api/v1/workspaces/:workspace_id/archive',
  params: workspaceParamsSchema, headers: commandHeadersSchema, successStatus: 200,
} as const

export const restoreWorkspaceHttp = {
  operation: restoreWorkspaceOperation, method: 'POST', path: '/api/v1/workspaces/:workspace_id/restore',
  params: workspaceParamsSchema, headers: commandHeadersSchema, successStatus: 200,
} as const

export const bindDirectoryHttp = {
  operation: bindDirectoryOperation, method: 'POST', path: '/api/v1/workspaces/:workspace_id/directory/bind',
  params: workspaceParamsSchema, headers: commandHeadersSchema, successStatus: 200,
} as const

export const trustDirectoryHttp = {
  operation: trustDirectoryOperation, method: 'POST', path: '/api/v1/workspaces/:workspace_id/directory/trust',
  params: workspaceParamsSchema, headers: commandHeadersSchema, successStatus: 200,
} as const

export const setIsolationPolicyHttp = {
  operation: setIsolationPolicyOperation, method: 'POST', path: '/api/v1/workspaces/:workspace_id/directory/isolation',
  params: workspaceParamsSchema, headers: commandHeadersSchema, successStatus: 200,
} as const

export const directoryStatusHttp = {
  operation: directoryStatusOperation, method: 'GET', path: '/api/v1/workspaces/:workspace_id/directory',
  params: workspaceParamsSchema, successStatus: 200,
} as const

export const uploadInputsHttp = {
  operation: uploadInputsOperation, method: 'POST', path: '/api/v1/inputs', headers: commandHeadersSchema, successStatus: 200,
} as const

export const listAgentsHttp = {
  operation: listAgentsOperation, method: 'GET', path: '/api/v1/agents', query: listAgentsOperation.input, successStatus: 200,
} as const

export const catalogRuntimeOptionsHttp = {
  operation: catalogRuntimeOptionsOperation, method: 'GET', path: '/api/v1/agents/runtime-options',
  query: catalogRuntimeOptionsOperation.input, successStatus: 200,
} as const

export const saveRuntimeProfileHttp = {
  operation: saveRuntimeProfileOperation, method: 'POST', path: '/api/v1/agents/runtime-profiles',
  headers: commandHeadersSchema, successStatus: 200,
} as const

export const saveAgentDraftHttp = {
  operation: saveAgentDraftOperation, method: 'POST', path: '/api/v1/agents/drafts',
  headers: commandHeadersSchema, successStatus: 200,
} as const

export const discardAgentDraftHttp = {
  operation: discardAgentDraftOperation, method: 'POST', path: '/api/v1/agents/drafts/discard',
  headers: commandHeadersSchema, successStatus: 200,
} as const

export const publishAgentHttp = {
  operation: publishAgentOperation, method: 'POST', path: '/api/v1/agents/publish',
  headers: commandHeadersSchema, successStatus: 200,
} as const

export const getAgentHttp = {
  operation: getAgentOperation, method: 'GET', path: '/api/v1/agents/:agent_id',
  params: agentParamsSchema,
  query: z.strictObject({ agent_version_id: idSchema.optional() }),
  successStatus: 200,
} as const

export const listAgentVersionsHttp = {
  operation: listAgentVersionsOperation, method: 'GET', path: '/api/v1/agents/:agent_id/versions',
  params: agentParamsSchema,
  query: z.strictObject({ cursor: idSchema.optional(), limit: z.int().min(1).max(100).optional() }),
  successStatus: 200,
} as const

export const disableAgentHttp = {
  operation: disableAgentOperation, method: 'POST', path: '/api/v1/agents/:agent_id/disable',
  params: agentParamsSchema, headers: commandHeadersSchema, successStatus: 200,
} as const

export const enableAgentHttp = {
  operation: enableAgentOperation, method: 'POST', path: '/api/v1/agents/:agent_id/enable',
  params: agentParamsSchema, headers: commandHeadersSchema, successStatus: 200,
} as const

export const agentRunSummaryHttp = {
  operation: agentRunSummaryOperation, method: 'GET', path: '/api/v1/agents/:agent_id/run-summary',
  params: agentParamsSchema,
  query: z.strictObject({ refresh: z.boolean().optional() }),
  successStatus: 200,
} as const

export const listTasksHttp = {
  operation: listTasksOperation, method: 'GET', path: '/api/v1/tasks', query: listTasksOperation.input, successStatus: 200,
} as const

export const recentTasksHttp = {
  operation: recentTasksOperation, method: 'GET', path: '/api/v1/tasks/recent', query: recentTasksOperation.input, successStatus: 200,
} as const

export const getTaskHttp = {
  operation: getTaskOperation, method: 'GET', path: '/api/v1/tasks/:task_id', params: taskParamsSchema, successStatus: 200,
} as const

export const cancelTaskHttp = {
  operation: cancelTaskOperation, method: 'POST', path: '/api/v1/tasks/:task_id/cancel',
  params: taskParamsSchema, headers: commandHeadersSchema, successStatus: 200,
} as const

export const inspectTaskHttp = {
  operation: inspectTaskOperation, method: 'GET', path: '/api/v1/tasks/:task_id/inspect', params: taskParamsSchema, successStatus: 200,
} as const

export const sessionEventsHttp = {
  operation: sessionEventsOperation, method: 'GET', path: '/api/v1/sessions/:session_id/events',
  params: sessionParamsSchema,
  query: z.strictObject({ after_event_id: idSchema.optional(), limit: z.int().min(1).max(100).optional() }),
  successStatus: 200,
} as const

export const sessionMessagesHttp = {
  operation: sessionMessagesOperation, method: 'GET', path: '/api/v1/sessions/:session_id/messages',
  params: sessionParamsSchema,
  query: z.strictObject({ turn_id: idSchema.optional(), cursor: idSchema.optional(), limit: z.int().min(1).max(100).optional() }),
  successStatus: 200,
} as const

export const taskTimelineHttp = {
  operation: taskTimelineOperation, method: 'GET', path: '/api/v1/tasks/:task_id/timeline',
  params: taskParamsSchema, query: z.strictObject({ turn_id: idSchema.optional() }), successStatus: 200,
} as const

export const listDeliveriesHttp = {
  operation: listDeliveriesOperation, method: 'GET', path: '/api/v1/deliveries',
  query: listDeliveriesOperation.input, successStatus: 200,
} as const

export const retryDeliveryHttp = {
  operation: retryDeliveryOperation, method: 'POST', path: '/api/v1/deliveries/retry',
  headers: commandHeadersSchema, successStatus: 200,
} as const

export const artifactProvenanceHttp = {
  operation: artifactProvenanceOperation, method: 'GET', path: '/api/v1/artifacts/:artifact_id/provenance',
  params: z.strictObject({ artifact_id: idSchema }), successStatus: 200,
} as const

export const lookupRequestHttp = {
  operation: lookupRequestOperation, method: 'GET', path: '/api/v1/requests/lookup',
  query: lookupRequestOperation.input, successStatus: 200,
} as const
