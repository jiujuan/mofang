// Failure-hint entry to the read-only runtime.diagnostics projection; never infers an execution result.
import { useState } from 'react'
import type { RuntimeDiagnosticEntry } from '@mofang/contracts/public'
import { formatApiError } from '../../lib/command-error.js'
import { failurePhaseLabels } from '../../lib/status-presentation.js'
import { Button } from '../../ui/button.js'
import { useRuntimeDiagnostics } from './use-runtime-diagnostics.js'

const startupLabels: Record<RuntimeDiagnosticEntry['startup_stage'], string> = {
  not_started: '未启动', command_queued: '命令已排队', command_sent: '命令已发送',
  command_accepted: '执行器已受理', runtime_started: '引擎已启动', unknown: '阶段未知',
}

function formatTime(value: string | null) {
  return value ? new Date(value).toLocaleString() : '未知'
}

function Entry({ entry }: { entry: RuntimeDiagnosticEntry }) {
  const error = entry.error
  return (
    <section data-execution-id={entry.execution_id} className="space-y-1 border-t border-border pt-2 first:border-t-0 first:pt-0">
      <p className="font-medium">
        第 {entry.attempt_no} 次尝试 · {entry.runtime} · {startupLabels[entry.startup_stage]}
      </p>
      <dl className="space-y-0.5 text-muted-foreground">
        <div><dt className="inline font-medium">启动时间 </dt><dd className="inline">{formatTime(entry.startup_at)}</dd></div>
        <div><dt className="inline font-medium">错误分类 </dt>
          <dd className="inline">{error ? `${error.code}（${error.failure_phase ? failurePhaseLabels[error.failure_phase] : '阶段未知'}）` : '未记录错误分类'}</dd>
        </div>
        <div><dt className="inline font-medium">发生时间 </dt><dd className="inline">{formatTime(error?.occurrence_at ?? entry.occurred_at)}</dd></div>
        <div><dt className="inline font-medium">事件诊断编号 </dt><dd className="inline">{error?.event_diagnostic_id ?? '无'}</dd></div>
        <div><dt className="inline font-medium">提示 </dt>
          <dd className="inline">{entry.hints.restricted ? '存在受限提示' : entry.hints.retryable ? '可重试' : '无自动重试提示'}</dd>
        </div>
      </dl>
    </section>
  )
}

export function DiagnosticSummary({ diagnosticId, defaultOpen = false }: {
  diagnosticId: string
  defaultOpen?: boolean
}) {
  const query = useRuntimeDiagnostics(diagnosticId)
  const entries = query.data?.entries ?? []
  const [open, setOpen] = useState(defaultOpen)
  return (
    <details data-diagnostic-id={diagnosticId} open={open} onToggle={event => setOpen(event.currentTarget.open)}
      className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs wrap-anywhere">
      <summary className="cursor-pointer text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary">
        查看诊断摘要 · {diagnosticId}
      </summary>
      <div className="mt-2 space-y-2 border-t border-border pt-2">
        {query.isPending && <p role="status" className="text-muted-foreground">正在读取诊断摘要…</p>}
        {query.isError && (
          <div className="space-y-1">
            <p role="alert">{formatApiError(query.error, '无法读取诊断摘要。')}</p>
            <Button type="button" className="px-2 py-1 text-xs" onClick={() => void query.refetch()}>重试读取摘要</Button>
          </div>
        )}
        {query.isSuccess && !entries.length && (
          <p role="status" className="text-muted-foreground">未找到对应诊断摘要；此结果不代表执行成功或失败。</p>
        )}
        {entries.map(entry => <Entry key={`${entry.task_id}:${entry.execution_id}:${entry.attempt_no}`} entry={entry} />)}
        <p className="text-muted-foreground">摘要仅用于排障，不作为停止或成功证据。</p>
      </div>
    </details>
  )
}
