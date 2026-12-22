// Admin approvals page: pending/processed tabs, restricted summary list and a right-side detail panel with
// one-shot allow/reject through the shared confirmation dialog and idempotent decision flow.
import { useId, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { ApprovalView } from '@mofang/contracts/public'
import {
  approvalCountdown, approvalRiskLabels, approvalStatusDetail, approvalStatusLabels,
  approvalStatusTone, canDecideApproval, effectiveApprovalStatus, toolDisplayName, toolImpactText,
} from '../../../lib/approval-presentation.js'
import { formatApiError, parseApiError } from '../../../lib/command-error.js'
import { cn } from '../../../lib/utils.js'
import { ApprovalDecisionDialog } from '../../../components/approval-decision-dialog.js'
import { ApprovalRiskBadge } from '../../../components/approval-risk-badge.js'
import { StatusLabel } from '../../../components/status-label.js'
import { useApprovalDecision, type ApprovalDecisionController } from '../../../hooks/use-approval-decision.js'
import { useNow } from '../../../hooks/use-now.js'
import { approvalLevelLabel } from '../../../lib/approval-level.js'
import { Button } from '../../../ui/button.js'
import {
  approvalTabLabels, approvalTabs, initialApprovalTab, partitionApprovals, pendingApprovalCount, selectApproval,
  type ApprovalTab,
} from './approval-list.js'
import { useApprovals } from './use-approvals.js'

interface ApprovalsPageProps {
  initialApprovalId?: string | undefined
}

function formatTime(value: number | null): string {
  return value === null ? '—' : new Date(value).toLocaleString()
}

function ApprovalRow({ approval, now, selected, onSelect }: {
  approval: ApprovalView
  now: number
  selected: boolean
  onSelect(): void
}) {
  const status = effectiveApprovalStatus(approval, now)
  const countdown = approvalCountdown(approval, now)
  return (
    <li>
      <button
        type="button"
        data-approval-row
        data-approval-id={approval.approval_id}
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
        className={cn(
          'w-full space-y-1 rounded-lg border px-3 py-2 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-primary',
          selected ? 'border-primary bg-selected/40' : 'border-border hover:bg-muted',
        )}
      >
        <span className="flex flex-wrap items-center gap-2">
          <ApprovalRiskBadge risk={approval.risk_level} />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {toolDisplayName(approval.tool_name)} · {approval.argument_summary}
          </span>
          <StatusLabel label={approvalStatusLabels[status]} tone={approvalStatusTone[status]} />
        </span>
        <span className="block truncate text-muted-foreground">发起任务：{approval.task_title}</span>
        <span className="flex flex-wrap justify-between gap-2 text-muted-foreground">
          <span>{countdown ?? `处理时间：${formatTime(approval.decided_at)}`}</span>
          <span>{approval.tool_name}</span>
        </span>
      </button>
    </li>
  )
}

function ApprovalDetail({ approval, now, decision }: {
  approval: ApprovalView
  now: number
  decision: ApprovalDecisionController
}) {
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
  const dialogOpen = confirming !== undefined && !(accepted || failed || uncertain)

  return (
    <aside data-approval-detail data-approval-id={approval.approval_id}
      aria-label="审批详情" className="space-y-3 rounded-xl border border-border p-4 text-xs">
      <header className="flex flex-wrap items-center gap-2">
        <ShieldCheck size={16} className="shrink-0 text-muted-foreground" aria-hidden />
        <h3 className="text-sm font-semibold">{toolDisplayName(approval.tool_name)}</h3>
        <code className="text-[11px] text-muted-foreground">{approval.tool_name}</code>
        <ApprovalRiskBadge risk={approval.risk_level} />
        <StatusLabel label={approvalStatusLabels[status]} tone={approvalStatusTone[status]} />
      </header>

      <dl className="space-y-1 text-muted-foreground">
        <div><dt className="inline font-medium">发起任务 </dt><dd className="inline wrap-anywhere">{approval.task_title}</dd></div>
        <div><dt className="inline font-medium">风险等级 </dt><dd className="inline">{approvalRiskLabels[approval.risk_level]}</dd></div>
        <div><dt className="inline font-medium">审批级别 </dt><dd className="inline">{approvalLevelLabel(approval.approval_level)}</dd></div>
        <div><dt className="inline font-medium">影响范围 </dt><dd className="inline">{toolImpactText(approval.tool_name)}</dd></div>
        <div><dt className="inline font-medium">参数摘要 </dt><dd className="inline wrap-anywhere">{approval.argument_summary}</dd></div>
        <div><dt className="inline font-medium">请求编号 </dt><dd className="inline font-mono wrap-anywhere">{approval.approval_id}</dd></div>
        <div><dt className="inline font-medium">发起时间 </dt><dd className="inline">{formatTime(approval.requested_at)}</dd></div>
        <div><dt className="inline font-medium">有效期至 </dt><dd className="inline">{formatTime(approval.expires_at)}</dd></div>
        <div><dt className="inline font-medium">处理时间 </dt><dd className="inline">{formatTime(approval.decided_at)}</dd></div>
        <div><dt className="inline font-medium">修订号 </dt><dd className="inline">{approval.revision}</dd></div>
      </dl>

      <p className={cn('wrap-anywhere', status === 'Pending' ? 'text-muted-foreground' : 'text-foreground')}>
        {approvalStatusDetail(approval, now)}
      </p>
      {countdown && <p className="font-medium text-amber-800" data-approval-countdown>{countdown}</p>}

      {decidable ? (
        <div className="space-y-2">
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
        </div>
      ) : (
        <p className="text-muted-foreground">该请求已过期或已处理，不再提供确认入口。</p>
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

      <p className="text-muted-foreground">仅展示受限摘要，不包含任务正文、原始参数、凭证或宿主路径。</p>

      {dialogOpen && confirming && (
        <ApprovalDecisionDialog
          approval={approval}
          decision={confirming}
          busy={sending}
          onConfirm={() => decision.decide(approval, confirming)}
          onCancel={() => { if (!sending) setConfirming(undefined) }}
        />
      )}
    </aside>
  )
}

export function ApprovalsPage({ initialApprovalId }: ApprovalsPageProps) {
  const approvals = useApprovals()
  const decision = useApprovalDecision()
  const items = approvals.data?.items ?? []
  const [tab, setTab] = useState<ApprovalTab>()
  const [selectedId, setSelectedId] = useState<string | undefined>(initialApprovalId)
  const activeTab = tab ?? initialApprovalTab(items, initialApprovalId)
  const now = useNow(items.some(item => item.status === 'Pending'))
  const groups = partitionApprovals(items)
  const visible = groups[activeTab]
  const selected = selectApproval(visible, selectedId)
  const accepted = items.find(item => decision.stateOf(item.approval_id)?.state === 'accepted')
  const apiError = parseApiError(approvals.error)
  const denied = !!apiError && ['ACCESS_DENIED', 'ROLE_FORBIDDEN'].includes(apiError.code)
  const pending = pendingApprovalCount(items)

  return (
    <div className="mx-auto max-w-6xl space-y-4" data-approvals-page>
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">授权与审批</h2>
        <p className="text-sm text-muted-foreground">
          待确认请求按当前角色可见范围列出；单用户可确认本人发起的请求，审批他人请求需要 approval.review。
        </p>
      </header>

      <div role="tablist" aria-label="审批列表标签" className="flex flex-wrap items-center gap-1 border-b border-border">
        {approvalTabs.map(id => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`approval-tab-${id}`}
            aria-selected={activeTab === id}
            aria-controls="approval-tab-panel"
            data-approval-tab={id}
            className={cn(
              'rounded-t-lg px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary',
              activeTab === id ? 'border-b-2 border-primary font-medium text-primary' : 'text-muted-foreground hover:text-foreground',
            )}
            onClick={() => { setTab(id); setSelectedId(undefined) }}
          >
            {approvalTabLabels[id]}
            {id === 'pending' && pending > 0 && <span className="ml-1.5 text-xs text-muted-foreground">{pending}</span>}
          </button>
        ))}
      </div>

      {accepted && (
        <p role="status" data-approval-accepted className="rounded-lg border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
          已受理：「{accepted.task_title}」的确认决定已记录，状态已刷新，可在「已处理」查看。
        </p>
      )}

      {approvals.isPending && <p role="status" className="text-sm text-muted-foreground">正在读取审批列表…</p>}
      {approvals.isError && (
        <div className="space-y-2 text-sm">
          <p role="alert" className="text-red-600 wrap-anywhere">
            {denied ? '当前角色无权查看审批列表。' : formatApiError(approvals.error, '无法读取审批列表。')}
          </p>
          {!denied && <Button type="button" onClick={() => void approvals.refetch()}>重试读取审批</Button>}
        </div>
      )}

      {approvals.isSuccess && (
        <div id="approval-tab-panel" role="tabpanel" aria-labelledby={`approval-tab-${activeTab}`}
          className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <section aria-label="审批列表" className="space-y-2">
            {visible.length === 0 ? (
              <p role="status" data-approval-empty className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
                {activeTab === 'pending' ? '当前没有待确认的请求。' : '还没有已处理的请求。'}
              </p>
            ) : (
              <ul className="space-y-1.5" aria-label={approvalTabLabels[activeTab]}>
                {visible.map(item => (
                  <ApprovalRow
                    key={item.approval_id}
                    approval={item}
                    now={now}
                    selected={selected?.approval_id === item.approval_id}
                    onSelect={() => setSelectedId(item.approval_id)}
                  />
                ))}
              </ul>
            )}
          </section>
          {selected
            ? <ApprovalDetail key={selected.approval_id} approval={selected} now={now} decision={decision} />
            : <p className="text-xs text-muted-foreground">请选择一条审批请求查看受限摘要。</p>}
        </div>
      )}
    </div>
  )
}
