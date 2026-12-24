import { getStatus } from './application/get-status.js'
import { createIdentityOperations } from './application/identity.js'
import { createWorkspaceOperations } from './application/workspaces.js'
import { createDirectoryOperations } from './application/workspace-directory.js'
import {
  createWorkspaceChangeOperations, type WorkspaceChangeDeps,
} from './application/workspace-changes.js'
import type { PlatformDependencies } from './dependencies.js'
export {
  createLocalIdentity, authorizeLocalSession, requireLocalActor, authorizeHeldRole,
  type LocalActor, type LocalProof, type LocalSession,
} from './identity/local-identity.js'
export { capabilitiesForRole, roleHasCapability, operationCapabilities, type Capability } from './identity/capabilities.js'
export { authorizeApprovalDecision, type ApprovalRisk, type ApprovalDecisionContext } from './identity/approval-policy.js'
export { createApprovalOperations, type ApprovalOperations, type ApprovalOperationsDeps } from './application/approvals.js'
export type { LocalRole } from './identity/identity-repo.js'
export {
  createIdentityOperations, type IdentityOperations, type IdentityOperationsDeps,
} from './application/identity.js'
export { PlatformError, asPlatformError } from './kernel/errors.js'
export { initializePiPreset } from './agents/pi-preset.js'
export { initializeCodexPreset } from './agents/codex-preset.js'
export {
  maxExecutionTimeoutMs, parseStoredRelease, toDeliveryItems, validateDraftForPublish, validatePublishConfig,
  type ParsedReleaseConfig, type ValidatedReleaseConfig,
} from './agents/agent-release.js'
export {
  createAgentReleaseOperations, type AgentReleaseDeps, type AgentReleaseOperations,
} from './application/publish-agent.js'
export {
  createAgentDraftOperations, type AgentDraftDeps, type AgentDraftOperations,
} from './application/agent-drafts.js'
export {
  createAgentStatusOperations, type AgentStatusDeps, type AgentStatusOperations,
} from './application/agent-status.js'
export {
  createAgentRuntimeCatalogOperations, type AgentRuntimeCatalogDeps, type AgentRuntimeCatalogOperations,
} from './application/runtime-catalog.js'
export { createPiCatalog, ModelAccessError, workerUnavailable, type PiCatalog, type PiCatalogDeps, type ResolvedPiBinding } from './application/pi-catalog.js'
export {
  createTaskOperations, type TaskOperations, type TaskOperationsDeps,
} from './application/submit-task.js'
export { createContinueTask } from './application/continue-task.js'
export { createRetryTask } from './application/retry-task.js'
export { createRuntimeDiagnostics } from './application/runtime-diagnostics.js'
export {
  createRuntimeOverview, type RuntimeOverviewDeps, type RuntimeOverviewOperations,
} from './application/runtime-overview.js'
export {
  createWorkbenchOverview, type WorkbenchOverviewDeps, type WorkbenchOverviewOperations,
} from './application/workbench-overview.js'
export {
  matchesOverviewTab, taskRepoFilter, taskOverviewFilterTabs, type TaskOverviewFilterTab,
} from './tasks/task-overview.js'
export { projectModuleCards, runtimeModuleCard, auditWindowStart, type ModuleHealthContext } from './workbench/overview.js'
export {
  createExecutionReview, type ExecutionReview, type ExecutionReviewDeps,
} from './application/execution-review.js'
export {
  executionAnswerContent, listSessionMessages, mapStoredEvent, normalizeReplayFloor, planReplay, replaySessionEvents,
  sessionEventFrames, taskTimeline,
  type EventRepo, type ReplayGapPlan, type ReplayPlan, type SessionMessageQuery, type SessionMessageRecord,
  type StoredEventRecord, type TimelineTurnRecord,
} from './events/index.js'
export {
  createInputOperations, inputRefView,
  type InputObjectStore, type InputOperations, type InputOperationsDeps,
} from './application/upload-input.js'
export {
  createDirectoryGrants, createDirectoryOperations,
  type DirectoryDependencies, type DirectoryGrants, type DirectoryOperations, type IssueDirectoryGrantInput,
} from './application/workspace-directory.js'
export {
  createDirectorySelection, type DirectorySelection, type DirectorySelectionDeps,
} from './application/directory-selection.js'
export {
  createDirectoryBindings, type DirectoryBindingDeps, type DirectoryBindings,
} from './application/directory-binding.js'
export { createWorkspaceBindingCheck } from './application/workspace-dispatch.js'
export {
  createWorkspaceChangeOperations, createWorkspaceChangeSealing,
  type WorkspaceChangeDeps, type WorkspaceChangeOperations,
} from './application/workspace-changes.js'
export type { WorkspaceChangeSealing } from './execution/workspace-change-sealing.js'
export type {
  CleanupWorkspaceInput, ExecutionWorkspaceProvider, PrepareTurnWorkspaceInput, ProvisionWorkspaceInput,
  RestoreTurnWorkspaceInput, SealedChangeManifest, SealTurnWorkspaceInput, TaskWorkspaceLocation,
  TurnWorkspacePreparation, TurnWorkspaceRecord, TurnWorkspaceRepo, TurnWorkspaceStatus, WorkspaceAccessMode,
  WorkspaceBindingCheck, WorkspaceChangeSummary, WorkspaceFailureCode, WorkspaceInputFile, WorkspaceLimits,
  WorkspaceMode, WorkspacePlan,
} from './dependencies.js'
export { isWorkspaceFailureCode, workspaceErrorCode, workspaceFailureCodes } from './execution/workspace-provider.js'
export type {
  CreateWorktreeInput, DeleteTaskRefsInput, GitWorktreeProbe, GitWorkspaceHost, RecordTurnRefsInput,
  ReadWorktreeBlobInput, RemoveWorktreeInput, ResetWorktreeInput, SnapshotWorktreeInput,
  WorktreeDiffEntry, WorktreeDiffInput, WorktreeProbeStatus, WorktreeUnavailableReason,
} from './dependencies.js'
export { isCommitSha, taskRefNamespace, worktreeCurrentRef, worktreeRefNamespace, worktreeTurnRef } from './execution/git-worktree.js'
export type {
  WorkspaceApplyAction, WorkspaceApplyOperationRecord, WorkspaceApplyRepo, WorkspaceApplyStepRecord,
  WorkspaceApplyStepStatus, WorkspaceApplyStatus,
} from './dependencies.js'
export type {
  WorkspaceChangeConflict, WorkspaceChangeConflictChoice, WorkspaceChangeFiles, WorkspaceChangeManifest,
  WorkspaceChangeManifestItem, WorkspaceChangePlan, WorkspaceChangePlanItem, WorkspaceChangePreview,
  WorkspaceChangePreviewItem, WorkspaceChangeStepResult,
} from './execution/workspace-change-files.js'
export type {
  WorkspaceChangesRepo, WorkspaceChangesetPatch, WorkspaceChangesetRecord,
} from './dependencies.js'
export type { DirectoryHostPort, DirectoryInspection } from './workspaces/directory-host.js'
export type { DirectoryIdentity } from './workspaces/directory.js'
export {
  checkContent, decodeBase64Strict, defaultInputRefTtlMs, defaultInputUploadLimits, inputNameKey,
  issuesToPlatformError, normalizeInputName, supportedInputMediaTypes, validateUploadBatch,
  type InputIssue, type InputUploadLimits, type ValidatedInputFile, type ValidatedUploadBatch,
} from './workspaces/input-ref.js'
export { inspectInputRefs, type InputRefSelectionInspection } from './context/context-builder.js'
export {
  createTaskAcceptance, type TaskAcceptance, type TaskAcceptanceDeps, type TaskContextAssembler, type TaskContextInput,
} from './application/task-acceptance.js'
export {
  CONTEXT_SCHEMA_VERSION, CONTEXT_LIMITS, createContextSnapshot, parseContextSnapshot, parseContextSpecJson,
  type ContextSnapshot,
} from './context/context-snapshot.js'
export {
  buildTurnContext,
  type BuiltTurnContext, type ContextArtifactRecord, type ContextBuildInput, type ContextInputRefRecord,
  type ContextViewMessage, type TurnContextView,
} from './context/context-builder.js'
export { containsSensitiveContent, filterSensitiveContent } from './context/sensitive-filter.js'
export {
  authorizeTaskContext, contextAuthorization, verifyContextAuthorization, type ContextAuthorizationFacts,
} from './context/context-authorization.js'
export {
  assembleTurnContext, bindExecutionSession, loadTurnContextView,
  type ContextRepo, type ContextSnapshotRecord, type RuntimeSessionBindingRecord, type TurnContextRequest,
} from './context/context-repo.js'
export {
  Task, taskOf, taskResultForExecution, runtimeOutcomeForExecution, connectionStateForExecution,
} from './tasks/task.js'
export { taskDeliveries } from './tasks/task-view.js'
export {
  acceptRetry, acceptTurn, planRetryAcceptance, planTurnAcceptance, recordAssistantMessage,
} from './tasks/turn-transition.js'
export {
  unsettledExecutionStates, pendingConfirmationStates, terminalExecutionStates, isUnsettledExecutionState,
  isPendingConfirmationState, isTerminalExecutionState, continuationBlocker, canContinue, canCancelBeforeSend,
  canRequestCancel, cancelDecision, allowedTaskActions, retryableExecutionStates, retryBlocker, canRetry,
  continuationBlockerForState, retryBlockerForState, actionBlockersForState,
  type UnsettledExecutionState, type PendingConfirmationState, type TerminalExecutionState,
  type ContinuationBlocker, type CancelDecision, type RetryBlocker, type RetryableExecutionState, type ActionBlockers,
} from './tasks/task-policy.js'
export {
  executionStates, inspectableExecutionStates, transitionOrigins, isExecutionState, isInspectableExecutionState,
  canTransitionExecution, executionTransitionEvent, occupiedExecutionStates,
  type ExecutionState, type ExecutionTransitionEvent, type InspectableExecutionState,
} from './execution/state-machine.js'
export {
  stopConfirmedExecutionStates, stopNotAppliedExecutionStates, isStopConfirmedExecutionState,
  isStopNotAppliedExecutionState, type StopConfirmedExecutionState, type StopNotAppliedExecutionState,
} from './execution/state-machine.js'
export {
  createScheduler, type Scheduler, type SchedulerDeps, type StartReceiver,
} from './execution/scheduler.js'
export type { BindingCheck, BindingProbe, PinnedBinding, PinnedBindingProbe, StartBinding } from './execution/binding-port.js'
export {
  planExecutionTransition, transitionExecution, type ExecutionTransitionPlan, type TaskTransition,
} from './execution/transition.js'
export { createTaskQueue } from './execution/task-queue.js'
export {
  acquireSlots, defaultLeaseTtlMs, defaultSlotLimits, DIRECTORY_EXCLUSIVE_SLOT_NO, DIRECTORY_SHARED_SLOT_MIN,
  directoryScopeId, directorySlotBusy, holdsSlots, reclaimOrphanedSlots, releaseSlots, renewSlots,
  slotHoldingStates, SYSTEM_SCOPE_ID,
  type DirectorySlotRequest, type LeaseRecord, type LeaseRequest, type LeasesRepo, type SlotHoldRecord, type SlotLimits,
  type SlotScopeKind,
} from './execution/lease.js'
export {
  directoryAdmissionBlocked, taskDirectoryAdmission, type DirectoryAdmission,
} from './execution/directory-admission.js'
export { createExecutionControl } from './execution/execution-control.js'
export { createResultDelivery, type ArtifactContent, type ResultDelivery } from './application/delivery-operations.js'
export {
  createArtifactTickets, type ArtifactTicketDeps, type ArtifactTicketEntry, type ArtifactTickets,
} from './application/artifact-tickets.js'
export type {
  ResultFileSource, ResultFileStore, ResultPublishOutcome,
} from './delivery/result-file-store.js'
export type { ArtifactTicketRecord, ArtifactTicketStore } from './delivery/artifact-ticket-store.js'
export {
  markDeliveryDelivered, planDeliveryCompletion,
  type DeliveryCompletionInput, type DeliveryCompletionPlan,
} from './delivery/delivery-transition.js'
export type { ResultSource, RegisteredResult } from './delivery/deliveries-repo.js'
export {
  PreviewLimitError, PreviewProbeError, formatPreviewJson, preparePreviewText, previewKindFor, previewLineCount,
  renderPreviewText, type PreparedPreviewText, type PreviewRenderLimits,
} from './delivery/artifact-preview.js'

export interface Platform {
  getStatus(): ReturnType<typeof getStatus>
}

export type WorkspacePlatform = Platform & ReturnType<typeof createWorkspaceOperations> & ReturnType<typeof createIdentityOperations> &
  ReturnType<typeof createDirectoryOperations> & ReturnType<typeof createWorkspaceChangeOperations>

export function createPlatform(deps: PlatformDependencies, workspaceDeps: WorkspaceChangeDeps): WorkspacePlatform
export function createPlatform(deps: PlatformDependencies): Platform
export function createPlatform(deps: PlatformDependencies, workspaceDeps?: WorkspaceChangeDeps) {
  return {
    getStatus: () => getStatus(deps),
    ...workspaceDeps && createWorkspaceOperations(workspaceDeps),
    ...workspaceDeps && createIdentityOperations(workspaceDeps),
    ...workspaceDeps && createDirectoryOperations(workspaceDeps),
    ...workspaceDeps && createWorkspaceChangeOperations(workspaceDeps),
  }
}
export {
  createToolCatalogOperations, initializeToolCatalog,
  type ToolCatalogDeps, type ToolCatalogOperations,
} from './application/tool-catalog.js'
export {
  decideToolCall, type ToolAgentPolicy, type ToolExecutionContext, type ToolPolicyInput, type ToolPolicyTarget,
} from './governance/tool-policy.js'
export {
  initialToolCatalog, parseToolCatalogRecord,
  type InitialToolCatalogEntry, type ToolCatalogRecord, type ToolCatalogRepo,
} from './governance/tool-catalog.js'
