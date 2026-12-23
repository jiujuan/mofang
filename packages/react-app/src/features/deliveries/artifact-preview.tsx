// Restricted artifact preview renderer: Markdown, plain text/CSV/TSV and formatted JSON never execute or navigate.
import type { ArtifactPreview } from '@mofang/contracts/public'
import { MarkdownContent } from '../../ui/markdown.js'

function TruncatedNotice({ preview }: { preview: ArtifactPreview }) {
  if (!preview.truncated) return null
  const shownKb = Math.max(1, Math.round(preview.limits.max_bytes / 1024))
  return (
    <p data-preview-truncated role="status" className="text-xs text-muted-foreground">
      内容超出预览上限，仅显示前 {shownKb} KB 或 {preview.limits.max_lines.toLocaleString()} 行。
    </p>
  )
}

export function ArtifactPreviewContent({ preview }: { preview: ArtifactPreview }) {
  if (preview.kind === 'markdown') {
    return (
      <div className="space-y-2">
        <TruncatedNotice preview={preview} />
        <div data-preview-kind="markdown" tabIndex={0} aria-label="成果全文"
          className="max-h-[65dvh] overflow-auto rounded-lg border border-border p-3 text-sm">
          <MarkdownContent>{preview.text}</MarkdownContent>
        </div>
      </div>
    )
  }
  return (
    <div className="space-y-2">
      <TruncatedNotice preview={preview} />
      <pre data-preview-kind={preview.kind} tabIndex={0} aria-label="成果全文"
        className="max-h-[65dvh] overflow-auto rounded-lg border border-border bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
        {preview.text}
      </pre>
    </div>
  )
}
