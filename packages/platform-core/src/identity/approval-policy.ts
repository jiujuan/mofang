// Approval adjudication: the requester confirms or rejects their own request with approval.confirm, following the
// execution's selected approval level; deciding another actor's request requires approval.review.
import { PlatformError } from '../kernel/errors.js'
import { roleHasCapability } from './capabilities.js'
import type { LocalActor } from './local-identity.js'

export type ApprovalRisk = 'low' | 'high'

export interface ApprovalDecisionContext {
  actor: LocalActor
  requesterId: string
  risk: ApprovalRisk
  /** Kept for callers; self and third-party decisions follow the same capability split regardless of decision. */
  decision?: 'approve' | 'reject' | undefined
}

export function authorizeApprovalDecision({ actor, requesterId }: ApprovalDecisionContext): void {
  // Single-user confirmations may release the requester's own request; other reviewers still need approval.review.
  const capability = actor.actorId === requesterId ? 'approval.confirm' : 'approval.review'
  if (!roleHasCapability(actor.activeRole, capability)) throw new PlatformError('ROLE_FORBIDDEN')
}
