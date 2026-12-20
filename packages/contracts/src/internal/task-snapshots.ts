import { z } from 'zod/v4'
import { gatewayRouteSchema, idSchema, modelIdSchema, revisionSchema, sha256Schema, stableIdSchema, timestampSchema } from '../shared/fields.js'
import { modelRouteSummarySchema } from '../public/agents.js'
import { runtimeKindSchema } from './runtime.js'

export const piTaskSpecSchema = z.strictObject({
  binding: z.strictObject({
    agent_id: idSchema, agent_version_id: idSchema, model_binding_id: stableIdSchema,
    runtime: runtimeKindSchema, runtime_profile_id: stableIdSchema, model_policy_id: stableIdSchema,
    provider: stableIdSchema, model: modelIdSchema, route: gatewayRouteSchema,
  }),
  selection: modelRouteSummarySchema,
}).refine(({ binding, selection }) => binding.route === selection.route &&
  binding.provider === selection.provider && binding.model === selection.model)

export const TASK_CONTEXT_SCHEMA_VERSION = 2 as const
export const taskContextLimits = {
  historyMessages: 256,
  inputRefs: 32,
  artifactRefs: 64,
} as const

// v1 snapshots were fixed before multi-turn sessions existed. Keep reading them after migration.
export const taskContextSpecV1Schema = z.strictObject({
  actor_id: idSchema, instance_id: idSchema, workspace_id: idSchema,
  auth_version: revisionSchema, security_epoch: revisionSchema, input_refs: z.tuple([]),
})

const contextMessageRefSchema = z.strictObject({
  message_id: idSchema,
  turn_id: idSchema,
  role: z.enum(['user', 'assistant']),
  sequence: z.int().positive().max(1_000_000),
})

const contextInputRefSchema = z.strictObject({
  input_id: idSchema,
  version: z.int().positive().max(1_000_000),
  name: z.string().trim().min(1).max(255),
  media_type: z.string().trim().min(1).max(127),
  size_bytes: z.int().nonnegative().max(1_000_000_000),
  sha256: sha256Schema,
  expires_at: timestampSchema,
})

const contextArtifactRefSchema = z.strictObject({
  artifact_id: idSchema,
  turn_id: idSchema,
  execution_id: idSchema,
  name: z.string().trim().min(1).max(255),
  sha256: sha256Schema,
  availability: z.enum(['available', 'expired', 'unavailable', 'quarantined']),
})

const contextAuthorizationSchema = z.strictObject({
  basis: z.enum(['local_session', 'grant', 'ownership']),
  actor_id: idSchema,
  workspace_id: idSchema,
  auth_version: revisionSchema,
  security_epoch: revisionSchema,
  checked_at: timestampSchema,
})

export const taskContextSpecV2Schema = z.strictObject({
  schema_version: z.literal(TASK_CONTEXT_SCHEMA_VERSION),
  actor_id: idSchema, instance_id: idSchema, workspace_id: idSchema,
  auth_version: revisionSchema, security_epoch: revisionSchema,
  history_messages: z.array(contextMessageRefSchema).max(taskContextLimits.historyMessages),
  input_refs: z.array(contextInputRefSchema).max(taskContextLimits.inputRefs),
  artifact_refs: z.array(contextArtifactRefSchema).max(taskContextLimits.artifactRefs),
  authorization: contextAuthorizationSchema,
})

export const taskContextSpecSchema = z.union([taskContextSpecV2Schema, taskContextSpecV1Schema])

// Engine-independent, immutable view consumed by adapters (T03 -> T10). Bodies are already filtered;
// snapshots carry only references and metadata, never credentials or host paths.
const contextViewMessageSchema = z.strictObject({
  message_id: idSchema,
  turn_id: idSchema,
  role: z.enum(['user', 'assistant']),
  kind: z.enum(['answer', 'outcome_notice']).optional(),
  sequence: z.int().positive().max(1_000_000),
  content: z.string().max(1024 * 1024),
})

export const turnContextViewSchema = z.strictObject({
  schema_version: z.union([z.literal(1), z.literal(2)]),
  turn_id: idSchema,
  turn_no: z.int().positive(),
  snapshot: taskContextSpecSchema,
  snapshot_digest: sha256Schema,
  messages: z.array(contextViewMessageSchema).max(512),
  current_message_id: idSchema,
  input_refs: z.array(contextInputRefSchema).max(taskContextLimits.inputRefs),
  artifact_refs: z.array(contextArtifactRefSchema).max(taskContextLimits.artifactRefs),
  authorization: contextAuthorizationSchema.nullable(),
})

// Start plans carry only the transcript adapters render; snapshot metadata and authorization stay host-side.
export const turnStartContextSchema = z.strictObject({
  messages: z.array(contextViewMessageSchema).max(512),
  current_message_id: idSchema,
})

export type TaskContextMessageRef = z.output<typeof contextMessageRefSchema>
export type TaskContextInputRef = z.output<typeof contextInputRefSchema>
export type TaskContextArtifactRef = z.output<typeof contextArtifactRefSchema>
export type TaskContextAuthorization = z.output<typeof contextAuthorizationSchema>
export type TaskContextSpecV2 = z.output<typeof taskContextSpecV2Schema>
export type TaskContextSpec = z.output<typeof taskContextSpecSchema>
export type TurnContextView = z.output<typeof turnContextViewSchema>
export type ContextViewMessage = z.output<typeof contextViewMessageSchema>
export type TurnStartContext = z.output<typeof turnStartContextSchema>
