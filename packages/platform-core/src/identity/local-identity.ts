import type { LocalTransaction, RunTransaction } from '../dependencies.js'
import type { LocalAccount, LocalInstallation, LocalRole } from './identity-repo.js'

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

function usableAccount(account: LocalAccount | undefined, instanceId: string, credentialRef: string) {
  if (account?.instanceId !== instanceId || account.credentialRef !== credentialRef ||
      account.status !== 'active' || !account.roles.includes('Member')) return null
  return account
}

function isBound(installation: LocalInstallation) {
  return installation.credentialRef !== null && installation.publicKey !== null
}

export function authorizeLocalSession(account: LocalAccount | undefined, session: LocalSession, role: LocalRole = 'Member') {
  const active = usableAccount(account, session.instanceId, session.credentialRef)
  if (!active || active.actorId !== session.actorId || active.authVersion !== session.authVersion ||
      active.securityEpoch !== session.securityEpoch || !active.roles.includes(role)) return null
  return { actorId: active.actorId, instanceId: active.instanceId }
}

export function createLocalIdentity(deps: {
  read: Pick<LocalTransaction['identity'], 'account'>
  transaction: RunTransaction
  clock(): number
  newId(): string
  verify(challengeId: string, proof: LocalProof): boolean
}) {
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
    authorize(session: LocalSession, role: LocalRole = 'Member'): { actorId: string; instanceId: string } | null {
      return authorizeLocalSession(deps.read.account(), session, role)
    },
  }
}
