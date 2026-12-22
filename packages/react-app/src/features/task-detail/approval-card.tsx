// In-turn confirmation card: shows the selected approval level, risk, impact, argument summary and countdown,
// then offers one-shot allow/reject with a second confirmation dialog. Terminal states keep the record only.
import { useId, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { ApprovalView } from '@mofang/contracts/public'
import {
  approvalCountdown, approvalRiskLabels, approvalStatusDetail, approvalStatusLabels, approvalStatusTone,
  canDecideApproval, effectiveApprovalStatus, toolDisplayName, toolImpactText,
} from '../../lib/approval-presentation.js'
import { cn } from '../../lib/utils.js'
import { ApprovalDecisionDialog } from '../../components/approval-decision-dialog.js'
import { ApprovalRiskBadge } from '../../components/approval-risk-badge.js'
import { StatusLabel } from '../../components/status-label.js'
import type { ApprovalDecisionController } from '../../hooks/use-approval-decision.js'
import { approvalLevelLabel } from '../../lib/approval-level.js'
import { Button } from '../../ui/button.js'

interface ApprovalCardProps {
  approval: ApprovalView
  now: number
  decision: ApprovalDecisionController
}

export function ApprovalCard({ approval, now, decision }: ApprovalCardProps) {
  const reasonId = useId()
  const [confirming, setConfirming] = useState<'approve' | 'reject'>()
  const phase = decision.stateOf(approval.approval_id)
  const status = effectiveApprovalStatus(approval, now)
  const decidable = canDecideApproval(approval, now)
  const sending = phase?.state === 'sending'
  const accepted = phase?.state === 'accepted'
  const uncertain = phase?.state === 'uncertain'
  const failed = phase?.state === 'error'
  const blocked = !decidable || sending || uncertain || accepted
  const countdown = approvalCountdown(approval, now)
  // The dialog stays open while sending and closes itself once the flow settles into accepted/error/uncertain.
  const dialogOpen = confirming !== undefined && !(accepted || failed || uncertain)

  return (
    <section
      data-approval-card
      data-approval-id={approval.approval_id}
      data-approval-status={status}
      aria-label={`确认请求 ${approval.approval_id}`}
      className="space-y-2 rounded-lg border border-amber-300 bg-amber-50/50 px-3 py-2.5 text-xs"
    >
      <header className="flex flex-wrap items-center gap-2">
        <ShieldCheck size={15} className="shrink-0 text-amber-700" aria-hidden />
        <h4 className="text-sm font-semibold">等待确认 · {toolDisplayName(approval.tool_name)}</h4>
        <code className="text-[11px] text-muted-foreground">{approval.tool_name}</code>
        <StatusLabel label={approvalStatusLabels[status]} tone={approvalStatusTone[status]} />
        <ApprovalRiskBadge risk={approval.risk_level} />
        {countdown && <span className="ml-auto font-medium text-amber-800" data-approval-countdown>{countdown}</span>}
      </header>

      <dl className="grid gap-x-3 gap-y-1 text-muted-foreground sm:grid-cols-2">
        <div><dt className="inline font-medium">操作摘要 </dt><dd className="inline">{toolDisplayName(approval.tool_name)}（{approval.tool_name}）</dd></div>
        <div><dt className="inline font-medium">审批级别 </dt><dd className="inline">{approvalLevelLabel(approval.approval_level)}</dd></div>
        <div><dt className="inline font-medium">风险等级 </dt><dd className="inline">{approvalRiskLabels[approval.risk_level]}</dd></div>
        <div className="sm:col-span-2"><dt className="inline font-medium">影响范围 </dt><dd className="inline">{toolImpactText(approval.tool_name)}</dd></div>
        <div className="sm:col-span-2"><dt className="inline font-medium">参数摘要 </dt><dd className="inline wrap-anywhere">{approval.argument_summary}</dd></div>
        <div><dt className="inline font-medium">任务 </dt><dd className="inline wrap-anywhere">{approval.task_title}</dd></div>
        <div><dt className="inline font-medium">截止时间 </dt><dd className="inline">{new Date(approval.expires_at).toLocaleString()}</dd></div>
      </dl>

      <p className={cn('wrap-anywhere', status === 'Pending' ? 'text-muted-foreground' : 'text-foreground')}>
        {approvalStatusDetail(approval, now)}
      </p>

      {decidable && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            data-approval-action="approve"
            disabled={blocked}
            aria-describedby={blocked ? reasonId : undefined}
            className="border-primary bg-primary px-2.5 py-1 text-xs text-primary-foreground hover:bg-primary-hover"
            onClick={() => setConfirming('approve')}
          >
            允许一次
          </Button>
          <Button
            type="button"
            data-approval-action="reject"
            disabled={blocked}
            className="px-2.5 py-1 text-xs"
            onClick={() => setConfirming('reject')}
          >
            拒绝
          </Button>
          {accepted && <span role="status" className="text-primary">{phase.message}</span>}
          {sending && <span role="status" className="text-muted-foreground">正在提交决定…</span>}
          {blocked && !sending && !accepted && !uncertain && !failed && (
            <span id={reasonId} className="text-muted-foreground">确认请求已不可操作。</span>
          )}
        </div>
      )}
      {!decidable && status !== 'Pending' && (
        <p className="text-muted-foreground">该请求已结束，不再提供确认入口。</p>
      )}

      {failed && <p role="alert" className="text-red-600 wrap-anywhere">{phase.message}</p>}
      {uncertain && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-muted-foreground wrap-anywhere">确认结果待核对。{phase.message}</p>
          <Button type="button" className="px-2 py-1 text-xs" disabled={sending}
            onClick={() => decision.reconcile(approval.approval_id)}>
            核对原请求
          </Button>
        </div>
      )}

      {dialogOpen && confirming && (
        <ApprovalDecisionDialog
          approval={approval}
          decision={confirming}
          busy={sending}
          onConfirm={() => decision.decide(approval, confirming)}
          onCancel={() => { if (!sending) setConfirming(undefined) }}
        />
      )}
    </section>
  )
}
