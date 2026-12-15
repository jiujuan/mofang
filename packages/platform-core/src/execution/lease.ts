import type { LocalTransaction } from '../dependencies.js'
import { defaultLeaseTtlMs, defaultSlotLimits, type LeaseRecord, type SlotLimits } from './lease-repo.js'

export {
  defaultLeaseTtlMs, defaultSlotLimits, SYSTEM_SCOPE_ID,
  type LeaseRecord, type LeaseRequest, type LeasesRepo, type SlotHoldRecord, type SlotLimits, type SlotScopeKind,
} from './lease-repo.js'

// States that still occupy runtime capacity. WaitingApproval keeps slots, and Unknown /
// NeedsAttention keep slots until confirmed cleanup or a terminal transition (EX-013).
export const slotHoldingStates = [
  'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Unknown', 'NeedsAttention',
] as const

export function holdsSlots(state: string): boolean {
  return (slotHoldingStates as readonly string[]).includes(state)
}

export interface AcquireSlotsInput {
  id: string
  executionId: string
  workerId: string
  workspaceId: string
  engine: string
  now: number
  expiresAt?: number
  limits?: SlotLimits
}

export function acquireSlots(tx: LocalTransaction, input: AcquireSlotsInput): LeaseRecord | undefined {
  return tx.leases.acquire({
    id: input.id, executionId: input.executionId, workerId: input.workerId,
    workspaceId: input.workspaceId, engine: input.engine, now: input.now,
    expiresAt: input.expiresAt ?? input.now + defaultLeaseTtlMs,
    limits: input.limits ?? defaultSlotLimits,
  })
}

export function releaseSlots(tx: LocalTransaction, executionId: string, now: number): boolean {
  return tx.leases.release(executionId, now)
}

export function renewSlots(tx: LocalTransaction, executionId: string, now: number, expiresAt: number): boolean {
  return tx.leases.renew(executionId, now, expiresAt)
}

// Abnormal reclaim only releases leases whose execution no longer occupies runtime capacity.
// An expired lease alone never frees slots or restarts an execution.
export function reclaimOrphanedSlots(tx: LocalTransaction, now: number): number {
  let released = 0
  for (const lease of tx.leases.live()) {
    const row = tx.tasks.execution(lease.executionId)
    if (row && holdsSlots(row.execution.state)) continue
    if (tx.leases.release(lease.executionId, now)) released++
  }
  return released
}
