// Command idempotency helpers: single-transaction commands and two-stage task acceptance with an external probe.
import type { CommandMetadata } from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalRole } from '../identity/identity-repo.js'
import type { LocalSession } from '../identity/local-identity.js'
import type { AcceptedRequest } from '../requests/requests-repo.js'
import { PlatformError } from './platform-error.js'

interface CommandIntent {
  actorId: string
  role: LocalRole
  operation: string
  idempotencyKey: string
  requestHash: string
}

export interface StoredCommandIntent {
  requestHash: string
  receiptJson: string
}

export function acceptCommand<Result>(
  requests: LocalTransaction['requests'], intent: CommandIntent, clock: () => number, newId: () => string,
  load: (resourceId: string, previous: StoredCommandIntent) => Result,
  apply: (now: number) => { resourceId: string; result: Result },
) {
  const previous = requests.find(intent.actorId, intent.operation, intent.idempotencyKey)
  if (previous) {
    if (previous.requestHash !== intent.requestHash) throw new PlatformError('KEY_CONFLICT')
    return load(previous.resourceId, previous)
  }
  const acceptedAt = clock()
  const { resourceId, result } = apply(acceptedAt)
  requests.add({ ...intent, id: newId(), resourceId, acceptedAt, receiptJson: JSON.stringify(result) })
  return result
}

// The two-stage protocol shared by task submission, continuation and retry. A probe (catalog lookup) cannot run inside
// a transaction, so the intent is deduped and prechecked first, the probe runs, then a second transaction rechecks the
// winner and commits. Callbacks carry the operation-specific target checks, receipt construction and task writes.
// The check result is passed through untouched: each commit decides when to surface a probe failure relative to its
// own target checks, preserving the original error precedence.
export type StagedCheck<Verified> =
  | { ok: true; verify(tx: LocalTransaction): Verified }
  | { ok: false; error: unknown }

export interface StagedAcceptance<Prepared, Receipt, Verified> {
  operation: string
  metadata: CommandMetadata
  requestHash: string
  // First transaction: reject a stale or foreign target, and resolve what the probe should check.
  prepare(tx: LocalTransaction, actorId: string): Prepared
  preflight?(prepared: Prepared): void
  probe(prepared: Prepared): Promise<StagedCheck<Verified>>
  // Second transaction: recheck the target, apply the verified binding, write the request and task, return the receipt.
  commit(input: {
    tx: LocalTransaction
    actorId: string
    role: LocalRole
    prepared: Prepared
    check: StagedCheck<Verified>
  }): Receipt
  // Rebuild a receipt for a replayed request (from the live row or the stored receipt).
  replay(tx: LocalTransaction, actorId: string, prior: AcceptedRequest): Receipt
  // Optional scope check that must run before the idempotency-key hash comparison.
  checkScope?(tx: LocalTransaction, actorId: string): void
}

export async function acceptStagedCommand<Prepared, Receipt, Verified>(
  forMember: <R>(session: LocalSession, run: (tx: LocalTransaction, actorId: string, role: LocalRole) =>
    R & (R extends PromiseLike<unknown> ? never : unknown)) => R,
  session: LocalSession,
  stages: StagedAcceptance<Prepared, Receipt, Verified>,
): Promise<Receipt> {
  const { operation, metadata, requestHash } = stages

  // Every staged callback is synchronous, so forMember's await-guard is satisfied at runtime. Its conditional return
  // type cannot be proved for an unconstrained generic, so the two synchronous calls are bridged through this alias.
  type SyncRun<R> = (tx: LocalTransaction, actorId: string, role: LocalRole) => R
  type GuardedRun<R> = (tx: LocalTransaction, actorId: string, role: LocalRole) => R & (R extends PromiseLike<unknown> ? never : unknown)
  const runSync = <R>(run: SyncRun<R>): R => forMember(session, run as GuardedRun<R>)

  function replay(tx: LocalTransaction, actorId: string): Receipt | undefined {
    // Scope comes first: a key reused for a foreign workspace is a scope error, not a hash conflict.
    stages.checkScope?.(tx, actorId)
    const prior = tx.requests.find(actorId, operation, metadata.idempotency_key)
    if (!prior) return undefined
    if (prior.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
    return stages.replay(tx, actorId, prior)
  }

  // A replay wins before any target check, so a retry of an already accepted command stays idempotent.
  const prepared = runSync((tx, actorId) => {
    const previous = replay(tx, actorId)
    return previous ? { previous } : { prepared: stages.prepare(tx, actorId) }
  })
  if ('previous' in prepared) return prepared.previous

  stages.preflight?.(prepared.prepared)
  const check = await stages.probe(prepared.prepared)

  // The immediate transaction serializes writers and rechecks any intent accepted during the probe.
  return runSync((tx, actorId, role) => {
    const winner = replay(tx, actorId)
    return winner ?? stages.commit({ tx, actorId, role, prepared: prepared.prepared, check })
  })
}
