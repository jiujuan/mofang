// Identity application operations: current account roles/capabilities and revision-checked role switching.
import {
  switchRoleOperation, type CommandMetadata, type IdentityCurrent, type OperationInput, type identityCurrentOperation,
} from '@mofang/contracts/public'
import type { LocalTransaction, RunTransaction } from '../dependencies.js'
import { capabilitiesForRole } from '../identity/capabilities.js'
import type { LocalAccount } from '../identity/identity-repo.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import { acceptCommand } from './accept-command.js'
import { PlatformError } from './platform-error.js'

export interface IdentityOperationsDeps {
  transaction: RunTransaction
  clock(): number
  newId(): string
  hash(content: string): string
}

function view(account: LocalAccount): IdentityCurrent {
  return {
    account_id: account.actorId,
    roles: [...account.roles],
    active_role: account.activeRole,
    capabilities: capabilitiesForRole(account.activeRole),
    revision: account.revision,
  }
}

export function createIdentityOperations({ transaction, clock, newId, hash }: IdentityOperationsDeps) {
  function currentAccount(tx: LocalTransaction, session: LocalSession) {
    requireLocalActor(tx.identity.account(), session, 'identity.switch')
    const account = tx.identity.account()
    if (!account) throw new PlatformError('SESSION_EXPIRED')
    return account
  }

  return {
    currentIdentity(session: LocalSession, _input: OperationInput<typeof identityCurrentOperation> = {}): IdentityCurrent {
      return transaction(tx => view(currentAccount(tx, session)))
    },
    switchRole(
      session: LocalSession,
      raw: OperationInput<typeof switchRoleOperation>,
      metadata: CommandMetadata,
    ): IdentityCurrent {
      const input = switchRoleOperation.input.parse(raw)
      return transaction(tx => {
        const actor = requireLocalActor(tx.identity.account(), session, 'identity.switch')
        const requestHash = hash(JSON.stringify([input.role, input.expected_revision]))
        return acceptCommand(tx.requests, {
          actorId: actor.actorId, role: actor.activeRole, operation: switchRoleOperation.name,
          idempotencyKey: metadata.idempotency_key, requestHash,
        }, clock, newId,
        (_resourceId, previous) => switchRoleOperation.output.parse(JSON.parse(previous.receiptJson)),
        _now => {
          const account = tx.identity.account()
          if (!account) throw new PlatformError('SESSION_EXPIRED')
          // Held-role and revision checks both fail before any write so a rejected switch leaves no trace.
          if (!account.roles.includes(input.role)) {
            throw new PlatformError('ROLE_NOT_HELD', [{ field: 'role', code: 'not_held' }])
          }
          if (account.revision !== input.expected_revision) {
            throw new PlatformError('REVISION_CONFLICT', [{ field: 'expected_revision', code: 'stale' }])
          }
          const updated = tx.identity.switchActiveRole({
            actorId: actor.actorId, role: input.role, expectedRevision: input.expected_revision,
          })
          if (!updated) throw new PlatformError('REVISION_CONFLICT', [{ field: 'expected_revision', code: 'stale' }])
          // The request record keeps the role that authorized the switch and the time it was accepted.
          return { resourceId: actor.actorId, result: view(updated) }
        })
      })
    },
  }
}

export type IdentityOperations = ReturnType<typeof createIdentityOperations>
