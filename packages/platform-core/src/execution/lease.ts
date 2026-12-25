import type { LocalTransaction } from '../dependencies.js'
import {
  defaultLeaseTtlMs, defaultSlotLimits, DIRECTORY_EXCLUSIVE_SLOT_NO,
  type DirectorySlotRequest, type LeaseRecord, type LeasesRepo, type SlotLimits,
} from './lease-repo.js'
import { canReleaseLease, canRenewLease } from './lease-policy.js'
import { holdsSlots } from './state-machine.js'

export {
  defaultLeaseTtlMs, defaultSlotLimits, DIRECTORY_EXCLUSIVE_SLOT_NO, DIRECTORY_SHARED_SLOT_MIN, SYSTEM_SCOPE_ID,
  type DirectorySlotRequest, type LeaseRecord, type LeaseRequest, type LeasesRepo, type SlotHoldRecord, type SlotLimits,
  type SlotScopeKind,
} from './lease-repo.js'
export { holdsSlots, slotHoldingStates } from './state-machine.js'

export interface AcquireSlotsInput {
  id: string
  executionId: string
  workerId: string
  workspaceId: string
  engine: string
  now: number
  expiresAt?: number
  limits?: SlotLimits
  directory?: DirectorySlotRequest
}

export function acquireSlots(tx: LocalTransaction, input: AcquireSlotsInput): LeaseRecord | undefined {
  return tx.leases.acquire({
    id: input.id, executionId: input.executionId, workerId: input.workerId,
    workspaceId: input.workspaceId, engine: input.engine, now: input.now,
    expiresAt: input.expiresAt ?? input.now + defaultLeaseTtlMs,
    limits: input.limits ?? defaultSlotLimits,
    ...(input.directory ? { directory: input.directory } : {}),
  })
}

// Physical directory scope shared by execution admission and write-back holds.
export function directoryScopeId(deviceId: string, directoryIdentity: string) {
  return `${deviceId}:${directoryIdentity}`
}

// Shared holders may coexist with each other; any holder blocks exclusive admission and slot 1
// blocks shared admission.
export function directorySlotBusy(slots: readonly number[], exclusive: boolean) {
  return exclusive ? slots.length > 0 : slots.includes(DIRECTORY_EXCLUSIVE_SLOT_NO)
}

export function releaseSlots(tx: { leases: LeasesRepo }, executionId: string, now: number): boolean {
  const lease = tx.leases.current(executionId)
  if (!canReleaseLease(lease)) return false
  return tx.leases.release(executionId, now, lease.epoch)
}

export function renewSlots(tx: { leases: LeasesRepo }, executionId: string, now: number, expiresAt: number): boolean {
  const lease = tx.leases.current(executionId)
  if (!canRenewLease(lease)) return false
  return tx.leases.renew(executionId, now, expiresAt, lease.epoch)
}

// Abnormal reclaim only releases leases whose execution no longer occupies runtime capacity.
// An expired lease alone never frees slots or restarts an execution.
export function reclaimOrphanedSlots(tx: LocalTransaction, now: number): number {
  let released = 0
  for (const lease of tx.leases.live()) {
    const row = tx.tasks.execution(lease.executionId)
    if (row && holdsSlots(row.execution.state)) continue
    if (tx.leases.release(lease.executionId, now, lease.epoch)) released++
  }
  return released
}
