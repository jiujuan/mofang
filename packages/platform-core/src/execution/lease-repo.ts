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
// Directory execution slots reserve slot 1 for exclusive holders (serial rounds and the T05 write-back
// hold) and allocate shared parallel rounds from slot 2 upward.
export const DIRECTORY_EXCLUSIVE_SLOT_NO = 1
export const DIRECTORY_SHARED_SLOT_MIN = 2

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

// Directory admission for one physical directory: serial rounds and write-back take the directory
// exclusively, parallel rounds share it unless an exclusive holder blocks them.
export interface DirectorySlotRequest {
  scopeId: string
  exclusive: boolean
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
  directory?: DirectorySlotRequest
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
  // Atomically reserves system, workspace, engine and optional directory slots, or returns undefined.
  acquire(request: LeaseRequest): LeaseRecord | undefined
  // Active directory slot numbers for a physical directory, including the write-back hold.
  directorySlots(scopeId: string): number[]
  // Write-back uses a separate physical-directory hold instead of an execution slot.
  acquireDirectoryHold(request: DirectoryHoldRequest): LeaseRecord | undefined
  releaseDirectoryHold(leaseId: string, now: number): boolean
  find(leaseId: string): LeaseRecord | undefined
  current(executionId: string): LeaseRecord | undefined
  holds(leaseId: string): SlotHoldRecord[]
  live(): LeaseRecord[]
  renew(executionId: string, now: number, expiresAt: number, expectedEpoch?: number): boolean
  release(executionId: string, now: number, expectedEpoch?: number): boolean
}
