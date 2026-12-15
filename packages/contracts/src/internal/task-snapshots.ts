import { z } from 'zod/v4'
import { gatewayRouteSchema, idSchema, modelIdSchema, revisionSchema, sha256Schema, stableIdSchema, timestampSchema } from '../shared/fields.js'
import { modelRouteSummarySchema } from '../public/agents.js'

export const piTaskSpecSchema = z.strictObject({
  binding: z.strictObject({
    agent_id: idSchema, agent_version_id: idSchema, model_binding_id: stableIdSchema,
    runtime: z.literal('pi'), runtime_profile_id: stableIdSchema, model_policy_id: stableIdSchema,
    provider: stableIdSchema, model: modelIdSchema, route: gatewayRouteSchema,
  }),
  selection: modelRouteSummarySchema,
}).refine(({ binding, selection }) => binding.route === selection.route &&
  binding.provider === selection.provider && binding.model === selection.model)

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
  schema_version: z.literal(2),
  actor_id: idSchema, instance_id: idSchema, workspace_id: idSchema,
  auth_version: revisionSchema, security_epoch: revisionSchema,
  history_messages: z.array(contextMessageRefSchema).max(256),
  input_refs: z.array(contextInputRefSchema).max(32),
  artifact_refs: z.array(contextArtifactRefSchema).max(64),
  authorization: contextAuthorizationSchema,
})

export const taskContextSpecSchema = z.union([taskContextSpecV2Schema, taskContextSpecV1Schema])

export type TaskContextSpecV2 = z.output<typeof taskContextSpecV2Schema>
export type TaskContextSpec = z.output<typeof taskContextSpecSchema>
