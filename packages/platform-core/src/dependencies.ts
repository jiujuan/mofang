import type { PlatformStatus } from '@mofang/contracts/public'
import type { IdentityRepo } from './identity/identity-repo.js'
import type { WorkspacesRepo } from './workspaces/workspaces-repo.js'

export type { LocalAccount } from './identity/identity-repo.js'

export interface PlatformDependencies {
  isInitialized(): boolean
  workerState(): PlatformStatus['worker']
}

export interface LocalTransaction {
  readonly identity: IdentityRepo
  readonly workspaces: WorkspacesRepo
}

export type RunTransaction = <Result>(
  work: (context: LocalTransaction) => Result & (Result extends PromiseLike<unknown> ? never : unknown),
) => Result
