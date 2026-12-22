// Admin diagnostics and audit page: diagnostic-id lookup reusing the redacted summary component, filterable
// audit table and a right-side redacted detail panel.
import { useId, useMemo, useState } from 'react'
import { ScrollText, Search } from 'lucide-react'
import type { AuditEntry } from '@mofang/contracts/public'
import { formatApiError, parseApiError } from '../../../lib/command-error.js'
import { cn } from '../../../lib/utils.js'
import { DiagnosticSummary } from '../../task-detail/index.js'
import { Button } from '../../../ui/button.js'
import {
  AUDIT_DENIED_MESSAGE, AUDIT_REDACTION_NOTE, auditEmptyMessage, auditObjectTypeLabels, auditOperationLabel,
  auditOperationOptions, auditOutcomeLabel, auditReasonLabel, auditRoleLabels, emptyAuditFilter, formatAuditTime,
  toAuditFilter, type AuditFilterDraft,
} from './audit-presentation.js'
import { useAuditList } from './use-audit.js'

function DiagnosticLookup() {
  const inputId = useId()
  const [input, setInput] = useState('')
  const [submitted, setSubmitted] = useState<string>()
  return (
    <section aria-labelledby="audit-diagnostic-title" className="space-y-2 rounded-xl border border-border p-4">
      <h3 id="audit-diagnostic-title" className="text-sm font-semibold">按诊断编号查询脱敏摘要</h3>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={event => {
          event.preventDefault()
          const next = input.trim()
          if (next) setSubmitted(next)
        }}
      >
        <label className="min-w-0 flex-1 space-y-1 text-xs">
          <span className="block font-medium text-muted-foreground">诊断编号</span>
          <input
            id={inputId}
            data-diagnostic-input
            value={input}
            autoComplete="off"
            placeholder="输入诊断编号后查询"
            className="block w-full rounded-lg border border-border px-3 py-1.5 text-sm outline-none focus-visible:outline-2 focus-visible:outline-primary"
            onChange={event => setInput(event.target.value)}
          />
        </label>
        <Button type="submit" className="px-2.5 py-1.5 text-xs" disabled={!input.trim()}>
          <Search size={13} aria-hidden />查询摘要
        </Button>
      </form>
      {submitted
        ? <DiagnosticSummary key={submitted} diagnosticId={submitted} defaultOpen />
        : <p className="text-xs text-muted-foreground">输入诊断编号后查询脱敏诊断摘要；摘要仅用于排障。</p>}
    </section>
  )
}

function AuditDetail({ entry, onClose }: { entry: AuditEntry; onClose(): void }) {
  return (
    <aside data-audit-detail data-audit-id={entry.id} aria-label="审计详情"
      className="space-y-3 rounded-xl border border-border p-4 text-xs">
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">审计详情</h3>
        <Button type="button" className="px-2 py-1 text-xs" onClick={onClose}>关闭</Button>
      </header>
      <dl className="space-y-1 text-muted-foreground">
        <div><dt className="inline font-medium">审计编号 </dt><dd className="inline font-mono wrap-anywhere">{entry.id}</dd></div>
        <div><dt className="inline font-medium">时间 </dt><dd className="inline">{formatAuditTime(entry.created_at)}</dd></div>
        <div><dt className="inline font-medium">操作者 </dt><dd className="inline font-mono wrap-anywhere">{entry.actor_id}</dd></div>
        <div><dt className="inline font-medium">角色 </dt><dd className="inline">{auditRoleLabels[entry.role]}（{entry.role}）</dd></div>
        <div><dt className="inline font-medium">操作 </dt><dd className="inline">{auditOperationLabel(entry.operation)}</dd></div>
        <div><dt className="inline font-medium">对象类型 </dt><dd className="inline">{auditObjectTypeLabels[entry.object_type] ?? entry.object_type}</dd></div>
        <div><dt className="inline font-medium">对象标识 </dt><dd className="inline font-mono wrap-anywhere">{entry.object_id}</dd></div>
        <div><dt className="inline font-medium">结果 </dt><dd className="inline">{auditOutcomeLabel(entry.outcome)}（{entry.outcome}）</dd></div>
        <div><dt className="inline font-medium">原因 </dt><dd className="inline wrap-anywhere">{auditReasonLabel(entry.reason_code)}（{entry.reason_code}）</dd></div>
      </dl>
      <p className="text-muted-foreground">{AUDIT_REDACTION_NOTE}</p>
    </aside>
  )
}

export function AuditPage() {
  const operationId = useId()
  const sinceId = useId()
  const untilId = useId()
  const [draft, setDraft] = useState<AuditFilterDraft>(emptyAuditFilter)
  const [selectedId, setSelectedId] = useState<string>()
  const filter = useMemo(() => toAuditFilter(draft), [draft])
  const query = useAuditList(filter)
  const items = query.data?.items ?? []
  const selected = items.find(entry => entry.id === selectedId)
  const apiError = parseApiError(query.error)
  const denied = !!apiError && ['ACCESS_DENIED', 'ROLE_FORBIDDEN'].includes(apiError.code)
  const filtered = Object.keys(filter).length > 0

  function select(entry: AuditEntry) {
    setSelectedId(entry.id)
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5" data-audit-page>
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">诊断与审计</h2>
        <p className="text-sm text-muted-foreground">只读查询脱敏诊断摘要与审计记录；仅 Admin 可见。</p>
      </header>

      <DiagnosticLookup />

      <section aria-labelledby="audit-list-title" className="space-y-3 rounded-xl border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="audit-list-title" className="flex items-center gap-1.5 text-sm font-semibold">
            <ScrollText size={16} aria-hidden />审计记录
          </h3>
          <Button type="button" className="px-2 py-1 text-xs" disabled={!filtered}
            onClick={() => setDraft(emptyAuditFilter)}>
            清除筛选
          </Button>
        </div>

        <div className="flex flex-wrap items-end gap-3 text-xs">
          <label className="space-y-1">
            <span className="block font-medium text-muted-foreground">操作类型</span>
            <select
              id={operationId}
              data-audit-filter-operation
              value={draft.operation}
              className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
              onChange={event => setDraft(previous => ({ ...previous, operation: event.target.value }))}
            >
              {auditOperationOptions.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="block font-medium text-muted-foreground">开始日期</span>
            <input
              id={sinceId}
              data-audit-filter-since
              type="date"
              value={draft.since}
              className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
              onChange={event => setDraft(previous => ({ ...previous, since: event.target.value }))}
            />
          </label>
          <label className="space-y-1">
            <span className="block font-medium text-muted-foreground">结束日期</span>
            <input
              id={untilId}
              data-audit-filter-until
              type="date"
              value={draft.until}
              className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
              onChange={event => setDraft(previous => ({ ...previous, until: event.target.value }))}
            />
          </label>
        </div>

        {query.isPending && <p role="status" className="text-sm text-muted-foreground">正在读取审计记录…</p>}
        {query.isError && (
          <div className="space-y-2 text-sm">
            <p role="alert" className="text-red-600 wrap-anywhere">
              {denied ? AUDIT_DENIED_MESSAGE : formatApiError(query.error, '无法读取审计记录。')}
            </p>
            {!denied && <Button type="button" onClick={() => void query.refetch()}>重试读取审计</Button>}
          </div>
        )}

        {query.isSuccess && (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="space-y-2">
              {items.length === 0 ? (
                <p role="status" data-audit-empty className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
                  {auditEmptyMessage(filtered)}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                    <caption className="sr-only">审计记录</caption>
                    <thead>
                      <tr className="border-b border-border text-muted-foreground">
                        <th scope="col" className="py-2 pr-3 font-medium">时间</th>
                        <th scope="col" className="px-2 py-2 font-medium">操作者</th>
                        <th scope="col" className="px-2 py-2 font-medium">角色</th>
                        <th scope="col" className="px-2 py-2 font-medium">操作</th>
                        <th scope="col" className="px-2 py-2 font-medium">对象</th>
                        <th scope="col" className="px-2 py-2 font-medium">结果</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map(entry => {
                        const active = entry.id === selectedId
                        return (
                          <tr
                            key={entry.id}
                            data-audit-row
                            data-audit-id={entry.id}
                            tabIndex={0}
                            aria-selected={active}
                            className={cn(
                              'cursor-pointer border-b border-border align-top last:border-b-0 focus-visible:outline-2 focus-visible:outline-primary',
                              active ? 'bg-selected/40' : 'hover:bg-muted',
                            )}
                            onClick={() => select(entry)}
                            onKeyDown={event => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault()
                                select(entry)
                              }
                            }}
                          >
                            <td className="py-2 pr-3 whitespace-nowrap">{formatAuditTime(entry.created_at)}</td>
                            <td className="px-2 py-2 font-mono wrap-anywhere">{entry.actor_id}</td>
                            <td className="px-2 py-2 whitespace-nowrap">{auditRoleLabels[entry.role]}</td>
                            <td className="px-2 py-2 wrap-anywhere">{auditOperationLabel(entry.operation)}</td>
                            <td className="px-2 py-2 wrap-anywhere">
                              {auditObjectTypeLabels[entry.object_type] ?? entry.object_type}
                              <span className="block font-mono text-[11px] text-muted-foreground">{entry.object_id}</span>
                            </td>
                            <td className="px-2 py-2 wrap-anywhere">{auditOutcomeLabel(entry.outcome)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            {selected
              ? <AuditDetail entry={selected} onClose={() => setSelectedId(undefined)} />
              : <p className="text-xs text-muted-foreground">点击审计记录行查看脱敏详情。</p>}
          </div>
        )}
        <p className="text-xs text-muted-foreground">{AUDIT_REDACTION_NOTE}</p>
      </section>
    </div>
  )
}
