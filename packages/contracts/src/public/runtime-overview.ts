// Public capability and runtime health panel contracts: whitelisted engine, gateway and model projections only.
import { z } from 'zod/v4'
import { gatewayRouteSchema, idSchema, modelIdSchema, stableIdSchema, timestampSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import { commandHeadersSchema } from './http.js'
import type { Operation, OperationInput } from './operation.js'

const versionSchema = z.string().regex(/^\d+\.\d+\.\d+$/)
const statusReasonSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)
const restrictionScopeSchema = z.enum(['route', 'provider', 'account', 'shared_quota', 'gateway'])

export const runtimeEngineKeySchema = z.enum(['pi', 'codex', 'magpie'])
export const runtimeEngineStatusSchema = z.enum(['ready', 'degraded', 'unavailable', 'incompatible'])
export const runtimeModelStatusSchema = z.enum([
  'available', 'catalog_only', 'inference_verified', 'cooldown', 'restricted',
])
export const runtimeModelReasonSchema = z.enum([
  'gateway_unavailable', 'model_unavailable', 'runtime_incompatible', 'not_verified',
  'authentication_failed', 'permission_denied', 'quota_exhausted', 'request_failed',
  'routing_unsafe', 'routing_unverified', 'rate_limited',
])
export const runtimeReprobeFailureCodeSchema = z.enum(['PLATFORM_UNAVAILABLE', 'PLATFORM_TIMEOUT', 'INTERNAL_ERROR'])

export const runtimeEngineOverviewSchema = z.strictObject({
  engine: runtimeEngineKeySchema,
  status: runtimeEngineStatusSchema,
  version: versionSchema.nullable(),
  adapter_version: versionSchema.nullable(),
  protocol_version: z.string().trim().min(1).max(32).nullable(),
  probed_at: timestampSchema.nullable(),
  status_reason: statusReasonSchema.nullable(),
  impact: z.string().trim().min(1).max(200),
  can_toggle: z.boolean(),
  toggle_note: z.string().trim().min(1).max(200),
  diagnostic_id: idSchema.nullable(),
})

export const runtimeModelReferenceSchema = z.strictObject({
  runtime: z.enum(['pi', 'codex']),
  route: gatewayRouteSchema,
  provider: stableIdSchema,
  provider_label: z.string().trim().min(1).max(64),
  model: modelIdSchema,
  model_label: z.string().trim().min(1).max(128),
  status: runtimeModelStatusSchema,
  reason: runtimeModelReasonSchema.nullable(),
  scope: restrictionScopeSchema.nullable(),
  cooldown_until: timestampSchema.nullable(),
  diagnostic_id: idSchema.nullable(),
}).refine(item => item.route === item.provider + '/' + item.model, { message: 'route_mismatch' })
  .refine(item => item.status !== 'cooldown' || (item.reason === 'rate_limited' && item.cooldown_until !== null), {
    message: 'cooldown_requires_deadline',
  })
  .refine(item => item.status !== 'restricted' || item.reason !== null, { message: 'restricted_requires_reason' })

export const runtimeOverviewResultSchema = z.strictObject({
  engines: z.array(runtimeEngineOverviewSchema).length(3).refine(engines => {
    const keys = new Set(engines.map(item => item.engine))
    return keys.size === 3 && keys.has('pi') && keys.has('codex') && keys.has('magpie')
  }, { message: 'unique_engines_required' }),
  models: z.array(runtimeModelReferenceSchema).max(512).refine(models => {
    const keys = new Set(models.map(item => item.runtime + ':' + item.route))
    return keys.size === models.length
  }, { message: 'unique_model_routes_required' }),
  probed_at: timestampSchema.nullable(),
  generated_at: timestampSchema,
})

export const runtimeOverviewInputSchema = z.strictObject({})
export const runtimeReprobeInputSchema = z.strictObject({})

export const runtimeReprobeResultSchema = z.strictObject({
  overview: runtimeOverviewResultSchema,
  probe_ok: z.boolean(),
  failure_code: runtimeReprobeFailureCodeSchema.nullable(),
}).refine(value => value.probe_ok === (value.failure_code === null), { message: 'probe_outcome_mismatch' })

export const runtimeOverviewOperation = {
  name: 'runtime.overview', kind: 'query', idempotency: 'none',
  input: runtimeOverviewInputSchema, output: runtimeOverviewResultSchema, error: apiErrorSchema,
} as const satisfies Operation

export const runtimeReprobeOperation = {
  name: 'runtime.reprobe', kind: 'command', idempotency: 'required',
  input: runtimeReprobeInputSchema, output: runtimeReprobeResultSchema, error: apiErrorSchema,
} as const satisfies Operation

export const runtimeOverviewHttp = {
  operation: runtimeOverviewOperation,
  method: 'GET',
  path: '/api/v1/runtime/overview',
  query: runtimeOverviewInputSchema,
  successStatus: 200,
} as const

export const runtimeReprobeHttp = {
  operation: runtimeReprobeOperation,
  method: 'POST',
  path: '/api/v1/runtime/reprobe',
  headers: commandHeadersSchema,
  successStatus: 200,
} as const

export type RuntimeEngineKey = z.output<typeof runtimeEngineKeySchema>
export type RuntimeEngineStatus = z.output<typeof runtimeEngineStatusSchema>
export type RuntimeEngineOverview = z.output<typeof runtimeEngineOverviewSchema>
export type RuntimeModelStatus = z.output<typeof runtimeModelStatusSchema>
export type RuntimeModelReference = z.output<typeof runtimeModelReferenceSchema>
export type RuntimeOverviewResult = z.output<typeof runtimeOverviewResultSchema>
export type RuntimeReprobeFailureCode = z.output<typeof runtimeReprobeFailureCodeSchema>
export type RuntimeReprobeInput = OperationInput<typeof runtimeReprobeOperation>
export type RuntimeReprobeResult = z.output<typeof runtimeReprobeResultSchema>
