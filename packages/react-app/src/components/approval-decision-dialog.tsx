// Shared confirmation dialog for a one-shot approval decision: restates the external effect before submit and
// keeps the dialog open while the command is in flight.
import { useId } from 'react'
import type { ApprovalView } from '@mofang/contracts/public'
import {
  approvalDecisionActionLabel, approvalDecisionConsequence, approvalRiskLabels, toolDisplayName,
} from '../lib/approval-presentation.js'
import { Button } from '../ui/button.js'
import { Modal } from '../ui/modal.js'

interface ApprovalDecisionDialogProps {
  approval: Pick<ApprovalView, 'tool_name' | 'risk_level' | 'argument_summary' | 'task_title'>
  decision: 'approve' | 'reject'
  busy: boolean
  onConfirm(): void
  onCancel(): void
}

export function ApprovalDecisionDialog({ approval, decision, busy, onConfirm, onCancel }: ApprovalDecisionDialogProps) {
  const titleId = useId()
  const action = approvalDecisionActionLabel(decision)
  return (
    <Modal labelId={titleId} className="workspace-editor" onClose={() => { if (!busy) onCancel() }}>
      <div className="space-y-4">
        <h2 id={titleId} className="text-base font-semibold">确认{action}？</h2>
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>
            工具 <span className="font-medium text-foreground">{toolDisplayName(approval.tool_name)}</span>
            （{approval.tool_name} · {approvalRiskLabels[approval.risk_level]}）来自任务
            「{approval.task_title || '未命名任务'}」。
          </p>
          <p className="wrap-anywhere">参数摘要：{approval.argument_summary}</p>
          <p>{approvalDecisionConsequence(approval.tool_name, decision)}</p>
          <p className="text-xs">受理后只表示平台已记录决定，执行结果由事件与任务详情刷新确认。</p>
          {busy && <p role="status">正在提交决定…</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" data-initial-focus disabled={busy} onClick={onCancel}>取消</Button>
          <Button
            type="button"
            disabled={busy}
            className="border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
            onClick={onConfirm}
          >
            {busy ? '正在提交…' : `确认${action}`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
