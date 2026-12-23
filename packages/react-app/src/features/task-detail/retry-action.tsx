// Per-turn retry entry: gated button, explicit confirmation dialog and accepted/uncertain/error notices.
import { useId } from 'react'
import { RotateCw } from 'lucide-react'
import type { TaskView, TurnTimeline } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { Modal } from '../../ui/modal.js'
import { retryGate } from './task-progress.js'
import type { RetryTasks } from './use-retry-task.js'

interface RetryActionProps {
  task: TaskView
  turn: TurnTimeline
  revoked?: string | undefined
  retry: RetryTasks
}

export function RetryAction({ task, turn, revoked, retry }: RetryActionProps) {
  const titleId = useId()
  const reasonId = useId()
  const phase = retry.phase(task.task_id)
  const gate = retryGate({ task, turn, revoked })
  const current = turn.turn_id === task.turn_id
  const attemptNo = current ? (task.attempt_no ?? turn.attempt_no ?? 1) : (turn.attempt_no ?? 1)
  const executionId = current ? task.execution_id : (turn.execution_id ?? task.execution_id)
  const confirming = phase.state === 'confirming' && phase.target.turnId === turn.turn_id &&
    phase.target.executionId === executionId
  const sending = phase.state === 'sending' && phase.intent.target.turnId === turn.turn_id &&
    phase.intent.target.executionId === executionId
  const uncertain = phase.state === 'uncertain' && phase.intent.target.turnId === turn.turn_id &&
    phase.intent.target.executionId === executionId
  const accepted = phase.state === 'accepted' && phase.turnId === turn.turn_id
  const failed = phase.state === 'error' && phase.turnId === turn.turn_id
  const busy = phase.state === 'sending'
  // While a retry awaits reconciliation or acceptance, no second confirmation may start from this turn.
  const blockedByPhase = uncertain || accepted
  const disabled = !gate.allowed || blockedByPhase || busy
  const reason = gate.allowed ? undefined : gate.reason
  // Keep the entry only for turns whose retry is available or that still carry a retry flow notice.
  // Delivered, running and confirmation-pending turns must not show a disabled button with a redundant reason.
  if (!gate.allowed && !confirming && !sending && !uncertain && !accepted && !failed) return null

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          className="px-2 py-1 text-xs"
          disabled={disabled}
          aria-describedby={reason ? reasonId : undefined}
          onClick={() => retry.open(task, turn)}
        >
          <RotateCw size={13} aria-hidden />重试
        </Button>
        {reason && <span id={reasonId} role="status" className="text-xs text-muted-foreground">{reason}</span>}
      </div>
      {accepted && (
        <p role="status" className="text-xs text-primary wrap-anywhere">{phase.message}</p>
      )}
      {failed && (
        <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">{phase.message}</p>
      )}
      {uncertain && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <p role="alert" className="text-muted-foreground wrap-anywhere">重试结果待核对。{phase.message}</p>
          <Button type="button" className="px-2 py-1 text-xs" onClick={() => retry.reconcile(task.task_id)}>
            核对重试请求
          </Button>
        </div>
      )}
      {(confirming || sending) && (
        <Modal
          labelId={titleId}
          className="workspace-editor"
          onClose={() => { if (!sending) retry.cancel(task.task_id) }}
        >
          <div className="space-y-4">
            <h2 id={titleId} className="text-base font-semibold">重试第 {turn.turn_no} 轮任务？</h2>
            <div className="space-y-2 text-sm text-muted-foreground">
              <p>确认后会再次调用模型执行本轮，可能产生新的文件与用量。</p>
              <p>第 {attemptNo} 次尝试（执行 {executionId}）及其产物会继续保留，可随时查看和下载。</p>
              {sending && <p role="status">正在提交重试请求…</p>}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" data-initial-focus disabled={sending} onClick={() => retry.cancel(task.task_id)}>
                取消
              </Button>
              <Button
                type="button"
                disabled={sending}
                className="border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
                onClick={() => retry.confirm(task.task_id)}
              >
                {sending ? '正在提交…' : '确认重试'}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
