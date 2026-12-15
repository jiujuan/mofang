// Runtime engine, capability, health and fixed-version compatibility contracts shared by adapter and catalog.
import { z } from 'zod/v4'

export const runtimeKindSchema = z.enum(['pi', 'codex'])
export const runtimeEngineSchema = z.enum(['pi_rpc', 'codex_app_server'])
export const capabilityStateSchema = z.enum(['native', 'emulated', 'degraded', 'unsupported', 'unknown'])
export const healthStateSchema = z.enum(['available', 'degraded', 'disconnected', 'unavailable'])
export const versionTextSchema = z.string().regex(/^\d+\.\d+\.\d+$/)

export const runtimeCapabilitiesSchema = z.strictObject({
  input: capabilityStateSchema.optional(),
  events: capabilityStateSchema.optional(),
  interrupt: capabilityStateSchema.optional(),
  file_delivery: capabilityStateSchema.optional(),
  session_binding: capabilityStateSchema.optional(),
  approval: capabilityStateSchema.optional(),
  tools: capabilityStateSchema.optional(),
})

// Probe metadata is emitted by every current adapter; older fixtures without it remain readable.
export const runtimeProbeInfoFields = {
  engine: runtimeEngineSchema.optional(),
  engine_version: versionTextSchema.optional(),
  adapter_version: versionTextSchema.optional(),
  protocol_version: z.string().trim().min(1).max(32).optional(),
  capabilities: runtimeCapabilitiesSchema.optional(),
  health: healthStateSchema.optional(),
  compatible: z.boolean().optional(),
}

export const runtimeProbeInfoSchema = z.strictObject(runtimeProbeInfoFields)

export const runtimeMatrixByKind = {
  pi: {
    runtime: 'pi',
    engine: 'pi_rpc',
    engine_version: '1.10.0',
    adapter_version: '1.0.0',
    protocol_version: '1',
    capabilities: {
      input: 'native', events: 'native', interrupt: 'native', file_delivery: 'native',
      session_binding: 'degraded', approval: 'unsupported', tools: 'unsupported',
    },
  },
  codex: {
    runtime: 'codex',
    engine: 'codex_app_server',
    engine_version: '0.50.0',
    adapter_version: '1.0.0',
    protocol_version: '1',
    capabilities: {
      input: 'native', events: 'native', interrupt: 'native', file_delivery: 'native',
      session_binding: 'native', approval: 'unsupported', tools: 'unsupported',
    },
  },
} as const

export const runtimeCompatibilityMatrix = Object.freeze([
  Object.freeze({ ...runtimeMatrixByKind.pi, compatible: true }),
  Object.freeze({ ...runtimeMatrixByKind.codex, compatible: true }),
])

export const requiredRuntimeCapabilities = ['input', 'events', 'interrupt', 'file_delivery'] as const

export type RuntimeKind = z.output<typeof runtimeKindSchema>
export type RuntimeEngine = z.output<typeof runtimeEngineSchema>
export type CapabilityState = z.output<typeof capabilityStateSchema>
export type HealthState = z.output<typeof healthStateSchema>
export type RuntimeCapabilities = z.output<typeof runtimeCapabilitiesSchema>
export type RuntimeProbeInfo = z.output<typeof runtimeProbeInfoSchema>
export type RequiredRuntimeCapability = typeof requiredRuntimeCapabilities[number]
