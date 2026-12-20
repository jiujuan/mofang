// Internal tool catalog specs and fixed tool policy snapshots shared by platform services and storage.
import { z } from 'zod/v4'
import { stableIdSchema, textSchema } from '../shared/fields.js'
import { approvalLevelSchema, toolParameterConstraintSchema, toolRiskLevelSchema } from '../public/tools.js'

export const TOOL_POLICY_RULES_VERSION = 1 as const
export const toolIdSchema = stableIdSchema

export const toolRulesSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('workspace_read'),
    path_max_length: z.int().positive().max(4096),
  }),
  z.strictObject({
    kind: z.literal('workspace_write'),
    path_max_length: z.int().positive().max(4096),
    content_max_bytes: z.int().positive().max(1_048_576),
  }),
  z.strictObject({
    kind: z.literal('shell_command'),
    command_whitelist: z.array(z.string().regex(/^[a-z][a-z0-9._-]{0,63}$/)).min(1).max(32),
    max_args: z.int().positive().max(64),
    arg_max_length: z.int().positive().max(4096),
  }),
])

export const toolCatalogSpecSchema = z.strictObject({
  schema_version: z.literal(1),
  tool_id: toolIdSchema,
  purpose: textSchema,
  risk_level: toolRiskLevelSchema,
  parameter_constraints: z.array(toolParameterConstraintSchema).min(1).max(16),
  rules: toolRulesSchema,
  policy_rules_version: z.int().positive(),
})

// Fixed at release publication/acceptance; later catalog changes never rewrite an in-flight snapshot.
export const toolPolicyBindingSchema = z.strictObject({
  catalog_version_id: stableIdSchema,
  tool_id: toolIdSchema,
  version: z.int().positive(),
  status: z.literal('enabled'),
  name: textSchema,
  risk_level: toolRiskLevelSchema,
  rules: toolRulesSchema,
})

export const toolPolicySnapshotSchema = z.strictObject({
  schema_version: z.literal(1),
  policy_rules_version: z.int().positive(),
  allowed_tools: z.array(toolIdSchema).max(32),
  approval_mode: z.enum(['none', 'required']),
  // Optional so snapshots written before approval levels stay readable and default to auto.
  approval_level: approvalLevelSchema.optional(),
  tools: z.array(toolPolicyBindingSchema).max(32),
}).refine(snapshot => new Set(snapshot.allowed_tools).size === snapshot.allowed_tools.length &&
  new Set(snapshot.tools.map(tool => tool.tool_id)).size === snapshot.tools.length &&
  snapshot.allowed_tools.every(id => snapshot.tools.some(tool => tool.tool_id === id)))

export type ToolRules = z.output<typeof toolRulesSchema>
export type ToolCatalogSpec = z.output<typeof toolCatalogSpecSchema>
export type ToolPolicyBinding = z.output<typeof toolPolicyBindingSchema>
export type ToolPolicySnapshot = z.output<typeof toolPolicySnapshotSchema>
