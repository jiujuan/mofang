// Continuation composer for the selected task: reuses the workbench bottom composer slot so a task shows a single input instead of a nested duplicate.
import { useRef } from 'react'
import { Loader2, Plus } from 'lucide-react'
import type { HostFiles } from '@mofang/client'
import type { TaskView } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { Composer } from '../../ui/composer.js'
import { AttachmentList } from '../task-create/attachment-list.js'
import { emptyContinueDraft, prepareContinuation, shouldSendOnEnter } from '../task-create/task-intent.js'
import { useAttachmentField } from '../task-create/use-attachment-field.js'
import { continuationGate, stopActionGate } from './task-progress.js'
import type { ContinueSubmission } from './use-continue-submission.js'
import type { TaskCommands } from './use-task-commands.js'

interface TaskContinueComposerProps {
  files: HostFiles
  workspaceId: string
  task: TaskView
  continueSubmission: ContinueSubmission
  commands: TaskCommands
}

export function TaskContinueComposer({ files, workspaceId, task, continueSubmission, commands }: TaskContinueComposerProps) {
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
  const hint = command?.message ??
    (stop ? 'AI 正在回答，可点击停止生成中断本轮；停止请求需等待事件确认。' : gateReason) ??
    (draft.message.trim() ? ('reason' in prepared ? prepared.reason : undefined) : undefined)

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
            <button
              type="button"
              aria-label="添加续聊附件"
              title={uploading ? '正在上传附件…' : '添加受控资料（csv、tsv、txt、md、json、pdf）'}
              disabled={!gate.canSend || !!stop || uploading || sending || uncertain}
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
