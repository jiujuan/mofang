// Approval adjudication: low-risk self confirmation and high-risk independent review with no self-approval.
import { PlatformError } from '../application/platform-error.js'
import { roleHasCapability } from './capabilities.js'
import type { LocalActor } from './local-identity.js'

export type ApprovalRisk = 'low' | 'high'

export interface ApprovalDecisionContext {
  actor: LocalActor
  requesterId: string
  risk: ApprovalRisk
  /** Defaults to approve so existing callers keep the strict self-approval rule. */
  decision?: 'approve' | 'reject' | undefined
}

export function authorizeApprovalDecision({ actor, requesterId, risk, decision = 'approve' }: ApprovalDecisionContext): void {
  if (risk === 'high') {
    // The same account never approves its own high-risk request, whatever role is active after a switch.
    if (actor.actorId === requesterId && decision === 'approve') throw new PlatformError('SELF_APPROVAL_FORBIDDEN')
    // Rejecting one's own request is always safe and must stay available in a single-account installation.
    const capability = actor.actorId === requesterId ? 'approval.confirm' : 'approval.review'
    if (!roleHasCapability(actor.activeRole, capability)) throw new PlatformError('ROLE_FORBIDDEN')
    return
  }
  if (actor.actorId === requesterId) {
    if (!roleHasCapability(actor.activeRole, 'approval.confirm')) throw new PlatformError('ROLE_FORBIDDEN')
    return
  }
  if (!roleHasCapability(actor.activeRole, 'approval.review')) throw new PlatformError('ROLE_FORBIDDEN')
}
