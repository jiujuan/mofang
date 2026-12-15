// Middle-column conversation: per-turn user messages, clarifications, progress, streamed answers and continuation input.
import { useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, Loader2, Plus, Sparkles } from 'lucide-react'
import type { HostFiles, PlatformClient } from '@mofang/client'
import type { ArtifactPreview, TurnTimeline } from '@mofang/contracts/public'
import { cn } from '../../lib/utils.js'
import { Button } from '../../ui/button.js'
import { Composer } from '../../ui/composer.js'
import { MarkdownContent } from '../../ui/markdown.js'
import type { MarkdownArtifact } from '../deliveries/markdown-artifact.js'
import type { TaskDocument } from '../deliveries/use-task-document.js'
import { AttachmentList } from '../task-create/attachment-list.js'
import { emptyContinueDraft, prepareContinuation, shouldSendOnEnter } from '../task-create/task-intent.js'
import { useAttachmentField } from '../task-create/use-attachment-field.js'
import {
  assistantContent, continuationGate, isActiveExecutionState, mergeTurnProgress, progressTitle, taskStatus, turnStatusLabel,
} from './task-progress.js'
import { useTaskTimeline } from './use-task-timeline.js'
import type { ContinueSubmission } from './use-continue-submission.js'
import type { useTaskDetail } from './use-tasks.js'

type Detail = ReturnType<typeof useTaskDetail>

interface TaskConversationProps {
  client: PlatformClient
  files: HostFiles
  workspaceId: string
  detail: Detail
  document: TaskDocument
  openArtifactId: string | undefined
  continueSubmission: ContinueSubmission
  onOpenDocument(artifactId: string): void
}

const deliveryItemStatus: Record<TurnTimeline['files'][number]['item']['status'], string> = {
  pending: '等待执行', checking: '正在核验', missing: '缺少成果', invalid: '未通过核验',
  transferring: '正在交付', transfer_failed: '交付失败', verified: '已核验',
}

function documentSnippet(preview: ArtifactPreview | undefined) {
  if (!preview) return undefined
  const text = preview.text.replace(/[#>*`_~\-[\]()!]/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > 96 ? text.slice(0, 96) + '…' : text
}

function AnswerPlaceholder({ text }: { text: string }) {
  return <p role="status" className="text-sm text-muted-foreground">{text}</p>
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

function turnPlaceholder(turn: TurnTimeline, executionState: string | null | undefined, document: TaskDocument,
  isLatest: boolean, clarifying: boolean) {
  if (clarifying) return undefined
  if (isLatest && document.markdown) return document.preview.isError ? '无法读取回答内容，请在右侧重新读取文档。' : '正在读取回答内容…'
  if (turn.status === 'delivered') return '本轮没有可显示的回答内容。'
  if (isActiveExecutionState(executionState)) {
    if (executionState === 'Queued' || executionState === 'Preparing' || executionState === 'Starting') {
      return '本轮已受理，等待模型开始回答。'
    }
    if (executionState === 'Running') return '模型正在生成回答…'
    if (executionState === 'Finalizing') return '回答已生成，正在核验并整理 Markdown 文档…'
    if (executionState === 'Interrupting') return '正在停止本轮执行，已生成的内容会保留在这里。'
    return '本轮正在恢复或等待确认。'
  }
  return `本轮未生成回答（${turnStatusLabel(turn)}）。`
}

export function TaskConversation({
  client, files, workspaceId, detail, document, openArtifactId, continueSubmission, onOpenDocument,
}: TaskConversationProps) {
  const [thinkingOverrides, setThinkingOverrides] = useState<Record<string, boolean>>({})
  const continueInput = useRef<HTMLTextAreaElement>(null)
  const { task, query, revoked } = detail
  const timeline = useTaskTimeline(client, task)
  const taskId = task?.task_id
  const draft = taskId ? continueSubmission.drafts[taskId] ?? emptyContinueDraft : emptyContinueDraft
  const submission = taskId ? continueSubmission.submissions[taskId] : undefined
  const attachments = useAttachmentField(files, workspaceId, draft.inputRefs, refs => {
    if (taskId) continueSubmission.edit(taskId, { inputRefs: refs })
  })

  if (!task) {
    return (
      <div className="space-y-2 p-6 text-sm">
        <p role={revoked || query.isError ? 'alert' : 'status'}>
          {revoked ?? (query.isError ? '无法读取任务。' : '正在读取任务…')}
        </p>
        {(revoked || query.isError) && <Button type="button" onClick={() => void detail.reconnect()}>重新读取</Button>}
      </div>
    )
  }

  const taskState = taskStatus(task)
  const timelineTurns = timeline.data?.turns ?? []
  const turnNo = task.turn_no ?? 1
  const turns: TurnTimeline[] = timelineTurns.length ? timelineTurns : turnNo === 1
    ? [{
        turn_id: task.turn_id ?? 'current-turn',
        turn_no: 1,
        status: task.task_result,
        execution_id: task.execution_id,
        execution_state: task.execution_state,
        created_at: task.updated_at,
        messages: [{ message_id: 'task-goal', role: 'user', text: task.goal, sequence: 0, created_at: task.updated_at }],
        clarification: null,
        progress: [],
        files: [],
        errors: [],
      }]
    : []
  const latestNo = turns.at(-1)?.turn_no
  const modelLabel = task.selected_model?.requested_route.model_label
  const gate = continuationGate(task)
  const prepared = prepareContinuation(task, draft)
  const sending = submission?.state === 'sending'
  const uncertain = submission?.state === 'uncertain'
  const uploading = attachments.uploading
  const canSend = gate.canSend && !!prepared.input && !sending && !uncertain && !uploading
  const gateReason = gate.canSend ? undefined : gate.reason
  const hint = gateReason ?? (draft.message.trim() ? ('reason' in prepared ? prepared.reason : undefined) : undefined)

  return (
    <article className="mx-auto w-full max-w-3xl space-y-5 px-4 py-5 sm:px-6" data-open-task={task.task_id}>
      {timeline.isError && !timelineTurns.length && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-xs">
          <p role="alert">无法读取对话轮次，显示最近任务状态（{taskState}）。</p>
          <Button type="button" className="px-2 py-1 text-xs" onClick={() => void timeline.refetch()}>重试读取对话</Button>
        </div>
      )}
      {timeline.isPending && !timelineTurns.length && turnNo > 1 && (
        <p role="status" className="text-sm text-muted-foreground">正在读取历史对话…</p>
      )}

      {turns.map(turn => {
        const isLatest = turn.turn_no === latestNo
        const executionState = turn.execution_state ?? (isLatest ? task.execution_state : null)
        const stream = assistantContent(detail.events, turn.turn_id)
        const userText = turn.messages.find(message => message.role === 'user')?.text
          ?? (turn.turn_no === 1 ? task.goal : '')
        const assistantMessage = turn.messages.find(message => message.role === 'assistant')?.text
        const clarification = turn.clarification?.awaiting_input ? turn.clarification : null
        const latestDocumentText = isLatest && document.markdown ? document.preview.data?.text : undefined
        const answer = clarification
          ? (assistantMessage && assistantMessage !== clarification.text ? assistantMessage : stream.answer)
          : (assistantMessage ?? (isLatest ? (latestDocumentText ?? stream.answer) : stream.answer))
        const thinking = isLatest ? stream.thinking : ''
        const running = isActiveExecutionState(executionState)
        const thinkingOpen = thinkingOverrides[turn.turn_id] ?? !answer.trim()
        const progress = mergeTurnProgress(turn.progress, detail.events, turn.turn_id)
        const placeholder = turnPlaceholder(turn, executionState, document, isLatest, !!clarification)
        const showDocumentCard = isLatest && !!document.markdown
        return (
          <article
            key={turn.turn_id}
            data-turn-no={turn.turn_no}
            data-turn-id={turn.turn_id}
            data-turn-status={turn.status}
            aria-label={`第 ${turn.turn_no} 轮对话`}
            className="space-y-3 border-t border-border pt-4 first:border-t-0 first:pt-0"
          >
            <section aria-label={`第 ${turn.turn_no} 轮用户消息`} className="space-y-2">
              <h2 className="text-xs font-medium text-muted-foreground">
                {turn.turn_no === 1 ? '我的问题' : `第 ${turn.turn_no} 轮追问`}
              </h2>
              <p className="ml-auto w-fit max-w-[88%] rounded-xl rounded-br-sm border border-border bg-muted px-3.5 py-2.5 text-sm whitespace-pre-wrap wrap-anywhere">
                {userText}
              </p>
            </section>

            <section aria-label={`第 ${turn.turn_no} 轮助手回复`} className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="grid size-7 place-items-center rounded-lg bg-selected text-primary" aria-hidden>
                  <Sparkles size={15} />
                </span>
                <h3 className="text-sm font-semibold text-foreground">助手</h3>
                <span>· 第 {turn.turn_no} 轮 · {turnStatusLabel({ status: turn.status, execution_state: executionState })}</span>
                {isLatest && modelLabel && <span>{modelLabel}</span>}
                {running && (
                  <span role="status" className="inline-flex items-center gap-1.5 text-primary">
                    <span className="inline-block size-1.5 animate-pulse rounded-full bg-primary" aria-hidden />
                    {thinking.trim() && !answer.trim() ? '正在思考…' : answer.trim() ? '正在生成回答…' : '正在准备回答…'}
                  </span>
                )}
              </div>

              {clarification && (
                <section role="status" aria-label="澄清请求" className="rounded-lg border border-border bg-muted/60 px-3 py-2 text-sm">
                  <p className="text-xs font-medium text-muted-foreground">助手需要你补充信息</p>
                  <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{clarification.text ?? '请补充更多信息后继续对话。'}</p>
                </section>
              )}

              {thinking.trim() && (
                <ThinkingProcess
                  text={thinking}
                  open={thinkingOpen}
                  onToggle={() => setThinkingOverrides(previous => ({ ...previous, [turn.turn_id]: !thinkingOpen }))}
                />
              )}

              {answer.trim() && <MarkdownContent>{answer}</MarkdownContent>}
              {!answer.trim() && placeholder && <AnswerPlaceholder text={placeholder} />}

              {answer.trim() && !running && turn.status !== 'delivered' && !clarification && (
                <p role="status" className="text-xs text-muted-foreground">
                  本轮未交付完整回答（{turnStatusLabel({ status: turn.status, execution_state: executionState })}），以上为已生成的内容。
                </p>
              )}

              {turn.errors.map(error => (
                <p key={error.event_id} role="alert" className="text-xs text-muted-foreground wrap-anywhere">
                  本轮执行失败 · {error.code}（{ { preparation: '准备', execution: '执行', delivery: '交付' }[error.failure_phase] }）诊断编号 {error.diagnostic_id}
                </p>
              ))}

              {turn.files.length > 0 && (
                <p className="text-xs text-muted-foreground wrap-anywhere">
                  本轮交付：
                  {turn.files.map(file =>
                    `${file.item.required ? '必交' : '可选'} ${file.item.key}（${deliveryItemStatus[file.item.status]}）`).join('；')}
                </p>
              )}

              {progress.length > 0 && (
                <details className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
                  <summary className="cursor-pointer text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary">
                    本轮进度（{progress.length} 项）
                  </summary>
                  <ol aria-label={`第 ${turn.turn_no} 轮进度`} className="mt-1 divide-y divide-border">
                    {progress.map(event => (
                      <li key={event.event_id} data-event-id={event.event_id}
                        className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 py-1.5 wrap-anywhere">
                        <span>{progressTitle(event)}</span>
                        <time dateTime={event.occurred_at} className="text-muted-foreground">
                          {new Date(event.occurred_at).toLocaleString()}
                        </time>
                      </li>
                    ))}
                  </ol>
                </details>
              )}

              {showDocumentCard && document.markdown && (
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
      })}

      <section aria-label="继续对话" className="space-y-2 border-t border-border pt-4" data-continue-composer>
        <h2 className="text-sm font-semibold">继续对话</h2>
        {gateReason && (
          <p role="status" className="rounded-lg border border-border bg-muted px-3 py-2 text-xs text-muted-foreground wrap-anywhere">
            {gateReason}
          </p>
        )}
        <Composer
          id="task-continue"
          ariaLabel="续聊输入区"
          className="bg-transparent px-0 py-0 sm:px-0"
          inputRef={continueInput}
          value={draft.message}
          placeholder="继续向助手提问或补充需求..."
          describedBy="task-continue-hint"
          canSubmit={canSend}
          sending={sending}
          onValueChange={message => continueSubmission.edit(task.task_id, { message })}
          onSubmit={() => continueSubmission.submit(task)}
          onKeyDown={event => {
            if (!shouldSendOnEnter(event.nativeEvent)) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
          toolbar={(
            <>
              <button
                type="button"
                aria-label="添加续聊附件"
                title={uploading ? '正在上传附件…' : '添加受控资料（csv、tsv、txt、md、json、pdf）'}
                disabled={!gate.canSend || uploading || sending || uncertain}
                onClick={() => void attachments.choose()}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-foreground/70 hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60"
              >
                {uploading ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Plus size={16} aria-hidden />}
              </button>
              <span className="text-xs text-muted-foreground">续聊沿用当前 Agent 与模型</span>
            </>
          )}
          footer={(
            <div className="mt-2 space-y-1 px-1">
              <AttachmentList refs={draft.inputRefs} disabled={sending} onRemove={attachments.remove} />
              <p id="task-continue-hint" className="text-xs text-muted-foreground wrap-anywhere">
                {hint ?? '输入将作为下一轮发送，可追加受控资料。'}
              </p>
              {uploading && <p role="status" className="text-xs text-muted-foreground">正在上传附件…</p>}
              {attachments.problem && <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">{attachments.problem.message}</p>}
              {submission?.state === 'error' && <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">{submission.message}</p>}
              {uncertain && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <p role="alert" className="wrap-anywhere">续聊受理待确认。{submission.message}</p>
                  <Button type="button" className="px-2 py-1 text-xs" onClick={() => continueSubmission.reconcile(task.task_id)}>
                    核对并重试原请求
                  </Button>
                </div>
              )}
            </div>
          )}
        />
      </section>
    </article>
  )
}
