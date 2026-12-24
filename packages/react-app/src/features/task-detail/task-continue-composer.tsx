// Continuation composer for the selected task: reuses the workbench bottom composer slot so a task shows a single input instead of a nested duplicate.
import { useRef, useState, type RefObject } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot } from 'lucide-react'
import { isFailedTaskResult, type TaskView } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { ApprovalLevelPicker } from '../../ui/approval-level-picker.js'
import { Composer } from '../../ui/composer.js'
import {
  agentName, AttachmentList, ComposerAddMenu, emptyContinueDraft, prepareContinuation, runtimeLabel,
  shouldSendOnEnter, useAttachmentField, type AgentRunState,
} from '../task-create/index.js'
import { continuationGate, stopActionGate } from './task-progress.js'
import { queryKeys } from '../../state/query-keys.js'
import { useClipboardText } from '../../state/clipboard-text.js'
import { usePlatformClient } from '../../state/platform-context.js'
import type { ContinueSubmission } from './use-continue-submission.js'
import type { TaskCommands } from './use-task-commands.js'

interface TaskContinueComposerProps {
  workspaceId: string
  archived: boolean
  task: TaskView
  agents: AgentRunState[]
  continueSubmission: ContinueSubmission
  commands: TaskCommands
  inputRef?: RefObject<HTMLTextAreaElement | null>
}

export function TaskContinueComposer({
  workspaceId, archived, task, agents, continueSubmission, commands, inputRef,
}: TaskContinueComposerProps) {
  const fallbackInput = useRef<HTMLTextAreaElement>(null)
  const continueInput = inputRef ?? fallbackInput
  const client = usePlatformClient()
  const { copiedText } = useClipboardText()
  const cache = useQueryClient()
  const [continueOnCopy, setContinueOnCopy] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const taskId = task.task_id
  const changesQuery = useQuery({
    queryKey: queryKeys.tasks.workspaceChanges(task.execution_id),
    queryFn: () => client.workspaceChanges({ execution_id: task.execution_id }),
    enabled: !!task.execution_id,
    retry: false,
  })
  const pending = changesQuery.data?.changeset?.can_apply
    ? changesQuery.data.changeset
    : undefined
  const draft = continueSubmission.drafts[taskId] ?? emptyContinueDraft
  const submission = continueSubmission.submissions[taskId]
  const attachments = useAttachmentField(workspaceId, draft.inputRefs, refs => {
    continueSubmission.edit(taskId, { inputRefs: refs })
  })
  const gate = continuationGate(task)
  const stopGate = stopActionGate(task)
  const command = commands.states[taskId]
  const stop = stopGate.allowed ? {
    ...(command?.pending ? { label: '核对停止请求' } : {}),
    busy: !!command?.busy,
    onStop: () => { commands.run(task, command?.pending ? 'reconcile' : 'stop') },
  } : undefined
  const prepared = prepareContinuation(task, draft)
  const sending = submission?.state === 'sending'
  const uncertain = submission?.state === 'uncertain'
  const uploading = attachments.uploading
  const pendingPair = pending && continueOnCopy
    ? { pending_changeset_id: pending.changeset_id, pending_changeset_revision: pending.revision }
    : undefined
  const canSend = gate.canSend && !!prepared.input && !sending && !uncertain && !uploading &&
    (!pending || !!pendingPair) && !archived
  const gateReason = archived
    ? '工作空间已归档，不能继续提交新轮；历史任务与交付仍可查看。'
    : gate.canSend ? undefined : gate.reason
  // Continuation keeps the task's bound agent and model, so show the same controls as the new-task composer in a read-only state.
  // Older hosts omit task.agent_id, so fall back to the version and binding that are already in the task view.
  const bindingId = task.selected_model?.model_binding_id
  const agent = agents.find(item => item.agent.agent_id === task.agent_id)
    ?? agents.find(item => item.agent.agent_version_id === task.agent_version_id)
    ?? (bindingId ? agents.find(item => item.summary?.model_candidates.some(candidate => candidate.model_binding_id === bindingId)) : undefined)
  const agentLabel = agent ? agentName(agent.agent.label) : undefined
  const agentEngine = agent?.summary ? runtimeLabel(agent.summary.runtime) : undefined
  const model = task.selected_model?.requested_route
  const bindingHint = '续聊沿用当前 Agent 与模型，不可切换'
  const unfinished = isFailedTaskResult(task.task_result) || task.task_result === 'interrupted'
  const resumeHint = unfinished
    ? '上一轮未完成：发送后会带着失败原因和已生成内容继续；如需从头重跑本轮请点「重试」。'
    : undefined
  const hint = archived
    ? gateReason
    : command?.message ??
      (stop ? 'AI 正在回答，可点击停止生成中断本轮；停止请求需等待事件确认。' : gateReason) ??
    (draft.message.trim() ? ('reason' in prepared ? prepared.reason : undefined) : undefined) ??
    resumeHint

  async function discardAndRebuild() {
    if (!pending || discarding) return
    setDiscarding(true)
    try {
      await client.resolveWorkspaceChanges({
        changeset_id: pending.changeset_id, expected_revision: pending.revision, resolution: 'discard',
      }, { request_id: crypto.randomUUID(), idempotency_key: crypto.randomUUID() })
      setContinueOnCopy(false)
      void cache.invalidateQueries({ queryKey: queryKeys.tasks.workspaceChanges(task.execution_id) })
      void cache.invalidateQueries({ queryKey: queryKeys.tasks.detail(taskId) })
    } finally {
      setDiscarding(false)
    }
  }

  // Wrapper keeps the layout slot non-shrinking and preserves the continuation markers used by the UI tests.
  return (
    <div data-continue-composer className="shrink-0">
      <Composer
        id="task-continue"
        ariaLabel="续聊输入区"
        inputRef={continueInput}
        value={draft.message}
        placeholder={archived
          ? '工作空间已归档，恢复后可继续对话。'
          : stop ? 'AI 正在回答，点击停止生成可中断本轮。' : '继续向助手提问或补充需求...'}
        describedBy="task-continue-hint"
        pasteContent={copiedText}
        canSubmit={canSend}
        sending={sending}
        stop={stop}
        onValueChange={message => continueSubmission.edit(taskId, { message })}
        onSubmit={() => continueSubmission.submit(task, pendingPair)}
        onKeyDown={event => {
          if (!shouldSendOnEnter(event.nativeEvent)) return
          event.preventDefault()
          event.currentTarget.form?.requestSubmit()
        }}
        toolbar={(
          <>
            <ComposerAddMenu
              ariaLabel="添加续聊附件"
              busy={uploading}
              disabled={!gate.canSend || !!stop || uploading || sending || uncertain || archived}
              onAddFiles={() => void attachments.choose()}
            />
            <span
              data-continue-agent
              title={agentLabel ? `${agentLabel} · ${bindingHint}` : bindingHint}
              className="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground"
            >
              <Bot size={16} className="shrink-0" aria-hidden />
              <span className="max-w-40 truncate">{agentLabel ?? '当前 Agent'}</span>
              {agentEngine && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{agentEngine}</span>}
            </span>
            <span
              data-continue-model
              title={model ? `${model.provider_label} / ${model.model_label} · ${bindingHint}` : bindingHint}
              className="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground"
            >
              <span className="max-w-64 truncate">{model?.model_label ?? '沿用当前模型'}</span>
            </span>
            <ApprovalLevelPicker
              value={draft.approvalLevel}
              disabled={!gate.canSend || !!stop || sending || uncertain || archived}
              onChange={approvalLevel => continueSubmission.edit(taskId, { approvalLevel })}
            />
          </>
        )}
        footer={(
          <div className="mt-2 space-y-1 px-1">
            <AttachmentList refs={draft.inputRefs} disabled={sending} onRemove={attachments.remove} />
            <p id="task-continue-hint" role={gateReason ? 'status' : undefined} className="text-xs text-muted-foreground wrap-anywhere">
              {hint ?? '输入将作为下一轮发送，可追加受控资料。'}
            </p>
            {pending && (
              <div data-pending-changes-choice className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2 text-xs">
                <span className="min-w-0 flex-1 wrap-anywhere">上一轮文件变更尚未回写：请先回写、在当前副本继续，或丢弃后从目标目录重建。</span>
                <Button type="button" className="px-2 py-1 text-xs"
                  onClick={() => document.querySelector('[data-workspace-changes]')?.scrollIntoView({ block: 'nearest' })}>
                  先回写
                </Button>
                <Button type="button" disabled={discarding} className="px-2 py-1 text-xs" onClick={() => void discardAndRebuild()}>
                  丢弃并重建
                </Button>
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={continueOnCopy} onChange={event => setContinueOnCopy(event.target.checked)} />
                  在当前副本继续
                </label>
              </div>
            )}
            {uploading && <p role="status" className="text-xs text-muted-foreground">正在上传附件…</p>}
            {attachments.problem && <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">{attachments.problem.message}</p>}
            {submission?.state === 'error' && <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">{submission.message}</p>}
            {uncertain && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <p role="alert" className="wrap-anywhere">续聊受理待确认。{submission.message}</p>
                <Button type="button" className="px-2 py-1 text-xs" onClick={() => continueSubmission.reconcile(taskId)}>
                  核对并重试原请求
                </Button>
              </div>
            )}
          </div>
        )}
      />
    </div>
  )
}
