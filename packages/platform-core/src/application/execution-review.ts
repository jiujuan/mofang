// Human review service for unknown executions: records reviewer evidence conclusions and applies only
// evidence-supported transitions. A normal conclusion is staged for delivery verification, never marked delivered.
import { piTaskSpecSchema } from '@mofang/contracts/internal'
import {
  createReviewOperation, type CommandMetadata, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import type { ExecutionControl } from '../execution/execution-control.js'
import { isPendingConfirmationState } from '../execution/state-machine.js'
import type { LocalSession } from '../identity/local-identity.js'
import { transitionExecution, type TaskTransition } from '../execution/transition.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { acceptCommand } from './accept-command.js'
import { PlatformError } from '../kernel/errors.js'
import type { TaskAcceptance, TaskAcceptanceDeps } from './task-acceptance.js'

export interface ExecutionReviewDeps extends TaskAcceptanceDeps {
  execution?: Pick<ExecutionControl, 'stageCandidate'>
}

type ReviewInput = OperationInput<typeof createReviewOperation>
type ReviewOutput = OperationOutput<typeof createReviewOperation>

function routeOf(row: TaskRecord): string | null {
  try {
    const parsed = piTaskSpecSchema.safeParse(JSON.parse(row.specJson))
    return parsed.success ? parsed.data.binding.route : null
  } catch {
    return null
  }
}

export function createExecutionReview(deps: ExecutionReviewDeps, acceptance: TaskAcceptance) {
  const { clock, newId, hash } = deps
  const { forMember, ownedSpace, ownedTask } = acceptance

  function createReview(
    session: LocalSession, input: ReviewInput, metadata: CommandMetadata,
  ): ReviewOutput {
    const requestHash = hash(JSON.stringify([
      input.execution_id, input.expected_revision, input.conclusion, input.reason,
      input.evidence_refs, input.candidate_text ?? null,
    ]))
    return forMember(session, (tx, actorId, role) => acceptCommand(tx.requests, {
      actorId, role, operation: createReviewOperation.name, idempotencyKey: metadata.idempotency_key, requestHash,
    }, clock, newId, (_resourceId, previous) => createReviewOperation.output.parse(JSON.parse(previous.receiptJson)),
    (now) => {
      const target = tx.tasks.execution(input.execution_id)
      if (!target || target.task.ownerId !== actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
      ownedSpace(tx, actorId, target.task.workspaceId)
      const current = ownedTask(tx, actorId, target.task.id)
      if (current.execution.id !== target.execution.id) {
        throw new PlatformError('REVIEW_NOT_ALLOWED', [{ field: 'execution_id', code: 'stale_execution' }])
      }
      // expected_revision is the public task revision (what the task view exposes); execution_revision is output only.
      if (target.task.revision !== input.expected_revision) {
        throw new PlatformError('REVISION_CONFLICT', [{ field: 'expected_revision', code: 'stale' }])
      }
      if (!isPendingConfirmationState(target.execution.state)) {
        throw new PlatformError('REVIEW_NOT_ALLOWED', [{ field: 'execution_id', code: 'state_not_reviewable' }])
      }

      // Evidence must resolve to this execution's persisted commands, receipts, events, leases, or reviews.
      const matches = tx.reviews.evidence(target.execution.id, input.evidence_refs)
      const found = new Set(matches.map(match => match.id))
      const missing = input.evidence_refs.flatMap((ref, index) =>
        found.has(ref) ? [] : [{ field: `evidence_refs[${index}]`, code: 'not_found' }])
      if (missing.length) throw new PlatformError('REVIEW_EVIDENCE_INVALID', missing)

      if (input.conclusion !== 'normal' && input.candidate_text !== undefined) {
        throw new PlatformError('REVIEW_EVIDENCE_INVALID', [{ field: 'candidate_text', code: 'unexpected' }])
      }
      const eventId = newId()
      const reviewId = newId()
      let transition: TaskTransition | undefined
      let candidateDigest: string | null = null
      if (input.conclusion === 'normal') {
        if (!input.candidate_text?.trim()) {
          throw new PlatformError('REVIEW_EVIDENCE_INSUFFICIENT', [{ field: 'candidate_text', code: 'required' }])
        }
        if (!deps.execution) throw new PlatformError('CAPABILITY_REQUIRED')
        candidateDigest = hash(input.candidate_text)
        try {
          deps.execution.stageCandidate(target.execution.id, input.candidate_text, candidateDigest)
        } catch {
          throw new PlatformError('REVIEW_EVIDENCE_INVALID', [{ field: 'candidate_text', code: 'unstageable' }])
        }
        transition = {
          state: 'Finalizing', eventId, now,
          evidence: { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: routeOf(target) },
        }
      } else if (input.conclusion === 'running') {
        if (target.execution.stopRequestedAt !== null) {
          throw new PlatformError('REVIEW_NOT_ALLOWED', [{ field: 'conclusion', code: 'stop_pending' }])
        }
        transition = { state: 'Running', eventId, now }
      } else if (input.conclusion === 'not_sent') {
        if (target.execution.startedAt !== null) {
          throw new PlatformError('REVIEW_NOT_ALLOWED', [{ field: 'conclusion', code: 'already_started' }])
        }
        transition = { state: 'Cancelled', eventId, now }
      } else if (input.conclusion === 'stopped') {
        transition = { state: 'Interrupted', eventId, now }
      } else if (input.conclusion === 'timed_out') {
        transition = { state: 'TimedOut', eventId, now }
      } else if (input.conclusion === 'failed') {
        transition = { state: 'Failed', errorCode: 'review_confirmed_failure', phase: 'execution', eventId, now }
      } else if (input.conclusion !== 'unresolved') {
        throw new PlatformError('REVIEW_NOT_ALLOWED', [{ field: 'conclusion', code: 'unsupported' }])
      }

      if (transition) transitionExecution(tx, target, transition)
      if (transition?.state === 'Finalizing' && candidateDigest !== null) {
        tx.executions.recordReceipt({
          id: newId(), commandId: target.start.id, executionId: target.execution.id,
          generation: target.start.generation ?? '', sourceKey: eventId,
          evidenceJson: JSON.stringify({
            outcome: 'normal', evidence: 'settled_with_final_answer',
            candidate_sha256: candidateDigest, source_event_id: eventId,
          }),
          receivedAt: now,
        })
      }

      const evidenceJson = JSON.stringify({
        refs: matches,
        facts: {
          task_revision: target.task.revision, state: target.execution.state,
          execution_revision: target.execution.revision,
          runtime_outcome: target.execution.runtimeOutcome, stop_reason: target.execution.stopReason,
          deadline_at: target.execution.deadlineAt, candidate_sha256: candidateDigest,
        },
      })
      tx.reviews.add({
        id: reviewId, executionId: target.execution.id, reviewerId: actorId,
        expectedRevision: input.expected_revision, evidenceJson, conclusion: input.conclusion,
        reason: input.reason, createdAt: now,
      })
      const after = tx.tasks.execution(target.execution.id)
      if (!after) throw new PlatformError('INTERNAL_ERROR')
      const result: ReviewOutput = {
        review_id: reviewId, execution_id: after.execution.id, task_id: after.task.id,
        reviewer_id: actorId, expected_revision: input.expected_revision, conclusion: input.conclusion,
        reason: input.reason, evidence_refs: input.evidence_refs,
        created_at: new Date(now).toISOString(),
        execution_state: after.execution.state as ReviewOutput['execution_state'],
        task_result: after.task.result as ReviewOutput['task_result'],
        revision: after.task.revision, execution_revision: after.execution.revision,
      }
      return { resourceId: reviewId, result }
    }))
  }

  return { createReview }
}

export type ExecutionReview = ReturnType<typeof createExecutionReview>
