// Right-panel task details: execution summary and per-turn progress timeline merged with live events.
import { Activity, ChevronRight, CircleX, ListTree } from 'lucide-react'
import type { TaskView } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { isFailedTaskResult } from '@mofang/contracts/public'
import { failurePhaseLabels, taskStatus } from '../../lib/status-presentation.js'
import {
  eventTitle, failureHint, failureMessage, mergeTurnProgress, progressTitle, turnStatusLabel, turnStatusTone,
} from './task-progress.js'
import { StatusLabel } from '../../components/status-label.js'
import { useTaskTimeline } from './use-task-timeline.js'
import { WorkspaceChangesPanel } from './workspace-changes-panel.js'
import type { useTaskDetail } from './use-tasks.js'

type Detail = ReturnType<typeof useTaskDetail>
const connectionLabels: Record<TaskView['connection_state'], string> = {
  not_started: '尚未连接执行进程', connecting: '正在连接执行进程', connected: '已连接执行进程',
  suspect: '执行进程连接待确认', disconnected: '执行进程连接已中断', closed: '执行进程连接已关闭',
}

const toneClass = { running: 'text-primary', success: 'text-emerald-600', danger: 'text-red-600', neutral: 'text-muted-foreground' } as const

export function TaskProgress({ detail }: { detail: Detail }) {
  const { task, stream, query } = detail
  const timeline = useTaskTimeline(task)
  if (!task) return null
  const turns = timeline.data?.turns ?? []
  const fallbackTimeline = detail.events.filter(frame => !frame.event.event_type.startsWith('assistant.'))
  return (
    <section className="space-y-2 rounded-lg border border-border p-3 text-xs wrap-anywhere" aria-labelledby="task-timeline">
      <h3 id="task-timeline" className="flex items-center gap-2 text-sm font-semibold"><ListTree size={16} aria-hidden />任务进度</h3>
      {(stream.error || query.isError) && <p role="status" className="text-muted-foreground wrap-anywhere">进度连接中断，显示最近记录。{stream.error}</p>}
      {detail.historyIncomplete && <p className="text-muted-foreground">部分历史事件不可用，当前状态已通过任务快照核对。</p>}
      {detail.historyError && <Button type="button" className="px-2 py-1 text-xs" onClick={detail.retryHistory}>重试读取历史进度</Button>}
      {timeline.isError && (
        <div className="space-y-1">
          <p role="alert">无法读取按轮进度。</p>
          <Button type="button" className="px-2 py-1 text-xs" onClick={() => void timeline.refetch()}>重试读取按轮进度</Button>
        </div>
      )}
      {timeline.isPending && !turns.length && <p role="status" className="text-muted-foreground">正在读取按轮进度…</p>}
      {turns.length > 0 ? (
        <div className="space-y-3">
          {turns.map(turn => {
            const executionState = turn.execution_state
            const progress = mergeTurnProgress(turn.progress, detail.events, turn.turn_id)
            const tone = turnStatusTone({ status: turn.status, execution_state: executionState })
            return (
              <details key={turn.turn_id} data-turn-timeline={turn.turn_no} className="group border-t border-border pt-2 first:border-t-0 first:pt-0"
                aria-label={`第 ${turn.turn_no} 轮进度`}>
                <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 font-semibold focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
                  <span className="inline-flex items-center gap-1.5">
                    <ChevronRight size={14} aria-hidden className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                    第 {turn.turn_no} 轮
                  </span>
                  <StatusLabel label={turnStatusLabel({ status: turn.status, execution_state: executionState })} className={toneClass[tone]} />
                </summary>
                <div className="mt-1.5 space-y-1.5">
                  {turn.errors.map(error => (
                    <p key={error.event_id} role="alert" className="flex items-start gap-1.5 text-red-600 wrap-anywhere">
                      <CircleX size={12} className="mt-0.5 shrink-0" aria-hidden />
                      <span>执行失败 · {failureMessage(error)}诊断编号 {error.diagnostic_id}</span>
                    </p>
                  ))}
                  {progress.length > 0 ? (
                    <ol aria-label={`第 ${turn.turn_no} 轮进度事件`} className="divide-y divide-border">
                      {progress.map(event => (
                        <li key={event.event_id} data-event-id={event.event_id} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 py-1.5 wrap-anywhere">
                          <StatusLabel label={progressTitle(event)} />
                          <time dateTime={event.occurred_at} className="text-muted-foreground">{new Date(event.occurred_at).toLocaleString()}</time>
                        </li>
                      ))}
                    </ol>
                  ) : <p className="text-muted-foreground">本轮暂无进度记录。</p>}
                  {turn.execution_id && <WorkspaceChangesPanel executionId={turn.execution_id} />}
                </div>
              </details>
            )
          })}
        </div>
      ) : !timeline.isPending && fallbackTimeline.length > 0 ? (
        <ol className="divide-y divide-border" aria-label="任务时间线">
          {fallbackTimeline.map(frame => (
            <li key={frame.event.sequence} data-event-id={frame.event.event_id} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 py-2 wrap-anywhere">
              <StatusLabel label={eventTitle(frame)} />
              <time dateTime={frame.event.occurred_at} className="text-muted-foreground">{new Date(frame.event.occurred_at).toLocaleString()}</time>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  )
}

export function ExecutionSummary({ task, failureCode, children }: {
  task: TaskView | undefined
  failureCode?: string | undefined
  children?: React.ReactNode
}) {
  const route = task?.selected_model?.requested_route
  const actualRoute = task?.selected_model?.actual_route
  const hint = failureHint(failureCode)
  const failed = task ? isFailedTaskResult(task.task_result) : false
  return (
    <section className="space-y-2 rounded-lg border border-border p-3 text-xs wrap-anywhere" aria-labelledby="execution-summary">
      <h3 id="execution-summary" className="flex items-center gap-2 text-sm font-semibold"><Activity size={16} aria-hidden />执行摘要</h3>
      {task ? (
        <>
          <p className={failed ? 'flex items-center gap-1.5 font-medium text-red-600' : 'font-medium'}>
            {failed && <CircleX size={12} className="shrink-0" aria-hidden />}
            {taskStatus(task)}
          </p>
          {hint && <p role="alert" className="text-red-600">失败原因：{hint}（{failureCode}）</p>}
          <dl className="space-y-1 text-muted-foreground">
            {route && <><dt className="inline font-medium">请求模型 </dt><dd className="inline">{route.provider_label} / {route.model_label}</dd></>}
            {actualRoute && <div><dt className="inline font-medium">实际模型 </dt><dd className="inline">{actualRoute.route}</dd></div>}
            <div><dt className="inline font-medium">Agent 版本 </dt><dd className="inline font-mono">{task.agent_version_id}</dd></div>
            <div><dt className="inline font-medium">诊断编号 </dt><dd className="inline font-mono">{task.diagnostic_id}</dd></div>
          </dl>
          <p className="text-muted-foreground">{connectionLabels[task.connection_state]}</p>
          {task.queue_wait && <p className="text-muted-foreground">
            {task.queue_wait.reason === 'rate_limited' ? '模型请求受限' : '模型额度用尽'}，预计恢复于 {new Date(task.queue_wait.cooldown_until).toLocaleString()}。
          </p>}
          {task.failure_phase && <p className="text-muted-foreground">失败阶段 {failurePhaseLabels[task.failure_phase]}</p>}
          {task.review_summary && <p className="text-muted-foreground">
            {task.review_summary === 'request_failed' ? '模型请求失败，具体原因未确认。请刷新模型目录后核对。' : task.review_summary}
          </p>}
          {children}
        </>
      ) : <p className="text-muted-foreground">请选择任务以查看执行摘要。</p>}
    </section>
  )
}
