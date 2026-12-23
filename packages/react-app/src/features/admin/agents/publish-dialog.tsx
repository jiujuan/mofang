// Publish confirmation dialog: shows the editor configuration summary, target immutable version number and
// the member availability hint before the editor saves and publishes the draft.
import { useId } from 'react'
import type { AgentSummaryEntry } from './agent-editor-model.js'
import { Button } from '../../../ui/button.js'
import { Modal } from '../../../ui/modal.js'

interface PublishDialogProps {
  agentLabel: string
  versionNo: number
  entries: readonly AgentSummaryEntry[]
  busy: boolean
  onConfirm(): void
  onCancel(): void
}

export function PublishDialog({ agentLabel, versionNo, entries, busy, onConfirm, onCancel }: PublishDialogProps) {
  const titleId = useId()
  const label = agentLabel.trim() || '未命名 Agent'
  return (
    <Modal
      labelId={titleId}
      className="workspace-editor max-w-lg"
      onClose={() => { if (!busy) onCancel() }}
    >
      <div className="space-y-4 text-sm" data-publish-dialog>
        <header className="space-y-1">
          <h2 id={titleId} className="text-base font-semibold">发布「{label}」v{versionNo}</h2>
          <p className="text-xs text-muted-foreground">
            发布后将生成不可变版本 v{versionNo}，已发布版本保持不变；发布成功后成员现在可在工作台选择该 Agent。
          </p>
        </header>
        <dl className="max-h-[55vh] space-y-1.5 overflow-auto rounded-lg border border-border bg-muted/40 p-3 text-xs">
          {entries.map(entry => (
            <div key={entry.label} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2">
              <dt className="text-muted-foreground">{entry.label}</dt>
              <dd className="min-w-0 wrap-anywhere">{entry.value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">
          发布会先保存当前表单内容，再执行发布校验并生成新版本；校验失败会定位到对应字段且保留输入。
        </p>
        <footer className="flex flex-wrap justify-end gap-2">
          <Button type="button" data-initial-focus disabled={busy} onClick={onCancel}>取消</Button>
          <Button
            type="button"
            data-publish-confirm
            disabled={busy}
            className="border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
            onClick={onConfirm}
          >
            {busy ? '正在保存并发布…' : `确认发布 v${versionNo}`}
          </Button>
        </footer>
      </div>
    </Modal>
  )
}
