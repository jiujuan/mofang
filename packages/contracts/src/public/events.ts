// Public session event, replay frame and timeline contracts shared by Desktop IPC and HTTP transports.
import { z } from 'zod/v4'
import { eventSequenceSchema, idSchema, revisionSchema, sha256Schema, textSchema, timestampSchema } from '../shared/fields.js'
import { deliverySummarySchema } from './deliveries.js'
import { apiErrorSchema } from './errors.js'
import { executionStateSchema, failurePhaseSchema, runtimeOutcomeSchema, taskResultSchema } from './executions.js'
import type { Operation } from './operation.js'
import { pageLimitSchema } from './pagination.js'
import { eventCursorSchema, taskViewSchema } from './tasks.js'
import { toolPolicyDecisions, toolPolicyReasonCodes } from './tools.js'
import {
  workspaceChangeSummarySchema, workspaceDirectoryKindSchema, workspaceDirectoryTrustSchema,
  workspaceIsolationPolicySchema, workspaceResolvedModeSchema,
} from './workspaces.js'

const eventBaseSchema = z.object({
  event_id: idSchema,
  event_version: z.literal(1),
  session_id: idSchema,
  task_id: idSchema,
  turn_id: idSchema.optional(),
  execution_id: idSchema,
  attempt_no: z.int().positive().optional(),
  sequence: eventSequenceSchema,
  source: z.enum(['adapter', 'platform', 'collector']),
  occurred_at: timestampSchema,
  received_at: timestampSchema,
})

export const sessionEventSchema = z.discriminatedUnion('event_type', [
  eventBaseSchema.extend({
    event_type: z.literal('task.accepted'),
    payload: z.object({ execution_state: z.literal('Queued') }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('execution.state_changed'),
    payload: z.object({ execution_state: executionStateSchema, task_result: taskResultSchema }),
  }),
  // A failed turn was retried: the turn stays fixed while a new attempt (execution) is queued.
  eventBaseSchema.extend({
    event_type: z.literal('task.retried'),
    payload: z.object({
      attempt_no: z.int().positive(),
      previous_execution_id: idSchema,
      execution_state: z.literal('Queued'),
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('runtime.finished'),
    payload: z.object({ outcome: runtimeOutcomeSchema }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('runtime.failed'),
    payload: z.object({ code: apiErrorSchema.shape.code, diagnostic_id: idSchema, failure_phase: failurePhaseSchema }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('delivery.updated'),
    payload: z.object({ item: deliverySummarySchema, artifact_ids: z.array(idSchema) }),
  }),
  // Live assistant output. These events advance the session cursor but never change the task revision.
  // message_id is optional on deltas so historical events and delta-only adapters remain valid.
  eventBaseSchema.extend({
    event_type: z.literal('assistant.thinking'),
    payload: z.object({ delta: z.string().min(1).max(4096), message_id: idSchema.optional() }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('assistant.answer'),
    payload: z.object({ delta: z.string().min(1).max(4096), message_id: idSchema.optional() }),
  }),
  // Message boundaries emitted by the adapter: start -> N deltas with the same message_id -> end.
  eventBaseSchema.extend({
    event_type: z.literal('assistant.message.start'),
    payload: z.strictObject({ message_id: idSchema, channel: z.enum(['thinking', 'answer']) }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('assistant.message.end'),
    payload: z.strictObject({ message_id: idSchema, channel: z.enum(['thinking', 'answer']) }),
  }),
  // Controlled tool lifecycle: host records requests/decisions, worker reports execution summaries.
  // Payloads carry only the tool id, argument hash, redacted summary, decision, duration and bounded result/error text.
  eventBaseSchema.extend({
    event_type: z.literal('tool.requested'),
    payload: z.object({
      tool_name: z.string().trim().min(1).max(128),
      arguments_hash: sha256Schema,
      argument_summary: z.string().max(1024),
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('tool.decided'),
    payload: z.object({
      tool_name: z.string().trim().min(1).max(128),
      arguments_hash: sha256Schema,
      decision: z.enum(toolPolicyDecisions),
      reason_code: z.enum(toolPolicyReasonCodes),
      argument_summary: z.string().max(1024),
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('tool.started'),
    payload: z.object({ tool_name: z.string().trim().min(1).max(128), request_id: idSchema }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('tool.finished'),
    payload: z.object({
      tool_name: z.string().trim().min(1).max(128),
      request_id: idSchema,
      duration_ms: z.int().min(0).max(86_400_000).optional(),
      result_summary: z.string().max(512),
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('tool.failed'),
    payload: z.object({
      tool_name: z.string().trim().min(1).max(128),
      request_id: idSchema,
      duration_ms: z.int().min(0).max(86_400_000).optional(),
      error_summary: z.string().max(512),
    }),
  }),
  // Workspace directory and changeset lifecycle events carry identifiers, enums and revisions only.
  eventBaseSchema.extend({
    event_type: z.literal('workspace.directory_bound'),
    payload: z.strictObject({
      workspace_id: idSchema,
      directory_id: idSchema,
      kind: workspaceDirectoryKindSchema,
      trust: workspaceDirectoryTrustSchema,
      isolation_policy: workspaceIsolationPolicySchema,
      resolved_mode: workspaceResolvedModeSchema,
      revision: revisionSchema,
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('workspace.directory_trust_changed'),
    payload: z.strictObject({
      workspace_id: idSchema,
      directory_id: idSchema,
      trust: workspaceDirectoryTrustSchema,
      revision: revisionSchema,
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('workspace.directory_unavailable'),
    payload: z.strictObject({
      workspace_id: idSchema,
      directory_id: idSchema,
      trust: z.enum(['missing', 'unavailable']),
      revision: revisionSchema,
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('task.workspace_ready'),
    payload: z.strictObject({
      workspace_id: idSchema,
      directory_id: idSchema,
      resolved_mode: workspaceResolvedModeSchema,
      revision: revisionSchema,
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('execution.changes_ready'),
    payload: z.strictObject({
      changeset_id: idSchema,
      revision: revisionSchema,
      summary: workspaceChangeSummarySchema,
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('execution.conflict_detected'),
    payload: z.strictObject({
      changeset_id: idSchema,
      revision: revisionSchema,
      conflict_count: z.int().nonnegative().max(512),
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('execution.changes_applied'),
    payload: z.strictObject({
      changeset_id: idSchema,
      revision: revisionSchema,
    }),
  }),
  eventBaseSchema.extend({
    event_type: z.literal('execution.changes_recovery_required'),
    payload: z.strictObject({
      changeset_id: idSchema,
      operation_id: idSchema,
      revision: revisionSchema,
    }),
  }),
])

const eventFrame = z.object({ kind: z.literal('event'), task_revision: revisionSchema, event: sessionEventSchema })
const gapFrame = z.object({
  kind: z.literal('gap'),
  from_sequence: eventSequenceSchema,
  to_sequence: eventSequenceSchema,
  reason: textSchema,
  snapshot: taskViewSchema,
}).refine(frame => frame.from_sequence <= frame.to_sequence)

export const sessionFrameSchema = z.discriminatedUnion('kind', [
  eventFrame,
  z.object({ kind: z.literal('snapshot'), snapshot: taskViewSchema }),
  gapFrame,
  z.strictObject({ kind: z.literal('access_revoked'), reason: textSchema }),
  z.strictObject({ kind: z.literal('heartbeat') }),
  z.object({ kind: z.literal('error'), error: apiErrorSchema }),
])

const eventSelector = z.object({
  kind: z.literal('event'),
  event: z.object({ event_version: z.int().positive(), event_type: textSchema }),
})

export function readSessionFrame(value: unknown) {
  const frame = sessionFrameSchema.safeParse(value)
  if (frame.success) return { kind: 'frame', frame: frame.data } as const
  const selector = eventSelector.safeParse(value)
  if (selector.success && selector.data.event.event_version !== 1) {
    return { kind: 'refresh_snapshot', reason: 'unsupported_event_version' } as const
  }
  return { kind: 'refresh_snapshot', reason: 'invalid_or_unknown_frame' } as const
}

export const sessionWatchSchema = z.strictObject({
  session_id: idSchema,
  after_event_id: idSchema.optional(),
})
export const sessionSubscriptionSchema = z.strictObject({ subscription_id: idSchema })
export const sessionUnwatchResultSchema = z.strictObject({ closed: z.literal(true) })

export const watchSessionSubscription = {
  name: 'sessions.watch',
  input: sessionWatchSchema,
  receipt: sessionSubscriptionSchema,
  frame: sessionFrameSchema,
  error: apiErrorSchema,
} as const

export const unwatchSessionSubscription = {
  name: 'sessions.unwatch',
  input: sessionSubscriptionSchema,
  receipt: sessionUnwatchResultSchema,
  error: apiErrorSchema,
} as const

export const sessionEventsOperation = {
  name: 'sessions.events', kind: 'query', idempotency: 'none',
  input: sessionWatchSchema.extend({ limit: pageLimitSchema.optional() }),
  output: z.object({
    frames: z.array(z.discriminatedUnion('kind', [eventFrame, gapFrame])),
    next_cursor: eventCursorSchema.nullable(),
    high_watermark: eventCursorSchema,
    replay_floor: eventSequenceSchema.optional(),
  }),
  error: apiErrorSchema,
} as const satisfies Operation

export const sessionMessageSchema = z.strictObject({
  message_id: idSchema,
  session_id: idSchema,
  task_id: idSchema,
  turn_id: idSchema,
  turn_no: z.int().positive(),
  role: z.enum(['user', 'assistant']),
  // outcome_notice marks a platform-written summary for an unfinished turn; older hosts omit it.
  kind: z.enum(['answer', 'outcome_notice']).optional(),
  sequence: eventSequenceSchema,
  content: textSchema,
  created_at: timestampSchema,
})

export const sessionMessagesOperation = {
  name: 'sessions.messages', kind: 'query', idempotency: 'none',
  input: z.strictObject({
    session_id: idSchema,
    turn_id: idSchema.optional(),
    cursor: idSchema.optional(),
    limit: pageLimitSchema.optional(),
  }),
  output: z.strictObject({
    items: z.array(sessionMessageSchema),
    next_cursor: idSchema.nullable(),
  }),
  error: apiErrorSchema,
} as const satisfies Operation

export const timelineMessageSchema = z.strictObject({
  message_id: idSchema,
  role: z.enum(['user', 'assistant']),
  kind: z.enum(['answer', 'outcome_notice']).optional(),
  text: textSchema,
  sequence: eventSequenceSchema,
  created_at: timestampSchema,
})

export const timelineClarificationSchema = z.strictObject({
  awaiting_input: z.literal(true),
  message_id: idSchema.nullable(),
  text: textSchema.nullable(),
})

export const timelineFileSchema = z.strictObject({
  event_id: idSchema,
  item: deliverySummarySchema,
  artifact_ids: z.array(idSchema),
  occurred_at: timestampSchema,
})

export const timelineErrorSchema = z.strictObject({
  event_id: idSchema,
  code: apiErrorSchema.shape.code,
  diagnostic_id: idSchema,
  failure_phase: failurePhaseSchema,
  occurred_at: timestampSchema,
})

export const turnTimelineSchema = z.strictObject({
  turn_id: idSchema,
  turn_no: z.int().positive(),
  status: taskResultSchema,
  execution_id: idSchema.nullable(),
  attempt_no: z.int().positive().optional(),
  execution_state: executionStateSchema.nullable(),
  created_at: timestampSchema,
  messages: z.array(timelineMessageSchema),
  clarification: timelineClarificationSchema.nullable(),
  progress: z.array(sessionEventSchema),
  files: z.array(timelineFileSchema),
  errors: z.array(timelineErrorSchema),
})

export const taskTimelineOperation = {
  name: 'tasks.timeline', kind: 'query', idempotency: 'none',
  input: z.strictObject({
    task_id: idSchema,
    turn_id: idSchema.optional(),
  }),
  output: z.strictObject({
    task_id: idSchema,
    turns: z.array(turnTimelineSchema),
  }),
  error: apiErrorSchema,
} as const satisfies Operation

export type SessionEvent = z.output<typeof sessionEventSchema>
export type SessionFrame = z.output<typeof sessionFrameSchema>
export type SessionWatch = z.output<typeof sessionWatchSchema>
export type SessionMessage = z.output<typeof sessionMessageSchema>
export type SessionMessagesResult = z.output<typeof sessionMessagesOperation.output>
export type TurnTimeline = z.output<typeof turnTimelineSchema>
export type TaskTimelineResult = z.output<typeof taskTimelineOperation.output>
