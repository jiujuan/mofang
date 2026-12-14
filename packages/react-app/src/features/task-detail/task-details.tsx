import { Activity } from 'lucide-react'
import type { TaskView } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { eventTitle, taskStatus } from './task-progress.js'
import type { useTaskDetail } from './use-tasks.js'

type Detail = ReturnType<typeof useTaskDetail>
const connectionLabels: Record<TaskView['connection_state'], string> = {
  not_started: '尚未连接执行进程', connecting: '正在连接执行进程', connected: '已连接执行进程',
  suspect: '执行进程连接待确认', disconnected: '执行进程连接已中断', closed: '执行进程连接已关闭',
}

export function TaskHistory({ detail }: { detail: Detail }) {
  const { task, stream, query, revoked } = detail
  if (!task) return (
    <div className="space-y-2 p-6 text-sm">
      <p role={revoked || query.isError ? 'alert' : 'status'}>
        {revoked ?? (query.isError ? '无法读取任务。' : '正在读取任务…')}
      </p>
      {(revoked || query.isError) && <Button type="button" onClick={() => void detail.reconnect()}>重新读取</Button>}
    </div>
  )
  return (
    <article className="mx-auto w-full max-w-3xl space-y-5 px-4 py-5 sm:px-6" data-open-task={task.task_id}>
      <section aria-labelledby="task-goal" className="space-y-2">
        <h2 id="task-goal" className="text-sm font-semibold">原问题</h2>
        <p className="rounded-lg border border-border bg-muted p-3 text-sm whitespace-pre-wrap wrap-anywhere">{task.goal}</p>
      </section>
      <section aria-labelledby="task-timeline" className="space-y-2 text-sm">
        <h2 id="task-timeline" className="font-semibold">任务进度</h2>
        <p role="status" className="font-medium text-primary">{taskStatus(task)}</p>
        {(stream.error || query.isError) && <p role="status" className="text-xs text-muted-foreground wrap-anywhere">进度连接中断，显示最近记录。{stream.error}</p>}
        {detail.historyIncomplete && <p className="text-xs text-muted-foreground">部分历史事件不可用，当前状态已通过任务快照核对。</p>}
        {detail.historyError && <Button type="button" className="px-2 py-1 text-xs" onClick={detail.retryHistory}>重试读取历史进度</Button>}
        <ol className="divide-y divide-border" aria-label="任务时间线">
          {detail.events.map(frame => (
            <li key={frame.event.sequence} data-event-id={frame.event.event_id} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 py-2 text-xs wrap-anywhere">
              <span>{eventTitle(frame)}</span>
              <time dateTime={frame.event.occurred_at} className="text-muted-foreground">{new Date(frame.event.occurred_at).toLocaleString()}</time>
            </li>
          ))}
        </ol>
      </section>
    </article>
  )
}

export function ExecutionSummary({ task, children }: { task: TaskView | undefined; children?: React.ReactNode }) {
  const route = task?.selected_model?.requested_route
  const actualRoute = task?.selected_model?.actual_route
  return (
    <section className="space-y-2 rounded-lg border border-border p-3 text-xs wrap-anywhere" aria-labelledby="execution-summary">
      <h3 id="execution-summary" className="flex items-center gap-2 text-sm font-semibold"><Activity size={16} aria-hidden />执行摘要</h3>
      {task ? (
        <>
          <p className="font-medium">{taskStatus(task)}</p>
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
          {task.failure_phase && <p className="text-muted-foreground">失败阶段 {{ preparation: '准备', execution: '执行', delivery: '交付' }[task.failure_phase]}</p>}
          {task.review_summary && <p className="text-muted-foreground">
            {task.review_summary === 'request_failed' ? '模型请求失败，具体原因未确认。请刷新模型目录后核对。' : task.review_summary}
          </p>}
          {children}
        </>
      ) : <p className="text-muted-foreground">请选择任务以查看执行摘要。</p>}
    </section>
  )
}
