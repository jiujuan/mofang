// Platform dependency ports and transaction boundary shared by application use cases and storage implementations.
import type { PlatformStatus } from '@mofang/contracts/public'
import type { IdentityRepo } from './identity/identity-repo.js'
import type { WorkspacesRepo } from './workspaces/workspaces-repo.js'
import type { DirectoryRepo } from './workspaces/directory-repo.js'
import type { TaskWorkspaceRepo } from './workspaces/task-workspace-repo.js'
import type { WorkspaceChangesRepo } from './execution/workspace-changes-repo.js'
import type { WorkspaceApplyRepo } from './execution/workspace-apply-repo.js'
import type { RequestsRepo } from './requests/requests-repo.js'
import type { AgentsRepo } from './agents/agents-repo.js'
import type { ToolCatalogRepo } from './governance/tool-catalog.js'
import type { ApprovalRepo, AuditRepo } from './governance/approval-repo.js'
import type { ToolDecisionsRepo } from './execution/execution-repo.js'
import type { ModelRestrictionsRepo } from './catalog/model-access.js'
import type { TasksRepo } from './tasks/task-repo.js'
import type { TurnsRepo } from './tasks/turn-repo.js'
import type { ExecutionsRepo } from './execution/execution-repo.js'
import type { EventRepo } from './events/event-repo.js'
import type { DeliveriesRepo } from './delivery/deliveries-repo.js'
import type { ReviewsRepo } from './operations/review-repo.js'
import type { ContextRepo } from './context/context-repo.js'
import type { LeasesRepo } from './execution/lease-repo.js'
import type { TurnWorkspaceRepo } from './execution/turn-workspace-repo.js'

export type {
  DefaultWorkspace, WorkspaceCounts, WorkspaceRecord, WorkspacesRepo,
} from './workspaces/workspaces-repo.js'
export type {
  DirectoryAuthorizationPatch, DirectoryAuthorizationRecord, DirectoryAvailability, DirectoryBindingRecord,
  DirectoryGrantPurpose, DirectoryGrantRecord, DirectoryKind, DirectoryPointerPatch, DirectoryRepo,
  DirectoryTrustState, IsolationPolicy, ResolvedMode, WorkspaceDirectoryPointerRecord,
  WorkspaceDirectoryVersionRecord,
} from './workspaces/directory-repo.js'
export type { TaskWorkspaceRecord, TaskWorkspaceRepo } from './workspaces/task-workspace-repo.js'
export type {
  TurnWorkspaceRecord, TurnWorkspaceRepo, TurnWorkspaceStatus,
} from './execution/turn-workspace-repo.js'
export type {
  CleanupWorkspaceInput, ExecutionWorkspaceProvider, PrepareTurnWorkspaceInput, PruneWorkspacesInput,
  ProvisionWorkspaceInput, RestoreTurnWorkspaceInput, SealedChangeManifest, SealTurnWorkspaceInput,
  TaskWorkspaceLocation, TurnWorkspacePreparation, WorkspaceAccessMode, WorkspaceBindingCheck,
  WorkspaceChangeSummary, WorkspaceFailureCode, WorkspaceInputFile, WorkspaceLimits, WorkspaceMode,
  WorkspacePlan,
} from './execution/workspace-provider.js'
export type {
  CreateWorktreeInput, DeleteTaskRefsInput, GitWorktreeProbe, GitWorkspaceHost, RecordTurnRefsInput,
  ReadWorktreeBlobInput, RemoveWorktreeInput, ResetWorktreeInput, SnapshotWorktreeInput,
  WorktreeDiffEntry, WorktreeDiffInput, WorktreeProbeStatus, WorktreeUnavailableReason,
} from './execution/git-worktree.js'
export type {
  WorkspaceChangesRepo, WorkspaceChangesetPatch, WorkspaceChangesetRecord,
} from './execution/workspace-changes-repo.js'
export type {
  WorkspaceChangeConflict, WorkspaceChangeConflictChoice, WorkspaceChangeFiles, WorkspaceChangeManifest,
  WorkspaceChangeManifestItem, WorkspaceChangePlan, WorkspaceChangePlanItem, WorkspaceChangePreview,
  WorkspaceChangePreviewItem, WorkspaceChangeStepResult,
} from './execution/workspace-change-files.js'
export type {
  WorkspaceApplyAction, WorkspaceApplyOperationPatch, WorkspaceApplyOperationRecord, WorkspaceApplyRepo,
  WorkspaceApplyStepPatch, WorkspaceApplyStepRecord, WorkspaceApplyStepStatus, WorkspaceApplyStatus,
} from './execution/workspace-apply-repo.js'
export type { LocalAccount } from './identity/identity-repo.js'
export type { AgentDraftRecord, AgentRecord, AgentReleaseRecord, AgentsRepo, CatalogVersionRecord } from './agents/agents-repo.js'
export type { LocalRole } from './identity/identity-repo.js'
export type { ToolCatalogRecord, ToolCatalogRepo, ToolStatus } from './governance/tool-catalog.js'
export type {
  ApprovalDecisionWrite, ApprovalRecord, ApprovalRepo, AuditRecord, AuditRepo, AuditRole, NewApproval,
  PendingApprovalTransition,
} from './governance/approval-repo.js'
export type {
  DirectoryHoldRequest, DirectorySlotRequest, LeaseRecord, LeaseRequest, LeasesRepo, SlotHoldRecord, SlotLimits,
  SlotScopeKind,
} from './execution/lease-repo.js'
export type {
  ContextExecutionRecord, ContextRepo, ContextSnapshotRecord, RuntimeSessionBindingInput,
  RuntimeSessionBindingRecord, TurnContextRequest,
} from './context/context-repo.js'
export type {
  ContextArtifactRecord, ContextInputRefRecord,
} from './context/context-builder.js'
export type { ContextInputObjectRecord } from './context/context-repo.js'
export type {
  AcceptedTask, InitialTaskPlan, TaskListItem, TaskQueryFilter, TaskRecord, TasksRepo,
} from './tasks/task-repo.js'
export type {
  AcceptedRetryGraph, AcceptedTurn, AcceptedTurnGraph, AcceptedTurnInput, AssistantMessageInput,
  AssistantMessageRecord, MessageKind, MessageRecord, RetryAcceptancePlan, SessionMessageQuery,
  SessionMessageRow, TimelineTurnRow, TurnAcceptancePlan, TurnInputRecord, TurnRecord, TurnsRepo,
} from './tasks/turn-repo.js'
export type {
  DiagnosticEvidenceRecord, ExecutionCommandRecord, ExecutionReceipt, ExecutionsRepo,
  RetryDeliverySource, RetrySnapshotSource, ToolDecisionRecord, ToolDecisionsRepo,
} from './execution/execution-repo.js'
export type {
  ExecutionTransitionPlan, TaskTransition,
} from './execution/transition.js'
export type {
  ContentEvent, ContentEventType, DiagnosticEventMatch, EventRepo, LifecycleEvent, LifecycleEventType,
  NewEventRecord, StoredEventRecord,
} from './events/event-repo.js'
export type {
  DeliveryAttemptRecord, DeliveryCompletionSource, DeliveryItemRecord, DeliveryStatus,
  DeliverySummarySourceRow, DeliveryTurnRecord, DeliveryVerificationOptions, DeliveriesRepo, NewAttempt,
  RegisteredArtifact, RegisteredResult, ResultFailure, ResultSource, ResultSourceCandidate, RetryTargetRecord,
  TaskDeliveryItemRow,
} from './delivery/deliveries-repo.js'
export type {
  DeliveryCompletionInput, DeliveryCompletionPlan,
} from './delivery/delivery-transition.js'
export type {
  ResultFileSource, ResultFileStore, ResultPublishOutcome,
} from './delivery/result-file-store.js'
export type { ArtifactTicketRecord, ArtifactTicketStore } from './delivery/artifact-ticket-store.js'
export type { InputObjectStore } from './workspaces/input-ref.js'
export type {
  ExecutionEvidenceMatch, ExecutionEvidenceType, ReviewRecord, ReviewsRepo,
} from './operations/review-repo.js'

export interface PlatformDependencies {
  isInitialized(): boolean
  workerState(): PlatformStatus['worker']
}

export interface LocalTransaction {
  readonly identity: IdentityRepo
  readonly workspaces: WorkspacesRepo
  readonly directories: DirectoryRepo
  readonly taskWorkspaces: TaskWorkspaceRepo
  readonly turnWorkspaces: TurnWorkspaceRepo
  readonly workspaceChanges: WorkspaceChangesRepo
  readonly workspaceApply: WorkspaceApplyRepo
  readonly requests: RequestsRepo
  readonly agents: AgentsRepo
  readonly tools: ToolCatalogRepo
  readonly approvals: ApprovalRepo
  readonly toolDecisions: ToolDecisionsRepo
  readonly audit: AuditRepo
  readonly modelRestrictions: ModelRestrictionsRepo
  readonly tasks: TasksRepo
  readonly executions: ExecutionsRepo
  readonly turns: TurnsRepo
  readonly events: EventRepo
  readonly deliveries: DeliveriesRepo
  readonly reviews: ReviewsRepo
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
