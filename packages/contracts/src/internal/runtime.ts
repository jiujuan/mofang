// Runtime engine, capability, health and contract-version compatibility shared by adapter and catalog.
import { z } from 'zod/v4'
import { engineConfig } from './engines.generated.js'

export { engineConfig }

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

// 三段式版本号按数值逐段比较，避免字符串比较把 1.9.0 错判为高于 1.10.0。
export function compareEngineVersions(left: string, right: string): number {
  const a = String(left).split('.').map(Number)
  const b = String(right).split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return (a[index] ?? 0) - (b[index] ?? 0)
  }
  return 0
}

export interface EngineVersionPolicy {
  minimumEngineVersion: string
  excludedEngineVersions: readonly string[]
}

// 契约制版本策略：三段式版本不低于下限且不在已知坏版本黑名单；是否放行仍由行为契约验证。
export function engineVersionAllowed(
  kind: RuntimeKind,
  version: unknown,
  config: EngineVersionPolicy = engineConfig[kind],
): boolean {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return false
  if (compareEngineVersions(version, config.minimumEngineVersion) < 0) return false
  return !config.excludedEngineVersions.includes(version)
}

// 兼容矩阵由引擎配置唯一源派生，保持原有 snake_case 对外形状不变。
// engine_version 表示契约制的最低支持版本下限，而非精确 pin；实际探测版本通过版本策略与行为契约复核。
export const runtimeMatrixByKind = {
  pi: {
    runtime: 'pi',
    engine: engineConfig.pi.engine,
    engine_version: engineConfig.pi.minimumEngineVersion,
    adapter_version: engineConfig.pi.adapterVersion,
    protocol_version: engineConfig.pi.protocolVersion,
    capabilities: engineConfig.pi.capabilities,
  },
  codex: {
    runtime: 'codex',
    engine: engineConfig.codex.engine,
    engine_version: engineConfig.codex.minimumEngineVersion,
    adapter_version: engineConfig.codex.adapterVersion,
    protocol_version: engineConfig.codex.protocolVersion,
    capabilities: engineConfig.codex.capabilities,
  },
} as const

export const runtimeCompatibilityMatrix = Object.freeze([
  Object.freeze({ ...runtimeMatrixByKind.pi, compatible: true }),
  Object.freeze({ ...runtimeMatrixByKind.codex, compatible: true }),
])

// 执行前逐项核对的能力下限：emulated / degraded / unknown 一律拒绝，不是全部能力枚举。
export const requiredRuntimeCapabilities = ['input', 'events', 'interrupt', 'file_delivery'] as const

export type RuntimeKind = z.output<typeof runtimeKindSchema>
export type RuntimeEngine = z.output<typeof runtimeEngineSchema>
export type CapabilityState = z.output<typeof capabilityStateSchema>
export type HealthState = z.output<typeof healthStateSchema>
export type RuntimeCapabilities = z.output<typeof runtimeCapabilitiesSchema>
export type RuntimeProbeInfo = z.output<typeof runtimeProbeInfoSchema>
export type RequiredRuntimeCapability = typeof requiredRuntimeCapabilities[number]
