// Contract-version runtime compatibility checks shared by catalog access projections and dispatch gating.
import {
  engineVersionAllowed, requiredRuntimeCapabilities, runtimeMatrixByKind,
  type RuntimeCatalogProbe, type RuntimeKind,
} from '@mofang/contracts/internal'

export type RuntimeProbe = NonNullable<NonNullable<RuntimeCatalogProbe['engines']>['pi']>

export function runtimeProbeFor(probe: RuntimeCatalogProbe, runtime: RuntimeKind): RuntimeProbe {
  const engines = probe.engines
  const engine = engines?.[runtime]
  if (engine) return engine
  if (runtime === 'pi') return probe.runtime
  return { status: 'missing', health: 'unavailable', compatible: false }
}

// Health, version policy, capabilities and compatibility must all permit production execution.
export function runtimeCompatibilityIssue(runtime: RuntimeKind, probe: RuntimeProbe): string | undefined {
  if (probe.status !== 'ready') return 'status_' + probe.status
  if (probe.health !== undefined && probe.health !== 'available') return 'health_' + probe.health
  if (probe.compatible === false) return 'incompatible'
  const matrix = runtimeMatrixByKind[runtime]
  if (probe.engine !== undefined) {
    if (probe.engine !== matrix.engine) return 'engine_mismatch'
    if (!engineVersionAllowed(runtime, probe.engine_version)) return 'engine_version_mismatch'
    if (probe.adapter_version !== matrix.adapter_version) return 'adapter_version_mismatch'
    if (probe.protocol_version !== matrix.protocol_version) return 'protocol_version_mismatch'
    if (!probe.capabilities) return 'capabilities_unknown'
  }
  if (probe.capabilities) {
    for (const capability of requiredRuntimeCapabilities) {
      const state = probe.capabilities[capability]
      if (state === undefined || state === 'unknown') return 'capability_unknown'
      // Emulated support needs an explicit verified allowlist; none exists for hard requirements yet.
      if (state !== 'native') return 'capability_' + state
    }
  } else if (probe.engine === undefined && !engineVersionAllowed(runtime, probe.version)) {
    return 'engine_version_mismatch'
  }
  return undefined
}

export function runtimeReadyForExecution(runtime: RuntimeKind, probe: RuntimeProbe): boolean {
  return probe.status === 'ready' && runtimeCompatibilityIssue(runtime, probe) === undefined
}
