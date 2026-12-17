export type LocalRole = 'Admin' | 'Builder' | 'Member' | 'Approver'

export interface LocalInstallation {
  instanceId: string
  credentialRef: string | null
  publicKey: string | null
}

export interface LocalAccount {
  instanceId: string
  actorId: string
  credentialRef: string
  status: 'active' | 'disabled'
  authVersion: number
  securityEpoch: number
  roles: LocalRole[]
  activeRole: LocalRole
  revision: number
}

export interface IdentityRepo {
  installation(): LocalInstallation | undefined
  hasIdentity(): boolean
  account(): LocalAccount | undefined
  reserve(instanceId: string): void
  bind(input: {
    instanceId: string
    actorId: string
    credentialRef: string
    publicKey: string
    now: number
  }): void
  switchActiveRole(input: { actorId: string; role: LocalRole; expectedRevision: number }): LocalAccount | undefined
}
