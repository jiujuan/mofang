// Middle-column conversation: per-turn user messages, clarifications, progress, tool calls, approval cards,
// streamed answers and delivery cards.
import { useState } from 'react'
import { ChevronDown, ChevronRight, CircleX, FileText } from 'lucide-react'
import { isInProgressExecutionState, type ArtifactPreview, type TurnTimeline } from '@mofang/contracts/public'
import { deliveryStatusLabels, queueWaitLabel } from '../../lib/status-presentation.js'
import { cn } from '../../lib/utils.js'
import { Button } from '../../ui/button.js'
import { MarkdownContent } from '../../ui/markdown.js'
import { StreamingAnswer } from './streaming-answer.js'
import { ThinkingIcon } from '../../ui/thinking-icon.js'
import type { MarkdownArtifact, TaskDocument } from '../deliveries/index.js'
import {
  assistantContent, assistantPhase, assistantPhaseHints, assistantPhaseLabels, failureMessage, mergeTurnProgress,
  progressTitle, taskStatus, turnStatusLabel, turnStatusTone,
} from './task-progress.js'
import type { AssistantPhase, TaskStatusTone } from './task-progress.js'
import { resolveAnswerText } from './answer-text.js'
import { RetryAction } from './retry-action.js'
import { DiagnosticSummary } from './diagnostic-summary.js'
import { UserMessageCard } from './user-message-card.js'
import { AnswerSelectionMenu } from './answer-selection-menu.js'
import { ToolCallList } from './tool-call-card.js'
import { ApprovalCard } from './approval-card.js'
import { collapseAdjacentDenials, projectToolCalls } from './tool-call-projection.js'
import { useTaskApprovals } from './use-task-approvals.js'
import { useApprovalDecision } from '../../hooks/use-approval-decision.js'
import { useNow } from '../../hooks/use-now.js'
import { useTaskTimeline } from './use-task-timeline.js'
import type { RetryTasks } from './use-retry-task.js'
import type { useTaskDetail } from './use-tasks.js'

type Detail = ReturnType<typeof useTaskDetail>

interface TaskConversationProps {
  detail: Detail
  document: TaskDocument
  openArtifactId: string | undefined
  onOpenDocument(artifactId: string): void
  onCopyToComposer?: (text: string) => void
  retry: RetryTasks
}

function documentSnippet(preview: ArtifactPreview | undefined) {
  if (!preview) return undefined
  const text = preview.text.replace(/[#>*`_~\-[\]()!]/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > 96 ? text.slice(0, 96) + '…' : text
}

function AnswerPlaceholder({ text }: { text: string }) {
  return <p role="status" className="text-sm text-muted-foreground">{text}</p>
}

// Turn status hint lives at the bottom of the assistant reply; failures use a red cross with 12px red text.
function TurnStatusLine({ text, tone }: { text: string; tone: TaskStatusTone }) {
  const failed = tone === 'danger'
  return (
    <p role={failed ? 'alert' : 'status'} data-turn-status-line={tone}
      className={cn('flex items-start gap-1.5 text-xs wrap-anywhere', failed ? 'text-red-600' : 'text-muted-foreground')}>
      {failed && <CircleX size={12} className="mt-0.5 shrink-0" aria-hidden />}
      <span>{text}</span>
    </p>
  )
}

function AssistantHeader({ phase, expandable, open, onToggle }: {
  phase: AssistantPhase
  expandable: boolean
  open: boolean
  onToggle(): void
}) {
  const running = phase !== 'done'
  const label = assistantPhaseLabels[phase]
  const hint = assistantPhaseHints[phase]
  const icon = (
    <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-selected text-primary" aria-hidden>
      <ThinkingIcon size={16} className={cn(running && 'animate-spin motion-reduce:animate-none')} />
    </span>
  )
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          title={hint}
          onClick={onToggle}
          className="flex items-center gap-2 rounded-lg hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
        >
          {icon}
          <span className="text-sm font-semibold text-foreground">{label}</span>
          {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        </button>
      ) : (
        <span className="flex items-center gap-2" title={hint}>
          {icon}
          <span className="text-sm font-semibold text-foreground">{label}</span>
        </span>
      )}
      {running && <span role="status" className="sr-only">{hint}</span>}
    </div>
  )
}

function ThinkingContent({ text }: { text: string }) {
  return (
    <details className="rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs">
      <summary className="cursor-pointer text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary">
        思考过程（{text.length.toLocaleString()} 字）
      </summary>
      <div className="mt-1.5 border-t border-border pt-2 text-muted-foreground" aria-label="AI 思考过程">
        <MarkdownContent compact>{text}</MarkdownContent>
      </div>
    </details>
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
  if (executionState && isInProgressExecutionState(executionState)) {
    if (executionState === 'Queued' || executionState === 'Preparing' || executionState === 'Starting') {
      return '本轮已受理，等待模型开始回答。'
    }
    if (executionState === 'Running') return '模型正在生成回答…'
    if (executionState === 'Finalizing') return '回答已生成，正在核验并整理 Markdown 文档…'
    if (executionState === 'Interrupting') return '正在停止本轮执行，已生成的内容会保留在这里。'
    return '本轮正在恢复或等待确认。'
  }
  return '本轮未生成回答。'
}

export function TaskConversation({
  detail, document, openArtifactId, onOpenDocument, onCopyToComposer, retry,
}: TaskConversationProps) {
  const [thinkingOverrides, setThinkingOverrides] = useState<Record<string, boolean>>({})
  const { task, query, revoked } = detail
  const timeline = useTaskTimeline(task)
  const approvals = useTaskApprovals(task)
  const approvalDecision = useApprovalDecision()
  const approvalItems = approvals.data?.items ?? []
  const now = useNow(task?.task_result === 'pending' || approvalItems.some(item => item.status === 'Pending'))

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
        attempt_no: task.attempt_no,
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
      {approvals.isError && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-xs">
          <p role="alert">无法读取确认请求，工具确认状态可能不完整。</p>
          <Button type="button" className="px-2 py-1 text-xs" onClick={() => void approvals.refetch()}>重试读取确认</Button>
        </div>
      )}

      {turns.map(turn => {
        const isLatest = turn.turn_no === latestNo
        const executionState = turn.execution_state ?? (isLatest ? task.execution_state : null)
        const stream = assistantContent(detail.events, turn.turn_id)
        const userText = turn.messages.find(message => message.role === 'user')?.text
          ?? (turn.turn_no === 1 ? task.goal : '')
        // Outcome notices summarize unfinished turns for the next turn's context; they are not displayed as answers.
        const assistantMessage = turn.messages.find(message => message.role === 'assistant' && message.kind !== 'outcome_notice')?.text
        const clarification = turn.clarification?.awaiting_input ? turn.clarification : null
        const running = executionState !== null && isInProgressExecutionState(executionState)
        const latestDocumentText = isLatest && document.markdown ? document.preview.data?.text : undefined
        const answer = resolveAnswerText({
          clarification, assistantMessage, streamAnswer: stream.answer, documentText: latestDocumentText,
          isLatest, running,
        })
        // With message boundaries, an `end` event marks the settled state even while the host is still finalizing.
        // Legacy turns without boundaries keep the P1 running-based typing state.
        const answerEnded = stream.messages.some(message => message.channel === 'answer' && message.ended)
        const useStreamingAnswer = running && !!stream.answer && !(stream.messages.length > 0 && answerEnded)
        const answerRenderState = !answer.trim() ? 'empty' : useStreamingAnswer ? 'streaming' : 'settled'
        // Thinking history is already scoped by turn id, so earlier turns can show it as well.
        const thinking = stream.thinking
        const thinkingOpen = thinkingOverrides[turn.turn_id] ?? false
        const hasThinking = !!thinking.trim()
        const progress = mergeTurnProgress(turn.progress, detail.events, turn.turn_id)
        const hasProgress = progress.length > 0
        const toolCalls = collapseAdjacentDenials(projectToolCalls(progress, approvalItems))
        const turnExecutionId = turn.execution_id ?? (isLatest ? task.execution_id : null)
        const turnApprovals = turnExecutionId
          ? approvalItems.filter(item => item.execution_id === turnExecutionId)
            .sort((left, right) => left.requested_at - right.requested_at || left.approval_id.localeCompare(right.approval_id))
          : []
        const diagnosticId = turn.errors[0]?.diagnostic_id
        const placeholder = turnPlaceholder(turn, executionState, document, isLatest, !!clarification)
        const showDocumentCard = isLatest && !!document.markdown
        const statusLabel = turnStatusLabel({ status: turn.status, execution_state: executionState })
        const statusTone = turnStatusTone({ status: turn.status, execution_state: executionState })
        const waitReason = isLatest && executionState === 'Queued' && task.queue_wait
          ? queueWaitLabel(task.queue_wait)
          : undefined
        const partialNotice = answer.trim() && !running && turn.status !== 'delivered' && !clarification
          ? `本轮未交付完整回答（${statusLabel}），以上为已生成的内容。`
          : undefined
        const statusText = partialNotice ?? (waitReason ? `${statusLabel} · ${waitReason}` : statusLabel)
        // 正常核验通过时不重复展示交付清单与「已交付」提示，由 MarkdownCard 表达结果；仅在交付异常或未交付时提示清单。
        const hasDeliveryIssue = turn.status !== 'delivered'
          || turn.files.some(file => file.item.status !== 'verified')
        return (
          <article
            key={turn.turn_id}
            data-turn-no={turn.turn_no}
            data-turn-id={turn.turn_id}
            data-turn-status={turn.status}
            aria-label={`第 ${turn.turn_no} 轮对话`}
            className="space-y-3 border-t border-border pt-4 first:border-t-0 first:pt-0"
          >
            <UserMessageCard label={`第 ${turn.turn_no} 轮用户消息`} text={userText} onCopyToComposer={onCopyToComposer} />

            <section aria-label={`第 ${turn.turn_no} 轮助手回复`} data-answer-state={answerRenderState} className="space-y-3">
              <AssistantHeader
                phase={assistantPhase({ running, thinking, answer })}
                expandable={hasThinking || hasProgress}
                open={thinkingOpen}
                onToggle={() => setThinkingOverrides(previous => ({ ...previous, [turn.turn_id]: !thinkingOpen }))}
              />

              {clarification && (
                <section role="status" aria-label="澄清请求" className="rounded-lg border border-border bg-muted/60 px-3 py-2 text-sm">
                  <p className="text-xs font-medium text-muted-foreground">助手需要你补充信息</p>
                  <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{clarification.text ?? '请补充更多信息后继续对话。'}</p>
                </section>
              )}

              {thinkingOpen && (hasProgress || hasThinking) && (
                <div className="space-y-2">
                  {hasProgress && (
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
                  {hasThinking && <ThinkingContent text={thinking} />}
                </div>
              )}
              {toolCalls.length > 0 && <ToolCallList calls={toolCalls} diagnosticId={diagnosticId} />}
              {turnApprovals.length > 0 && (
                <div className="space-y-2" data-turn-approvals>
                  {turnApprovals.map(approval => (
                    <ApprovalCard key={approval.approval_id} approval={approval} now={now} decision={approvalDecision} />
                  ))}
                </div>
              )}

              {answer.trim() && (
                <AnswerSelectionMenu onCopyToComposer={onCopyToComposer}>
                  {useStreamingAnswer
                    ? <StreamingAnswer>{answer}</StreamingAnswer>
                    : <MarkdownContent>{answer}</MarkdownContent>}
                </AnswerSelectionMenu>
              )}
              {!answer.trim() && placeholder && <AnswerPlaceholder text={placeholder} />}

              {turn.errors.map(error => (
                <div key={error.event_id} className="space-y-1">
                  <p role="alert" className="flex items-start gap-1.5 text-xs text-red-600 wrap-anywhere">
                    <CircleX size={12} className="mt-0.5 shrink-0" aria-hidden />
                    <span>本轮执行失败 · {failureMessage(error)}诊断编号 {error.diagnostic_id}</span>
                  </p>
                  <DiagnosticSummary diagnosticId={error.diagnostic_id} />
                </div>
              ))}

              <RetryAction task={task} turn={turn} revoked={revoked} retry={retry} />

              {turn.files.length > 0 && hasDeliveryIssue && (
                <p className="text-xs text-muted-foreground wrap-anywhere">
                  本轮交付：
                  {turn.files.map(file =>
                    `${file.item.required ? '必交' : '可选'} ${file.item.key}（${deliveryStatusLabels[file.item.status]}）`).join('；')}
                </p>
              )}

              {showDocumentCard && document.markdown && (
                <MarkdownCard
                  markdown={document.markdown}
                  preview={document.preview.data}
                  selected={openArtifactId === document.markdown.artifact.artifact_id}
                  onOpen={() => onOpenDocument(document.markdown!.artifact.artifact_id)}
                />
              )}

              {turn.status !== 'delivered' && <TurnStatusLine text={statusText} tone={statusTone} />}
            </section>
          </article>
        )
      })}
    </article>
  )
}
