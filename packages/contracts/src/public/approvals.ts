// Public approval and audit contracts: redacted request views, one-shot decisions and read-only audit entries.
import { z } from 'zod/v4'
import { idSchema, revisionSchema, sha256Schema, textSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import { commandRequestSchema, type Operation } from './operation.js'
import { approvalLevelSchema } from './tools.js'

export const approveSchema = z.strictObject({
  expected_revision: revisionSchema,
  arguments_hash: sha256Schema,
})
export const rejectSchema = approveSchema.extend({ reason: textSchema })

export const approvalStatusSchema = z.enum([
  'Pending', 'Approved', 'Rejected', 'Expired', 'Cancelled', 'Superseded', 'Invalidated',
])
export const approvalRiskSchema = z.enum(['low', 'high'])
export const approvalConsumptionSchema = z.enum(['Unused', 'Claimed', 'Invalidated'])

export const approvalSummarySchema = z.object({
  approval_id: idSchema,
  status: approvalStatusSchema,
})
export const approvalDecisionSchema = approvalSummarySchema.extend({
  operation_id: idSchema,
  consumption: approvalConsumptionSchema,
  effect: z.enum(['NotSent', 'Sent', 'Confirmed', 'Failed', 'Unknown']),
  revision: revisionSchema,
})

// Summaries never carry raw arguments, file bodies, credentials or host paths. The argument hash lets the UI
// bind its decision to the exact reviewed arguments; task_title is a redacted single-line label for list views.
export const approvalViewSchema = z.strictObject({
  approval_id: idSchema,
  execution_id: idSchema,
  tool_name: textSchema,
  risk_level: approvalRiskSchema,
  status: approvalStatusSchema,
  argument_summary: z.string().max(1024),
  arguments_hash: sha256Schema,
  approval_level: approvalLevelSchema,
  task_title: z.string().max(200),
  requester_id: idSchema,
  requested_at: z.int().nonnegative(),
  expires_at: z.int().positive(),
  decided_at: z.int().nonnegative().nullable(),
  decision_reason: z.string().max(128).nullable(),
  revision: revisionSchema,
})
export const approvalsListSchema = z.strictObject({
  items: z.array(approvalViewSchema).max(64),
})
export const approvalGetInputSchema = z.strictObject({ approval_id: idSchema })

export const approvalDecideInputSchema = z.strictObject({
  approval_id: idSchema,
  decision: z.enum(['approve', 'reject']),
  expected_revision: revisionSchema,
  arguments_hash: sha256Schema,
  reason: textSchema.max(256).optional(),
})
export const approvalDecisionResultSchema = z.strictObject({
  approval_id: idSchema,
  operation_id: idSchema,
  status: z.enum(['Approved', 'Rejected']),
  consumption: approvalConsumptionSchema,
  revision: revisionSchema,
  decided_at: z.int().nonnegative(),
})

export const auditEntrySchema = z.strictObject({
  id: idSchema,
  actor_id: idSchema,
  role: z.enum(['Admin', 'Builder', 'Member', 'Approver', 'System']),
  operation: textSchema,
  object_type: textSchema,
  object_id: idSchema,
  outcome: textSchema,
  reason_code: textSchema,
  created_at: z.int().nonnegative(),
})
export const auditListInputSchema = z.strictObject({
  operation: z.string().regex(/^[a-z][a-z0-9._]{0,63}$/).optional(),
  since: z.int().nonnegative().optional(),
  until: z.int().nonnegative().optional(),
})
export const auditListSchema = z.strictObject({
  items: z.array(auditEntrySchema).max(200),
})

export const approvalsListOperation = {
  name: 'approvals.list', kind: 'query', idempotency: 'none',
  input: z.strictObject({}),
  output: approvalsListSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const approvalGetOperation = {
  name: 'approvals.get', kind: 'query', idempotency: 'none',
  input: approvalGetInputSchema,
  output: approvalViewSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const approvalDecideOperation = {
  name: 'approvals.decide', kind: 'command', idempotency: 'required',
  input: approvalDecideInputSchema,
  output: approvalDecisionResultSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const auditListOperation = {
  name: 'audit.list', kind: 'query', idempotency: 'none',
  input: auditListInputSchema,
  output: auditListSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const approvalDecideRequestSchema = commandRequestSchema(approvalDecideOperation)

export const approvalParamsSchema = z.strictObject({ approval_id: idSchema })
export const approvalDecideHeadersSchema = z.object({
  'x-request-id': idSchema,
  'idempotency-key': idSchema,
})

export const approvalsListHttp = {
  operation: approvalsListOperation, method: 'GET', path: '/api/v1/approvals',
  query: approvalsListOperation.input, successStatus: 200,
} as const
export const approvalGetHttp = {
  operation: approvalGetOperation, method: 'GET', path: '/api/v1/approvals/:approval_id',
  params: approvalParamsSchema, successStatus: 200,
} as const
export const approvalDecideHttp = {
  operation: approvalDecideOperation, method: 'POST', path: '/api/v1/approvals/:approval_id/decide',
  params: approvalParamsSchema, headers: approvalDecideHeadersSchema, successStatus: 200,
} as const
export const auditListHttp = {
  operation: auditListOperation, method: 'GET', path: '/api/v1/audit',
  query: auditListOperation.input, successStatus: 200,
} as const

export type Approve = z.output<typeof approveSchema>
export type Reject = z.output<typeof rejectSchema>
export type ApprovalDecision = z.output<typeof approvalDecisionSchema>
export type ApprovalStatus = z.output<typeof approvalStatusSchema>
export type ApprovalRisk = z.output<typeof approvalRiskSchema>
export type ApprovalView = z.output<typeof approvalViewSchema>
export type ApprovalDecisionResult = z.output<typeof approvalDecisionResultSchema>
export type AuditEntry = z.output<typeof auditEntrySchema>
