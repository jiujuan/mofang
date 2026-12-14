import type { PlatformStatus } from '@mofang/contracts/public'
import type { IdentityRepo } from './identity/identity-repo.js'
import type { WorkspacesRepo } from './workspaces/workspaces-repo.js'
import type { RequestsRepo } from './requests/requests-repo.js'
import type { AgentsRepo } from './agents/agents-repo.js'
import type { ModelRestrictionsRepo } from './catalog/model-access.js'

export type { LocalAccount } from './identity/identity-repo.js'

export interface PlatformDependencies {
  isInitialized(): boolean
  workerState(): PlatformStatus['worker']
}

export interface LocalTransaction {
  readonly identity: IdentityRepo
  readonly workspaces: WorkspacesRepo
  readonly requests: RequestsRepo
  readonly agents: AgentsRepo
  readonly modelRestrictions: ModelRestrictionsRepo
}

export type RunTransaction = <Result>(
  work: (context: LocalTransaction) => Result & (Result extends PromiseLike<unknown> ? never : unknown),
) => Result
