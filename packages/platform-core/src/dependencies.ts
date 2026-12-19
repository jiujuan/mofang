// Platform dependency ports and transaction boundary shared by application use cases and storage implementations.
import type { PlatformStatus } from '@mofang/contracts/public'
import type { IdentityRepo } from './identity/identity-repo.js'
import type { WorkspacesRepo } from './workspaces/workspaces-repo.js'
import type { RequestsRepo } from './requests/requests-repo.js'
import type { AgentsRepo } from './agents/agents-repo.js'
import type { ToolCatalogRepo } from './governance/tool-catalog.js'
import type { ApprovalRepo, AuditRepo } from './governance/approval-repo.js'
import type { ModelRestrictionsRepo } from './catalog/model-access.js'
import type { TasksRepo } from './tasks/task-repo.js'
import type { DeliveriesRepo } from './delivery/deliveries-repo.js'
import type { ContextRepo } from './context/context-repo.js'
import type { LeasesRepo } from './execution/lease-repo.js'

export type {
  DefaultWorkspace, DirectoryGrantRecord, TaskWorkspaceRecord, WorkspaceChangesetPatch, WorkspaceChangesetRecord,
  WorkspaceCounts, WorkspaceDirectoryPatch, WorkspaceDirectoryRecord, WorkspaceRecord, WorkspacesRepo,
} from './workspaces/workspaces-repo.js'
export type { LocalAccount } from './identity/identity-repo.js'
export type { LocalRole } from './identity/identity-repo.js'
export type { ToolCatalogRecord, ToolCatalogRepo, ToolStatus } from './governance/tool-catalog.js'
export type {
  ApprovalRecord, ApprovalRepo, NewApproval, AuditRecord, AuditRepo,
} from './governance/approval-repo.js'
export { runtimeOutcomeForExecution, taskResultForExecution } from './tasks/task.js'
export {
  canTransitionExecution, executionTransitionEvent, holdsSlots, unsettledExecutionStates,
} from './execution/state-machine.js'
export type {
  LeaseRecord, LeaseRequest, LeasesRepo, SlotHoldRecord, SlotLimits, SlotScopeKind,
} from './execution/lease-repo.js'
export type {
  ContextExecutionRecord, ContextRepo, ContextSnapshotRecord, RuntimeSessionBindingInput,
  RuntimeSessionBindingRecord, TurnContextRequest,
} from './context/context-repo.js'
export type {
  ContextArtifactRecord, ContextInputRefRecord,
} from './context/context-builder.js'

export interface PlatformDependencies {
  isInitialized(): boolean
  workerState(): PlatformStatus['worker']
}

export interface LocalTransaction {
  readonly identity: IdentityRepo
  readonly workspaces: WorkspacesRepo
  readonly requests: RequestsRepo
  readonly agents: AgentsRepo
  readonly tools: ToolCatalogRepo
  readonly approvals: ApprovalRepo
  readonly audit: AuditRepo
  readonly modelRestrictions: ModelRestrictionsRepo
  readonly tasks: TasksRepo
  readonly deliveries: DeliveriesRepo
  readonly context: ContextRepo
  readonly leases: LeasesRepo
}

export type RunTransaction = <Result>(
  work: (context: LocalTransaction) => Result & (Result extends PromiseLike<unknown> ? never : unknown),
) => Result

// 唯一的基础依赖类型：事务边界、时钟、标识与摘要生成。各用例与领域服务的依赖类型都从它派生。
export interface ServiceDependencies {
  transaction: RunTransaction
  clock(): number
  newId(): string
  hash(content: string): string
}
