// Public tool catalog contracts: read-only tool summaries and policy decision vocabulary.
import { z } from 'zod/v4'
import { stableIdSchema, textSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import type { Operation } from './operation.js'

export const toolStatusSchema = z.enum(['enabled', 'disabled'])
export const toolRiskLevelSchema = z.enum(['low', 'high'])
// User-selected confirmation level for one execution: read_only asks before writes and commands, auto keeps the
// agent's declared approval mode, full_access skips confirmations inside the hard tool-policy limits.
export const approvalLevelSchema = z.enum(['read_only', 'auto', 'full_access'])
export const defaultApprovalLevel: ApprovalLevel = 'auto'

export const toolParameterConstraintSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  required: z.boolean(),
  summary: textSchema,
})

export const toolSummarySchema = z.strictObject({
  tool_id: stableIdSchema,
  name: textSchema,
  purpose: textSchema,
  status: toolStatusSchema,
  version: z.int().positive(),
  risk_level: toolRiskLevelSchema,
  parameter_constraints: z.array(toolParameterConstraintSchema).max(16),
})

export const toolsListSchema = z.strictObject({
  items: z.array(toolSummarySchema).max(64),
})

export const toolsListOperation = {
  name: 'tools.list', kind: 'query', idempotency: 'none',
  input: z.strictObject({}),
  output: toolsListSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const toolsListHttp = {
  operation: toolsListOperation,
  method: 'GET',
  path: '/api/v1/tools',
  query: toolsListOperation.input,
  successStatus: 200,
} as const

export const toolPolicyDecisions = ['allow', 'deny', 'require_approval'] as const
export const toolPolicyReasonCodes = [
  'allowed_workspace_operation',
  'approval_required',
  'tool_not_registered',
  'tool_disabled',
  'tool_not_bound',
  'invalid_arguments',
  'path_outside_root',
  'host_path_forbidden',
  'symlink_forbidden',
  'credential_field_forbidden',
  'command_not_allowed',
  'approval_unavailable',
  'approval_granted',
  'approval_rejected',
  'approval_invalidated',
  'approval_cancelled',
  'approval_timed_out',
  'execution_stopped',
  'worker_disconnected',
  'default_deny',
] as const

export const toolPolicyDecisionSchema = z.strictObject({
  decision: z.enum(toolPolicyDecisions),
  reason_code: z.enum(toolPolicyReasonCodes),
  tool_id: z.string().min(1).max(128),
  argument_summary: z.string().max(1024),
})

export type ApprovalLevel = z.output<typeof approvalLevelSchema>
export type ToolStatus = z.output<typeof toolStatusSchema>
export type ToolRiskLevel = z.output<typeof toolRiskLevelSchema>
export type ToolParameterConstraint = z.output<typeof toolParameterConstraintSchema>
export type ToolSummary = z.output<typeof toolSummarySchema>
export type ToolPolicyDecisionKind = (typeof toolPolicyDecisions)[number]
export type ToolPolicyReasonCode = (typeof toolPolicyReasonCodes)[number]
export type ToolPolicyDecision = z.output<typeof toolPolicyDecisionSchema>
