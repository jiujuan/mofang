export type SlotScopeKind = 'system' | 'workspace' | 'engine' | 'directory'

export interface SlotLimits {
  system: number
  workspace: number
  engine: number
}

// v0.2.0 fixed capacities: two tasks per workspace and four system/engine slots so
// the default and a self-created workspace can each run two tasks at once (WS-007).
export const defaultSlotLimits: SlotLimits = { system: 4, workspace: 2, engine: 4 }
export const defaultLeaseTtlMs = 60_000
export const SYSTEM_SCOPE_ID = 'local'

export interface SlotHoldRecord {
  leaseId: string
  scopeKind: SlotScopeKind
  scopeId: string
  slotNo: number
  releasedAt: number | null
}

export interface LeaseRecord {
  id: string
  executionId: string
  workerId: string
  epoch: number
  claimedAt: number
  heartbeatAt: number
  expiresAt: number
  releasedAt: number | null
}

export interface LeaseRequest {
  id: string
  executionId: string
  workerId: string
  workspaceId: string
  engine: string
  now: number
  expiresAt: number
  limits: SlotLimits
}

export interface DirectoryHoldRequest {
  id: string
  executionId: string
  workerId: string
  scopeId: string
  now: number
  expiresAt: number
}

export interface LeasesRepo {
  // Atomically reserves one system, one workspace and one engine slot, or returns undefined.
  acquire(request: LeaseRequest): LeaseRecord | undefined
  // Write-back uses a separate physical-directory hold instead of an execution slot.
  acquireDirectoryHold(request: DirectoryHoldRequest): LeaseRecord | undefined
  releaseDirectoryHold(leaseId: string, now: number): boolean
  find(leaseId: string): LeaseRecord | undefined
  current(executionId: string): LeaseRecord | undefined
  holds(leaseId: string): SlotHoldRecord[]
  live(): LeaseRecord[]
  renew(executionId: string, now: number, expiresAt: number): boolean
  release(executionId: string, now: number): boolean
}
