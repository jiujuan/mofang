// Shared approval decision hook: binds the command flow to approvals.decide with account-scoped intent persistence
// and invalidates approval/audit caches once a decision is accepted.
import { useQueryClient } from '@tanstack/react-query'
import type { ApprovalDecisionResult, ApprovalView } from '@mofang/contracts/public'
import { approvalDecisionAdapter, approvalDecisionIntent, type ApprovalDecisionIntent } from '../state/approval-decision.js'
import type { CommandState } from '../state/command-flow.js'
import { queryKeys } from '../state/query-keys.js'
import { usePlatformClient } from '../state/platform-context.js'
import { useCommandFlow } from './use-command-flow.js'

export const approvalAcceptedNotice = '已受理'

export type ApprovalDecisionPhase =
  | { state: 'sending' }
  | { state: 'accepted'; message: string }
  | { state: 'uncertain'; message: string }
  | { state: 'error'; message: string }

function present(state: CommandState<ApprovalDecisionIntent, ApprovalDecisionResult> | undefined): ApprovalDecisionPhase | undefined {
  if (!state) return undefined
  if (state.state === 'sending') return { state: 'sending' }
  if (state.state === 'accepted') return { state: 'accepted', message: approvalAcceptedNotice }
  if (state.state === 'uncertain') return { state: 'uncertain', message: state.message }
  return { state: 'error', message: state.message }
}

export function useApprovalDecision() {
  const client = usePlatformClient()
  const cache = useQueryClient()
  const flow = useCommandFlow<ApprovalDecisionIntent, ApprovalDecisionResult>(
    'approvals:decide-pending',
    approvalDecisionAdapter(client, () => {
      void cache.invalidateQueries({ queryKey: queryKeys.approvals.list })
      void cache.invalidateQueries({ queryKey: queryKeys.audit.listBase })
      void cache.invalidateQueries({ queryKey: queryKeys.workbench.overviewBase })
    }),
    { restoreMessage: '确认结果待核对，请核对原请求。' },
  )

  return {
    stateOf(approvalId: string): ApprovalDecisionPhase | undefined {
      return present(flow.stateOf(approvalId))
    },
    decide(approval: Pick<ApprovalView, 'approval_id' | 'revision' | 'arguments_hash'>, decision: 'approve' | 'reject') {
      const intent = approvalDecisionIntent(approval, decision)
      void flow.execute(approval.approval_id, intent)
    },
    reconcile(approvalId: string) {
      void flow.reconcile(approvalId)
    },
    clear(approvalId: string) {
      flow.clear(approvalId)
    },
  }
}

export type ApprovalDecisionController = ReturnType<typeof useApprovalDecision>
