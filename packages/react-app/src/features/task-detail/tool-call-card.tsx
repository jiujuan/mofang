// Tool call cards rendered inside a turn: redacted argument summary, status, duration and expandable result/error.
import { CircleCheck, CircleX, Clock, Loader2, ShieldAlert, Wrench } from 'lucide-react'
import { reasonCodeText, toolDisplayName } from '../../lib/approval-presentation.js'
import { cn } from '../../lib/utils.js'
import { DiagnosticSummary } from './diagnostic-summary.js'
import type { ToolCallStatus, ToolCallView } from './tool-call-projection.js'

const statusLabels: Record<ToolCallStatus, string> = {
  running: '执行中', succeeded: '成功', failed: '失败', pending: '待确认',
  denied: '已拒绝', expired: '已过期', invalidated: '已失效',
}

const statusTone: Record<ToolCallStatus, string> = {
  running: 'text-primary', succeeded: 'text-emerald-600', failed: 'text-red-600', pending: 'text-amber-700',
  denied: 'text-red-600', expired: 'text-muted-foreground', invalidated: 'text-amber-700',
}

export function formatToolDuration(durationMs: number | undefined): string | undefined {
  if (durationMs === undefined) return undefined
  return durationMs < 1000 ? `${durationMs} ms` : `${(durationMs / 1000).toFixed(1)} s`
}

function ToolStatusIcon({ status }: { status: ToolCallStatus }) {
  const className = cn('size-3.5 shrink-0', statusTone[status])
  switch (status) {
    case 'running': return <Loader2 className={cn(className, 'animate-spin motion-reduce:animate-none')} aria-hidden />
    case 'succeeded': return <CircleCheck className={className} aria-hidden />
    case 'failed':
    case 'denied': return <CircleX className={className} aria-hidden />
    case 'pending': return <Clock className={className} aria-hidden />
    case 'expired': return <Clock className={className} aria-hidden />
    case 'invalidated': return <ShieldAlert className={className} aria-hidden />
  }
}

function ToolCallCard({ call, diagnosticId }: { call: ToolCallView; diagnosticId?: string | undefined }) {
  const duration = formatToolDuration(call.durationMs)
  const repeatCount = call.repeatCount ?? 1
  const showReason = !!call.reasonCode && ['pending', 'denied', 'expired', 'invalidated', 'failed'].includes(call.status)
  return (
    <li>
      <details
        data-tool-call
        data-tool-name={call.toolName}
        data-tool-status={call.status}
        data-tool-repeat={repeatCount > 1 ? repeatCount : undefined}
        className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs"
      >
        <summary className="flex cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-0.5 text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary">
          <Wrench size={13} className="shrink-0" aria-hidden />
          <span className="font-medium text-foreground">{toolDisplayName(call.toolName)}</span>
          <code className="text-[11px] text-muted-foreground">{call.toolName}</code>
          <span className={cn('inline-flex items-center gap-1', statusTone[call.status])}>
            <ToolStatusIcon status={call.status} />
            {statusLabels[call.status]}{repeatCount > 1 ? ` ×${repeatCount}` : ''}
          </span>
          {duration && <span className="text-muted-foreground">{duration}</span>}
          {call.argumentSummary && (
            <span className="min-w-0 flex-1 truncate text-muted-foreground" title={call.argumentSummary}>
              {call.argumentSummary}
            </span>
          )}
        </summary>
        <div className="mt-1.5 space-y-1 border-t border-border pt-1.5 text-muted-foreground">
          <p className="wrap-anywhere">参数摘要：{call.argumentSummary || '无'}</p>
          {call.resultSummary && <p className="wrap-anywhere">结果摘要：{call.resultSummary}</p>}
          {call.errorSummary && <p className="wrap-anywhere">错误摘要：{call.errorSummary}</p>}
          {showReason && call.reasonCode && (
            <p className="wrap-anywhere">原因：{reasonCodeText(call.reasonCode)}（{call.reasonCode}）</p>
          )}
          {call.approvalId && <p className="font-mono text-[11px] wrap-anywhere">确认编号：{call.approvalId}</p>}
          {call.status === 'failed' && diagnosticId && <DiagnosticSummary diagnosticId={diagnosticId} />}
        </div>
      </details>
    </li>
  )
}

export function ToolCallList({ calls, diagnosticId }: {
  calls: ToolCallView[]
  diagnosticId?: string | undefined
}) {
  if (!calls.length) return null
  return (
    <ul className="space-y-1.5" aria-label="工具调用" data-tool-call-list>
      {calls.map(call => <ToolCallCard key={call.id} call={call} diagnosticId={diagnosticId} />)}
    </ul>
  )
}
