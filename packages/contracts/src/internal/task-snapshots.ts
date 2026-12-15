import { z } from 'zod/v4'
import { gatewayRouteSchema, idSchema, modelIdSchema, revisionSchema, stableIdSchema } from '../shared/fields.js'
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

export const taskContextSpecSchema = z.strictObject({
  actor_id: idSchema, instance_id: idSchema, workspace_id: idSchema,
  auth_version: revisionSchema, security_epoch: revisionSchema, input_refs: z.tuple([]),
})
