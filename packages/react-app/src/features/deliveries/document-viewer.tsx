import { ArrowLeft, FileText } from 'lucide-react'
import { Button } from '../../ui/button.js'
import { ArtifactPreviewContent } from './artifact-preview.js'
import type { MarkdownArtifact } from './markdown-artifact.js'
import { previewKindLabel } from './preview-policy.js'
import type { TaskDocument } from './use-task-document.js'

interface DocumentViewerProps {
  markdown: MarkdownArtifact
  document: TaskDocument
  onBack(): void
}

export function DocumentViewer({ markdown, document, onBack }: DocumentViewerProps) {
  const { artifact } = markdown
  const { preview } = document
  return (
    <article className="space-y-3" aria-labelledby="document-title">
      <Button type="button" className="px-2 py-1 text-xs" onClick={onBack}>
        <ArrowLeft size={14} aria-hidden />返回任务详情
      </Button>
      <header className="space-y-1">
        <h3 id="document-title" className="flex items-center gap-2 text-sm font-semibold wrap-anywhere">
          <FileText size={16} aria-hidden />{artifact.name}
        </h3>
        <p className="text-xs text-muted-foreground">
          {preview.data ? previewKindLabel(preview.data.kind) : 'Markdown 文档'} · {artifact.size_bytes.toLocaleString()} 字节 · 已核验
        </p>
      </header>
      {preview.isPending && <p role="status" className="text-xs text-muted-foreground">正在读取文档全文…</p>}
      {preview.isError && (
        <div className="space-y-2 text-xs">
          <p role="alert">无法读取文档全文。</p>
          <Button type="button" className="px-2 py-1 text-xs" onClick={() => void preview.refetch()}>重新读取</Button>
        </div>
      )}
      {preview.data && <ArtifactPreviewContent preview={preview.data} />}
    </article>
  )
}
