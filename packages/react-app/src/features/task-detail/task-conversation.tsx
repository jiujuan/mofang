import { useState } from 'react'
import { ChevronDown, ChevronRight, FileText, Sparkles } from 'lucide-react'
import type { ArtifactPreview } from '@mofang/contracts/public'
import { cn } from '../../lib/utils.js'
import { Button } from '../../ui/button.js'
import { MarkdownContent } from '../../ui/markdown.js'
import type { MarkdownArtifact } from '../deliveries/markdown-artifact.js'
import type { TaskDocument } from '../deliveries/use-task-document.js'
import { assistantContent, taskStatus } from './task-progress.js'
import type { useTaskDetail } from './use-tasks.js'

type Detail = ReturnType<typeof useTaskDetail>

interface TaskConversationProps {
  detail: Detail
  document: TaskDocument
  openArtifactId: string | undefined
  onOpenDocument(artifactId: string): void
}

function documentSnippet(preview: ArtifactPreview | undefined) {
  if (!preview) return undefined
  const text = preview.text.replace(/[#>*`_~\-[\]()!]/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > 96 ? text.slice(0, 96) + '…' : text
}

function AnswerPlaceholder({ detail, document }: { detail: Detail; document: TaskDocument }) {
  const { task } = detail
  if (!task) return null
  let message: string
  if (document.markdown) message = document.preview.isError
    ? '无法读取回答内容，请在右侧重新读取文档。'
    : '正在读取回答内容…'
  else if (task.task_result === 'delivered') message = '本次任务没有可显示的回答内容。'
  else if (['Queued', 'Preparing', 'Starting'].includes(task.execution_state)) message = '任务已受理，等待模型开始回答。'
  else if (task.execution_state === 'Running') message = '模型正在生成回答…'
  else if (task.execution_state === 'Finalizing') message = '回答已生成，正在核验并整理 Markdown 文档…'
  else if (task.execution_state === 'Interrupting') message = '正在停止本次执行，已生成的内容会保留在这里。'
  else message = `本次执行未生成回答（${taskStatus(task)}）。`
  return <p role="status" className="text-sm text-muted-foreground">{message}</p>
}

function ThinkingProcess({ text, open, onToggle }: { text: string; open: boolean; onToggle(): void }) {
  return (
    <section className="rounded-lg border border-border bg-muted/60" aria-label="AI 思考过程">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary"
      >
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        <span>AI 思考过程</span>
        <span className="font-normal">· {text.length.toLocaleString()} 字</span>
      </button>
      {open && (
        <div className="border-t border-border px-3 py-2 text-muted-foreground">
          <MarkdownContent compact>{text}</MarkdownContent>
        </div>
      )}
    </section>
  )
}

function MarkdownCard({ markdown, preview, selected, onOpen }: {
  markdown: MarkdownArtifact
  preview: ArtifactPreview | undefined
  selected: boolean
  onOpen(): void
}) {
  const { artifact } = markdown
  const snippet = documentSnippet(preview)
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`在右侧查看 ${artifact.name} 全文`}
      className={cn(
        'group flex w-full items-start gap-3 rounded-xl border bg-background p-3 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary',
        selected ? 'border-primary bg-selected/30 hover:bg-selected/40' : 'border-border',
      )}
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-selected text-primary">
        <FileText size={20} aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-semibold">{artifact.name}</span>
          <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">已核验</span>
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          Markdown 文档 · {artifact.size_bytes.toLocaleString()} 字节 · 点击在右侧查看全文
        </span>
        {snippet && <span className="mt-1 line-clamp-2 block text-xs text-muted-foreground">{snippet}</span>}
      </span>
      <ChevronRight size={16} className="mt-0.5 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden />
    </button>
  )
}

export function TaskConversation({ detail, document, openArtifactId, onOpenDocument }: TaskConversationProps) {
  const [thinkingOverride, setThinkingOverride] = useState<boolean>()
  const { task, query, revoked } = detail
  if (!task) return (
    <div className="space-y-2 p-6 text-sm">
      <p role={revoked || query.isError ? 'alert' : 'status'}>
        {revoked ?? (query.isError ? '无法读取任务。' : '正在读取任务…')}
      </p>
      {(revoked || query.isError) && <Button type="button" onClick={() => void detail.reconnect()}>重新读取</Button>}
    </div>
  )
  const { thinking, answer: streamedAnswer } = assistantContent(detail.events)
  const previewText = document.markdown ? document.preview.data?.text : undefined
  const answer = previewText ?? streamedAnswer
  const running = task.task_result === 'pending' &&
    ['Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Finalizing'].includes(task.execution_state)
  const thinkingOpen = thinkingOverride ?? !answer.trim()
  const modelLabel = task.selected_model?.requested_route.model_label

  return (
    <article className="mx-auto w-full max-w-3xl space-y-5 px-4 py-5 sm:px-6" data-open-task={task.task_id}>
      <section aria-labelledby="task-goal" className="space-y-2">
        <h2 id="task-goal" className="text-xs font-medium text-muted-foreground">我的问题</h2>
        <p className="ml-auto w-fit max-w-[88%] rounded-xl rounded-br-sm border border-border bg-muted px-3.5 py-2.5 text-sm whitespace-pre-wrap wrap-anywhere">
          {task.goal}
        </p>
      </section>

      <section aria-labelledby="assistant-answer-title" className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="grid size-7 place-items-center rounded-lg bg-selected text-primary" aria-hidden>
            <Sparkles size={15} />
          </span>
          <h2 id="assistant-answer-title" className="text-sm font-semibold text-foreground">Pi</h2>
          {modelLabel && <span>{modelLabel}</span>}
          {running && (
            <span role="status" className="inline-flex items-center gap-1.5 text-primary">
              <span className="inline-block size-1.5 animate-pulse rounded-full bg-primary" aria-hidden />
              {thinking.trim() && !answer.trim() ? '正在思考…' : answer.trim() ? '正在生成回答…' : '正在准备回答…'}
            </span>
          )}
        </div>

        {thinking.trim() && (
          <ThinkingProcess
            text={thinking}
            open={thinkingOpen}
            onToggle={() => setThinkingOverride(!thinkingOpen)}
          />
        )}

        <div aria-labelledby="assistant-answer-title">
          {answer.trim()
            ? <MarkdownContent>{answer}</MarkdownContent>
            : <AnswerPlaceholder detail={detail} document={document} />}
        </div>

        {answer.trim() && !running && task.task_result !== 'delivered' && (
          <p role="status" className="text-xs text-muted-foreground">
            本次执行未交付完整回答（{taskStatus(task)}），以上为已生成的内容。
          </p>
        )}

        {document.markdown && (
          <MarkdownCard
            markdown={document.markdown}
            preview={document.preview.data}
            selected={openArtifactId === document.markdown.artifact.artifact_id}
            onOpen={() => onOpenDocument(document.markdown!.artifact.artifact_id)}
          />
        )}
      </section>
    </article>
  )
}
