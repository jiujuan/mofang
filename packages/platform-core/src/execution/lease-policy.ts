// Lease lifecycle eligibility rules shared by domain lease services (pure, no SQL).

import type { LeaseRecord } from './lease-repo.js'

// Expired-but-unreleased runtime leases remain renewable while the execution still holds slots;
// expiry-based slot release stays forbidden (see lease.ts reclaimOrphanedSlots comment).
export function canRenewLease(lease: LeaseRecord | undefined): lease is LeaseRecord {
  return lease !== undefined && lease.releasedAt === null
}

export function canReleaseLease(lease: LeaseRecord | undefined): lease is LeaseRecord {
  return lease !== undefined && lease.releasedAt === null
}
