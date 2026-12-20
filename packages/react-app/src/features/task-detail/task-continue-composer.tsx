// Continuation composer for the selected task: reuses the workbench bottom composer slot so a task shows a single input instead of a nested duplicate.
import { useRef } from 'react'
import { Bot } from 'lucide-react'
import type { HostFiles } from '@mofang/client'
import type { TaskView } from '@mofang/contracts/public'
import type { AgentRunState } from '../../app/workbench-status.js'
import { Button } from '../../ui/button.js'
import { ApprovalLevelPicker } from '../../ui/approval-level-picker.js'
import { Composer } from '../../ui/composer.js'
import { AttachmentList } from '../task-create/attachment-list.js'
import { agentName } from '../task-create/agent-picker.js'
import { ComposerAddMenu } from '../task-create/composer-add-menu.js'
import { emptyContinueDraft, prepareContinuation, runtimeLabel, shouldSendOnEnter } from '../task-create/task-intent.js'
import { useAttachmentField } from '../task-create/use-attachment-field.js'
import { continuationGate, stopActionGate } from './task-progress.js'
import type { ContinueSubmission } from './use-continue-submission.js'
import type { TaskCommands } from './use-task-commands.js'

interface TaskContinueComposerProps {
  files: HostFiles
  workspaceId: string
  task: TaskView
  agents: AgentRunState[]
  continueSubmission: ContinueSubmission
  commands: TaskCommands
}

export function TaskContinueComposer({ files, workspaceId, task, agents, continueSubmission, commands }: TaskContinueComposerProps) {
  const continueInput = useRef<HTMLTextAreaElement>(null)
  const taskId = task.task_id
  const draft = continueSubmission.drafts[taskId] ?? emptyContinueDraft
  const submission = continueSubmission.submissions[taskId]
  const attachments = useAttachmentField(files, workspaceId, draft.inputRefs, refs => {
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
  const canSend = gate.canSend && !!prepared.input && !sending && !uncertain && !uploading
  const gateReason = gate.canSend ? undefined : gate.reason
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
  const unfinished = ['execution_failed', 'timed_out', 'interrupted'].includes(task.task_result)
  const resumeHint = unfinished
    ? '上一轮未完成：发送后会带着失败原因和已生成内容继续；如需从头重跑本轮请点「重试」。'
    : undefined
  const hint = command?.message ??
    (stop ? 'AI 正在回答，可点击停止生成中断本轮；停止请求需等待事件确认。' : gateReason) ??
    (draft.message.trim() ? ('reason' in prepared ? prepared.reason : undefined) : undefined) ??
    resumeHint

  // Wrapper keeps the layout slot non-shrinking and preserves the continuation markers used by the UI tests.
  return (
    <div data-continue-composer className="shrink-0">
      <Composer
        id="task-continue"
        ariaLabel="续聊输入区"
        inputRef={continueInput}
        value={draft.message}
        placeholder={stop ? 'AI 正在回答，点击停止生成可中断本轮。' : '继续向助手提问或补充需求...'}
        describedBy="task-continue-hint"
        canSubmit={canSend}
        sending={sending}
        stop={stop}
        onValueChange={message => continueSubmission.edit(taskId, { message })}
        onSubmit={() => continueSubmission.submit(task)}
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
              disabled={!gate.canSend || !!stop || uploading || sending || uncertain}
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
              disabled={!gate.canSend || !!stop || sending || uncertain}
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
