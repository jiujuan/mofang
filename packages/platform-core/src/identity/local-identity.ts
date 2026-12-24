import { PlatformError } from '../kernel/errors.js'
import { roleHasCapability, type Capability } from './capabilities.js'
import type { IdentityRepo, LocalAccount, LocalInstallation, LocalRole } from './identity-repo.js'
import type { WorkspacesRepo } from '../workspaces/workspaces-repo.js'

export interface LocalSession {
  readonly instanceId: string
  readonly actorId: string
  readonly credentialRef: string
  readonly authVersion: number
  readonly securityEpoch: number
}

export interface LocalProof {
  instanceId: string
  credentialRef: string
  publicKey: string
  pending: boolean
  signature: string
}

export interface LocalActor {
  readonly actorId: string
  readonly instanceId: string
  readonly activeRole: LocalRole
}

// The active role must still be held by an active account; switching roles never creates a second identity.
function usableAccount(account: LocalAccount | undefined, instanceId: string, credentialRef: string) {
  if (account?.instanceId !== instanceId || account.credentialRef !== credentialRef ||
      account.status !== 'active' || account.roles.length === 0 || !account.roles.includes(account.activeRole)) return null
  return account
}

function isBound(installation: LocalInstallation) {
  return installation.credentialRef !== null && installation.publicKey !== null
}

function sessionAccount(account: LocalAccount | undefined, session: LocalSession) {
  const active = usableAccount(account, session.instanceId, session.credentialRef)
  if (!active || active.actorId !== session.actorId || active.authVersion !== session.authVersion ||
      active.securityEpoch !== session.securityEpoch) return null
  return active
}

export function authorizeLocalSession(
  account: LocalAccount | undefined, session: LocalSession, capability?: Capability,
): LocalActor | null {
  const active = sessionAccount(account, session)
  if (!active) return null
  // Roles compose, but only the active role is adjudicated at any moment.
  if (capability !== undefined && !roleHasCapability(active.activeRole, capability)) return null
  return { actorId: active.actorId, instanceId: active.instanceId, activeRole: active.activeRole }
}

// Distinguishes an invalid session from a valid session whose active role lacks the required capability.
export function requireLocalActor(account: LocalAccount | undefined, session: LocalSession, capability?: Capability): LocalActor {
  const actor = authorizeLocalSession(account, session)
  if (!actor) throw new PlatformError('SESSION_EXPIRED')
  if (capability !== undefined && !roleHasCapability(actor.activeRole, capability)) {
    throw new PlatformError('ROLE_FORBIDDEN')
  }
  return actor
}

// Internal provisioning (built-in presets) checks a held role instead of the active role.
export function authorizeHeldRole(account: LocalAccount | undefined, session: LocalSession, role: LocalRole): LocalActor | null {
  const active = sessionAccount(account, session)
  if (!active || !active.roles.includes(role)) return null
  return { actorId: active.actorId, instanceId: active.instanceId, activeRole: active.activeRole }
}

interface LocalIdentityDeps {
  transaction: <Result>(
    work: (tx: { identity: IdentityRepo; workspaces: WorkspacesRepo }) => Result & (Result extends PromiseLike<unknown> ? never : unknown),
  ) => Result
  clock(): number
  newId(): string
  hash(content: string): string
  read: Pick<IdentityRepo, 'account'>
  verify(challengeId: string, proof: LocalProof): boolean
}

export function createLocalIdentity(deps: LocalIdentityDeps) {
  return {
    prepare(): { instanceId: string; bound: boolean } | null {
      return deps.transaction(({ identity }) => {
        const installation = identity.installation()
        if (installation) {
          if (!isBound(installation) && identity.hasIdentity()) return null
          return { instanceId: installation.instanceId, bound: isBound(installation) }
        }
        if (identity.hasIdentity()) return null
        const instanceId = deps.newId()
        identity.reserve(instanceId)
        return { instanceId, bound: false }
      })
    },
    authenticate(challengeId: string, proof: LocalProof): LocalSession | null {
      if (!deps.verify(challengeId, proof)) return null
      return deps.transaction(({ identity, workspaces }) => {
        const installation = identity.installation()
        if (!installation || installation.instanceId !== proof.instanceId) return null
        if (isBound(installation)) {
          if (installation.credentialRef !== proof.credentialRef || installation.publicKey !== proof.publicKey) return null
        } else {
          if (!proof.pending || identity.hasIdentity()) return null
          const actorId = deps.newId()
          const now = deps.clock()
          identity.bind({
            instanceId: installation.instanceId,
            actorId, credentialRef: proof.credentialRef, publicKey: proof.publicKey, now,
          })
          workspaces.addDefault({ id: deps.newId(), ownerId: actorId, name: '默认空间', createdAt: now })
        }
        const account = usableAccount(identity.account(), proof.instanceId, proof.credentialRef)
        if (!account) return null
        return {
          instanceId: account.instanceId, actorId: account.actorId, credentialRef: account.credentialRef,
          authVersion: account.authVersion, securityEpoch: account.securityEpoch,
        }
      })
    },
    authorize(session: LocalSession, capability?: Capability): LocalActor | null {
      return authorizeLocalSession(deps.read.account(), session, capability)
    },
  }
}
