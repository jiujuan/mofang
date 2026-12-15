// Public review command contract: records a reviewer's evidence-backed conclusion for an unknown execution.
import { z } from 'zod/v4'
import { idSchema, revisionSchema, textSchema, timestampSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import { executionStateSchema, taskResultSchema } from './executions.js'
import type { Operation } from './operation.js'

export const reviewConclusionSchema = z.enum([
  'unresolved', 'running', 'not_sent', 'stopped', 'timed_out', 'failed', 'normal',
])

export const reviewRecordSchema = z.strictObject({
  review_id: idSchema,
  execution_id: idSchema,
  task_id: idSchema,
  reviewer_id: idSchema,
  expected_revision: revisionSchema,
  conclusion: reviewConclusionSchema,
  reason: z.string().min(1).max(1000),
  evidence_refs: z.array(idSchema).min(1).max(32),
  created_at: timestampSchema,
  execution_state: executionStateSchema,
  task_result: taskResultSchema,
  revision: revisionSchema,
  execution_revision: revisionSchema,
})

export const createReviewOperation = {
  name: 'reviews.create', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    execution_id: idSchema,
    expected_revision: revisionSchema,
    conclusion: reviewConclusionSchema,
    reason: z.string().trim().min(1).max(1000),
    evidence_refs: z.array(idSchema).min(1).max(32),
    // A recovered final answer is still only staged for delivery verification, never directly delivered.
    candidate_text: textSchema.max(1024 * 1024).optional(),
  }),
  output: reviewRecordSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export type ReviewConclusion = z.output<typeof reviewConclusionSchema>
export type ReviewRecord = z.output<typeof reviewRecordSchema>
