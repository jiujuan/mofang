// Trusted Host-Worker command, response and report protocol; host paths and credentials stay internal.
import { z } from 'zod/v4'
import {
  gatewayRouteSchema, revisionSchema, sha256Schema, stableIdSchema, textSchema, timestampSchema,
} from '../shared/fields.js'
import { toolPolicyReasonCodes } from '../public/tools.js'
import { runtimeKindSchema, runtimeProbeInfoFields } from './runtime.js'
import { turnStartContextSchema } from './task-snapshots.js'

// Single authoritative approval window: the Host owns the clock, the Worker's timer is only a
// longer safety net derived from the start plan. Both ends reference this default.
export const defaultApprovalDeadlineMs = 120_000
export const approvalFallbackGraceMs = 30_000
// Output token budget carried by the start plan. Adapters use this value instead of a local cap,
// and keep the model context window large enough to leave room for the prompt.
export const defaultMaxOutputTokens = 32_768
export const maxOutputTokensLimit = 65_536

const correlation = {
  version: z.literal(1),
  generation: z.uuid(),
  command_id: z.uuid(),
}
const execution = { execution_id: stableIdSchema, revision: revisionSchema }
const executionRef = { ...correlation, ...execution }
// Trusted Host-only workspace layout for staged executions. Paths stay on the internal channel and never
// appear in public DTOs, events or diagnostics; legacy plans omit the field and use a private per-turn root.
const workspacePlanSchema = z.strictObject({
  mode: z.enum(['staging', 'worktree']),
  work_root: z.string().min(1).max(4096).refine(path => !path.includes('\0')),
  execution_root: z.string().min(1).max(4096).refine(path => !path.includes('\0')),
  inputs_root: z.string().min(1).max(4096).refine(path => !path.includes('\0')),
  output_root: z.string().min(1).max(4096).refine(path => !path.includes('\0')),
  access_mode: z.enum(['read_only', 'workspace_write']),
})

const startPlanSchema = z.strictObject({
  runtime: runtimeKindSchema,
  route: gatewayRouteSchema,
  goal: z.string().trim().min(1).max(8000),
  instructions: z.string().optional(),
  // Only the rendered transcript crosses to the Worker; profiles, bindings and policy stay host-side.
  context: turnStartContextSchema.optional(),
  // Authoritative execution budget from the released profile; adapters must not clamp it locally.
  execution_timeout_ms: z.int().positive().max(86_400_000),
  // Authoritative single-response output budget; absent means defaultMaxOutputTokens.
  max_output_tokens: z.int().positive().max(maxOutputTokensLimit).optional(),
  // Host-side approval deadline duration; Worker keeps a longer fallback timer only as a safety net.
  approval_deadline_ms: z.int().positive().max(86_400_000),
  // Staged task copy and per-turn isolated roots; absent for legacy per-execution temp roots.
  workspace: workspacePlanSchema.optional(),
})

export const workerCommandSchema = z.discriminatedUnion('command', [
  z.strictObject({ ...correlation, kind: z.literal('worker.command'), command: z.literal('probe') }),
  z.strictObject({ ...executionRef, kind: z.literal('worker.command'), command: z.literal('start'), plan: startPlanSchema }),
  z.strictObject({
    ...executionRef, kind: z.literal('worker.command'), command: z.literal('interrupt'),
    reason: z.enum(['user_request', 'timeout', 'shutdown']),
  }),
  z.strictObject({
    ...executionRef, kind: z.literal('worker.command'), command: z.literal('inspect'),
    previous_generation: z.uuid().optional(),
  }),
  z.strictObject({
    ...executionRef, kind: z.literal('worker.command'), command: z.literal('tool_decision'),
    request_id: z.uuid(), decision: z.enum(['allow', 'deny', 'pending_approval']),
    reason_code: z.enum(toolPolicyReasonCodes),
  }),
  z.strictObject({ ...correlation, kind: z.literal('worker.command'), command: z.literal('close') }),
])

const responseFields = { ...correlation, kind: z.literal('worker.response') }
export const runtimeProbeSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), version: z.string().regex(/^\d+\.\d+\.\d+$/), ...runtimeProbeInfoFields }),
  z.strictObject({ status: z.literal(['missing', 'incompatible', 'unavailable']), ...runtimeProbeInfoFields }),
])
export const gatewayProbeSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ready'),
    version: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
    routes: z.array(z.strictObject({
      route: gatewayRouteSchema, routing: z.enum(['exact', 'unsafe', 'unverified']),
    })).max(512),
  }),
  z.strictObject({
    status: z.literal(['missing', 'unavailable', 'incompatible']),
    reason: z.enum(['command_missing', 'status_unavailable', 'unsafe_address', 'identity_mismatch',
      'catalog_unavailable', 'unsupported_version', 'worker_unavailable']),
    version: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
  }),
])
export const runtimeEnginesProbeSchema = z.strictObject({
  pi: runtimeProbeSchema.optional(),
  codex: runtimeProbeSchema.optional(),
})
export type RuntimeCatalogProbe = {
  runtime: z.output<typeof runtimeProbeSchema>
  gateway: z.output<typeof gatewayProbeSchema>
  engines?: z.output<typeof runtimeEnginesProbeSchema>
}
export type PiCatalogProbe = RuntimeCatalogProbe
const responseFailure = {
  ok: z.literal(false),
  code: z.enum(['not_available', 'invalid_state', 'stale_revision', 'execution_mismatch', 'runtime_error']),
}
const failureWithoutRun = z.strictObject({ ...responseFields, ...responseFailure, command: z.literal(['probe', 'close']) })
const failureWithRun = z.strictObject({
  ...responseFields, ...execution, ...responseFailure, command: z.literal(['start', 'interrupt', 'inspect']),
})

const unconfirmedEvidenceSchema = z.strictObject({
  outcome: z.literal('unknown'), evidence: z.literal('unconfirmed'),
  reason: z.enum(['missing_settled', 'connection_lost', 'timeout', 'identity_unconfirmed', 'protocol_error']),
})

export const runtimeEvidenceSchema = z.discriminatedUnion('evidence', [
  z.strictObject({
    outcome: z.literal('normal'), evidence: z.literal('settled_with_final_answer'),
    actual_route: gatewayRouteSchema.nullable(), candidate_text: textSchema.max(1024 * 1024),
  }),
  z.strictObject({
    outcome: z.literal('failed'), evidence: z.literal('settled_with_failure'),
    code: z.enum(['authentication_failed', 'permission_denied', 'rate_limited', 'quota_exhausted', 'model_unavailable',
      'invalid_answer', 'stream_incomplete', 'request_failed']),
    http_status: z.int().min(400).max(599).optional(),
    retry_until: timestampSchema.optional(),
  }),
  z.strictObject({
    outcome: z.literal('failed'), evidence: z.literal('owned_process_exited'),
    exit_code: z.int().nullable(), signal: stableIdSchema.nullable(),
  }),
  z.strictObject({
    outcome: z.literal('failed'), evidence: z.literal('not_started'),
    code: z.enum([
      'runtime_unavailable', 'routing_unavailable', 'model_mismatch', 'rpc_setup_failed', 'prompt_handled',
      'workspace_path_rejected', 'workspace_edit_unsupported',
    ]),
  }),
  z.strictObject({
    outcome: z.literal('interrupted'), evidence: z.literal('settled_aborted'),
    interrupt_command_id: z.uuid(),
  }),
  z.strictObject({
    outcome: z.literal('interrupted'), evidence: z.literal('stopped_before_prompt'),
    interrupt_command_id: z.uuid(),
  }),
  unconfirmedEvidenceSchema,
]).refine(result => result.evidence !== 'owned_process_exited' || result.exit_code !== null || result.signal !== null)

export const workerRunStateSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal(['preparing', 'starting', 'running', 'interrupting']) }),
  z.strictObject({ state: z.literal('finished'), evidence: runtimeEvidenceSchema })
    .refine(run => run.evidence.outcome !== 'unknown'),
  z.strictObject({
    state: z.literal('unknown'), last_trusted_at: timestampSchema.nullable(), evidence: unconfirmedEvidenceSchema,
  }),
])

const workerDiagnostics = z.array(z.enum(['stderr_output', 'stderr_truncated', 'cleanup_failed'])).max(2).optional()

// Best-effort live content streamed from the native runtime to the Host.
// Unlike worker.report, progress never carries run-state or completion evidence.
export const workerProgressSchema = z.strictObject({
  kind: z.literal('worker.progress'),
  version: z.literal(1),
  generation: z.uuid(),
  command_id: z.uuid(),
  execution_id: stableIdSchema,
  revision: revisionSchema,
  source_key: stableIdSchema,
  occurred_at: timestampSchema,
  channel: z.enum(['thinking', 'answer']),
  // Absent on legacy progress messages from older Workers; delta is the implied phase.
  phase: z.enum(['start', 'delta', 'end']).optional(),
  // Boundaries always carry a message id; deltas may omit it for legacy delta-only adapters.
  message_id: stableIdSchema.optional(),
  delta: z.string().max(4096),
}).refine(progress => (progress.phase ?? 'delta') !== 'delta' || progress.delta.length > 0)
  .refine(progress => (progress.phase ?? 'delta') === 'delta' || progress.message_id !== undefined)

export const workerResponseSchema = z.union([
  failureWithoutRun,
  failureWithRun,
  z.strictObject({
    ...responseFields, ok: z.literal(true), command: z.literal('probe'),
    runtime: runtimeProbeSchema, gateway: gatewayProbeSchema.optional(), engines: runtimeEnginesProbeSchema.optional(),
  }),
  z.strictObject({
    ...responseFields, ...execution, ok: z.literal(true),
    command: z.literal(['start', 'interrupt']), disposition: z.literal('accepted'),
  }),
  z.strictObject({
    ...responseFields, ...execution, ok: z.literal(true), command: z.literal('inspect'), run: workerRunStateSchema,
    diagnostics: workerDiagnostics,
  }),
  z.strictObject({ ...responseFields, ok: z.literal(true), command: z.literal('close'), disposition: z.literal('closed') }),
])

// Host deduplicates by (generation, execution_id, source_key). revision echoes the originating command.
export const workerReportSchema = z.strictObject({
  ...executionRef,
  kind: z.literal('worker.report'),
  source_key: stableIdSchema,
  occurred_at: timestampSchema,
  run: workerRunStateSchema,
  diagnostics: workerDiagnostics,
  native_session_id: z.string().trim().min(1).max(512).optional(),
})

// Worker -> Host tool request: arguments stay in-process and are re-validated by the host policy engine;
// only the hash and redacted summary may reach persisted events.
const toolMessageRef = { ...executionRef, kind: z.literal('worker.tool_request') }
export const workerToolRequestSchema = z.strictObject({
  ...toolMessageRef,
  request_id: z.uuid(),
  tool_name: z.string().trim().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()).refine(value => {
    try { return JSON.stringify(value).length <= 64 * 1024 } catch { return false }
  }, 'tool_arguments_too_large'),
  arguments_hash: sha256Schema,
  argument_summary: z.string().max(1024),
  allowed_roots: z.array(z.string().trim().min(1).max(64)).min(1).max(8),
  symlinks: z.array(z.string().min(1).max(4096)).max(64),
  occurred_at: timestampSchema,
})

// Worker -> Host report of a request the Worker denied on its own (fallback timeout, invalid
// arguments, stop or default deny). It carries no arguments: the Host already holds the summary.
export const workerToolResultSchema = z.strictObject({
  kind: z.literal('worker.tool_result'),
  ...executionRef,
  request_id: z.uuid(),
  reason_code: z.enum(toolPolicyReasonCodes),
  occurred_at: timestampSchema,
})

// Worker -> Host report of a tool call denied locally before any request reached the Host
// (unmapped tool name or rejected argument shape). It carries only the tool name and reason code.
export const workerToolDenialSchema = z.strictObject({
  kind: z.literal('worker.tool_denial'),
  ...executionRef,
  request_id: z.uuid(),
  tool_name: z.string().trim().min(1).max(128),
  reason_code: z.enum(toolPolicyReasonCodes),
  occurred_at: timestampSchema,
})

// Worker -> Host tool lifecycle summary for an allowed request (idempotent by request_id + status on the host).
export const workerToolEventSchema = z.strictObject({
  kind: z.literal('worker.tool_event'),
  ...executionRef,
  request_id: z.uuid(),
  status: z.enum(['started', 'finished', 'failed']),
  occurred_at: timestampSchema,
  duration_ms: z.int().min(0).max(86_400_000).optional(),
  detail: z.string().max(512).optional(),
})

export type WorkerCommand = z.output<typeof workerCommandSchema>
export type WorkerResponse = z.output<typeof workerResponseSchema>
export type WorkerReport = z.output<typeof workerReportSchema>
export type WorkerToolRequest = z.output<typeof workerToolRequestSchema>
export type WorkerToolEvent = z.output<typeof workerToolEventSchema>
export type WorkerToolResult = z.output<typeof workerToolResultSchema>
export type WorkerToolDenial = z.output<typeof workerToolDenialSchema>
export type WorkerMessage = WorkerReport | WorkerToolRequest | WorkerToolEvent | WorkerToolResult | WorkerToolDenial
export type RuntimeProbeContract = z.output<typeof runtimeProbeSchema>
export type WorkerProgress = z.output<typeof workerProgressSchema>
export type RuntimeEvidence = z.output<typeof runtimeEvidenceSchema>
export type WorkerRunState = z.output<typeof workerRunStateSchema>

export function parseWorkerCommand(value: unknown, generation: string): WorkerCommand | null {
  const parsed = workerCommandSchema.safeParse(value)
  return parsed.success && parsed.data.generation === generation ? parsed.data : null
}

export function parseWorkerResponse(value: unknown, expected: WorkerCommand): WorkerResponse | null {
  const parsed = workerResponseSchema.safeParse(value)
  if (!parsed.success) return null
  const response = parsed.data
  if (response.generation !== expected.generation || response.command_id !== expected.command_id ||
      response.command !== expected.command) return null
  if ('execution_id' in expected && (!('execution_id' in response) ||
      response.execution_id !== expected.execution_id || response.revision !== expected.revision)) return null
  return response
}

export function parseWorkerReport(
  value: unknown, expected: Extract<WorkerCommand, { execution_id: string }>,
): WorkerReport | null {
  const parsed = workerReportSchema.safeParse(value)
  if (!parsed.success) return null
  const report = parsed.data
  return report.generation === expected.generation && report.command_id === expected.command_id &&
    report.execution_id === expected.execution_id && report.revision === expected.revision ? report : null
}
