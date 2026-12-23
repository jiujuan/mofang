// Right-side redacted diagnostics drawer: selected engine/model probe facts, copyable diagnostic id and summary.
import { useId, useState } from 'react'
import { Copy, ShieldCheck, X } from 'lucide-react'
import { DiagnosticSummary } from '../../task-detail/index.js'
import { Button } from '../../../ui/button.js'
import { Modal } from '../../../ui/modal.js'
import { RuntimeEngineStatusBadge, RuntimeModelStatusBadge } from './runtime-badges.js'
import type { RuntimeDrawerContent } from './runtime-view-model.js'
import { RUNTIME_REDACTION_NOTE } from './runtime-view-model.js'

interface RuntimeDiagnosticsDrawerProps {
  content: RuntimeDrawerContent
  onClose(): void
}

function isEngineStatus(status: RuntimeDrawerContent['status']): status is 'ready' | 'degraded' | 'unavailable' | 'incompatible' {
  return ['ready', 'degraded', 'unavailable', 'incompatible'].includes(status)
}

export function RuntimeDiagnosticsDrawer({ content, onClose }: RuntimeDiagnosticsDrawerProps) {
  const titleId = useId()
  const [copyMessage, setCopyMessage] = useState<string | null>(null)
  const diagnosticId = content.diagnosticId

  async function copyDiagnosticId() {
    if (!diagnosticId) return
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
      await navigator.clipboard.writeText(diagnosticId)
      setCopyMessage('诊断编号已复制。')
    } catch {
      setCopyMessage('自动复制不可用，请手动选中上方诊断编号复制。')
    }
  }

  return (
    <Modal
      labelId={titleId}
      className="workbench-drawer"
      style={{ width: 'min(28rem, calc(100vw - 2rem))' }}
      onClose={onClose}
    >
      <div className="flex h-full min-h-0 flex-col" data-runtime-diagnostics-drawer>
        <header className="workbench-header items-start gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h2 id={titleId} className="truncate text-sm font-semibold">{content.title}</h2>
            <p className="text-xs text-muted-foreground wrap-anywhere">{content.subtitle}</p>
            <div className="flex flex-wrap items-center gap-2">
              {isEngineStatus(content.status)
                ? <RuntimeEngineStatusBadge status={content.status} />
                : <RuntimeModelStatusBadge status={content.status} />}
            </div>
          </div>
          <Button
            type="button"
            data-initial-focus
            aria-label="关闭诊断详情"
            title="关闭诊断详情"
            className="size-7 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground"
            onClick={onClose}
          >
            <X size={16} aria-hidden />
          </Button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-xs">
          <section aria-label="最近探测结果" className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
            <h3 className="text-xs font-semibold">最近探测结果</h3>
            <dl className="space-y-1 text-muted-foreground">
              {content.detailLines.map(line => (
                <div key={line.label} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
                  <dt className="font-medium">{line.label}</dt>
                  <dd className="min-w-0 text-foreground wrap-anywhere">{line.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section aria-label="诊断编号" className="space-y-2 rounded-lg border border-border p-3">
            <h3 className="text-xs font-semibold">最近诊断编号</h3>
            {diagnosticId ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <code data-drawer-diagnostic-id className="min-w-0 flex-1 rounded bg-muted px-2 py-1 font-mono text-[11px] wrap-anywhere">
                    {diagnosticId}
                  </code>
                  <Button
                    type="button"
                    data-copy-diagnostic-id
                    className="px-2 py-1 text-xs"
                    onClick={() => void copyDiagnosticId()}
                  >
                    <Copy size={13} aria-hidden />复制诊断编号
                  </Button>
                </div>
                {copyMessage && <p role="status" className="text-muted-foreground">{copyMessage}</p>}
                <DiagnosticSummary key={diagnosticId} diagnosticId={diagnosticId} defaultOpen />
              </>
            ) : (
              <p role="status" data-drawer-diagnostic-empty className="text-muted-foreground">
                暂无可关联的最近诊断编号（尚无匹配任务的诊断记录）。运行诊断摘要仅关联已有任务的脱敏分类摘要。
              </p>
            )}
          </section>

          <p className="flex items-start gap-1.5 text-muted-foreground">
            <ShieldCheck size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span>{RUNTIME_REDACTION_NOTE}</span>
          </p>
        </div>
      </div>
    </Modal>
  )
}
