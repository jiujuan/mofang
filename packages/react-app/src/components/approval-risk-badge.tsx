// Shared risk badge for approval cards and lists: low risk stays neutral, high risk is emphasized without
// implying the request was rejected.
import type { ApprovalRisk } from '@mofang/contracts/public'
import { approvalRiskLabels } from '../lib/approval-presentation.js'
import { cn } from '../lib/utils.js'

export function ApprovalRiskBadge({ risk }: { risk: ApprovalRisk }) {
  return (
    <span
      data-approval-risk={risk}
      className={cn(
        'inline-flex items-center rounded-full border px-1.5 py-0.5 text-[11px] leading-none font-medium',
        risk === 'high' ? 'border-red-200 bg-red-50 text-red-700' : 'border-border bg-muted text-muted-foreground',
      )}
    >
      {approvalRiskLabels[risk]}
    </span>
  )
}
