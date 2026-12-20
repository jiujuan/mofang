// Read-only runtime diagnostics projection: whitelisted startup/error summaries, never raw logs or bodies.
import { z } from 'zod/v4'
import { idSchema, stableIdSchema, timestampSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import { failurePhaseSchema } from './executions.js'
import type { Operation, OperationInput } from './operation.js'

// Only classification codes may leave the platform. Unknown stored codes collapse to INTERNAL_ERROR.
export const runtimeDiagnosticCodes = [
  'MALFORMED_REQUEST', 'ACCESS_DENIED', 'RESOURCE_NOT_FOUND', 'CAPABILITY_REQUIRED', 'SESSION_EXPIRED',
  'PLATFORM_UNAVAILABLE', 'PLATFORM_TIMEOUT', 'MODEL_ACCESS_RESTRICTED', 'CONTEXT_LIMIT_EXCEEDED',
  'INPUT_REF_UNAVAILABLE', 'INPUT_INVALID', 'INPUT_TOO_MANY', 'INPUT_TOO_LARGE', 'INPUT_UNSUPPORTED_TYPE',
  'INPUT_NAME_CONFLICT', 'INVALID_MODEL_BINDING', 'INVALID_AGENT_RELEASE', 'VERSION_CHANGED',
  'EXECUTION_NOT_RETRYABLE', 'REVIEW_EVIDENCE_INVALID', 'REVIEW_EVIDENCE_INSUFFICIENT', 'REVIEW_NOT_ALLOWED',
  'ARTIFACT_UNAVAILABLE', 'ARTIFACT_TICKET_INVALID', 'ARTIFACT_SAVE_FAILED', 'ARTIFACT_COPY_FAILED',
  'RETRY_NOT_ALLOWED', 'SOURCE_UNAVAILABLE', 'WORKSPACE_LIMIT_EXCEEDED', 'WORKSPACE_PATH_REJECTED',
  'WORKSPACE_EDIT_UNSUPPORTED', 'WORKSPACE_PROVISION_FAILED', 'INTERNAL_ERROR',
] as const

export const runtimeDiagnosticCodeSchema = z.enum(runtimeDiagnosticCodes)

export const runtimeDiagnosticSelectorSchema = z.strictObject({
  diagnostic_id: stableIdSchema.optional(),
  instance_id: stableIdSchema.optional(),
}).refine(
  input => (input.diagnostic_id === undefined) !== (input.instance_id === undefined),
  { message: 'exactly_one_selector', path: [] },
)

export const runtimeDiagnosticStartupStageSchema = z.enum([
  'not_started', 'command_queued', 'command_sent', 'command_accepted', 'runtime_started', 'unknown',
])

export const runtimeDiagnosticErrorSchema = z.strictObject({
  code: runtimeDiagnosticCodeSchema,
  failure_phase: failurePhaseSchema.nullable(),
  event_diagnostic_id: idSchema.nullable(),
  occurrence_at: timestampSchema.nullable(),
})

export const runtimeDiagnosticHintsSchema = z.strictObject({
  retryable: z.boolean(),
  restricted: z.boolean(),
})

export const runtimeDiagnosticEntrySchema = z.strictObject({
  diagnostic_id: idSchema,
  task_id: idSchema,
  execution_id: idSchema,
  turn_id: idSchema,
  attempt_no: z.int().positive(),
  runtime: z.enum(['pi', 'codex']),
  startup_stage: runtimeDiagnosticStartupStageSchema,
  startup_at: timestampSchema.nullable(),
  error: runtimeDiagnosticErrorSchema.nullable(),
  hints: runtimeDiagnosticHintsSchema,
  occurred_at: timestampSchema,
})

export const runtimeDiagnosticsResultSchema = z.strictObject({
  entries: z.array(runtimeDiagnosticEntrySchema).max(50),
})

export const runtimeDiagnosticsOperation = {
  name: 'runtime.diagnostics', kind: 'query', idempotency: 'none',
  input: runtimeDiagnosticSelectorSchema, output: runtimeDiagnosticsResultSchema, error: apiErrorSchema,
} as const satisfies Operation

export const runtimeDiagnosticsQuerySchema = runtimeDiagnosticSelectorSchema

export const runtimeDiagnosticsHttp = {
  operation: runtimeDiagnosticsOperation,
  method: 'GET',
  path: '/api/v1/runtime/diagnostics',
  query: runtimeDiagnosticsQuerySchema,
  successStatus: 200,
} as const

export type RuntimeDiagnosticSelector = OperationInput<typeof runtimeDiagnosticsOperation>
export type RuntimeDiagnosticsResult = z.output<typeof runtimeDiagnosticsResultSchema>
export type RuntimeDiagnosticEntry = z.output<typeof runtimeDiagnosticEntrySchema>
export type RuntimeDiagnosticError = z.output<typeof runtimeDiagnosticErrorSchema>
