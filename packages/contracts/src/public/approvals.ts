import { z } from 'zod/v4'
import { idSchema, revisionSchema, sha256Schema, textSchema } from '../shared/fields.js'

export const approveSchema = z.strictObject({
  expected_revision: revisionSchema,
  arguments_hash: sha256Schema,
})
export const rejectSchema = approveSchema.extend({ reason: textSchema })

export const approvalSummarySchema = z.object({
  approval_id: idSchema,
  status: z.enum(['Pending', 'Approved', 'Rejected', 'Expired', 'Cancelled', 'Superseded']),
})
export const approvalDecisionSchema = approvalSummarySchema.extend({
  operation_id: idSchema,
  consumption: z.enum(['Unused', 'Claimed', 'Invalidated']),
  effect: z.enum(['NotSent', 'Sent', 'Confirmed', 'Failed', 'Unknown']),
  revision: revisionSchema,
})

export type Approve = z.output<typeof approveSchema>
export type Reject = z.output<typeof rejectSchema>
export type ApprovalDecision = z.output<typeof approvalDecisionSchema>
