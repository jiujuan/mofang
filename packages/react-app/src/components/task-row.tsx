// Shared task row used by the workspace sidebar, recent tasks and the workbench overview list.
import type { QueueWait, TaskReceipt, TurnSummary } from '@mofang/contracts/public'
import { cn } from '../lib/utils.js'
import { taskStatus, taskStatusTone } from '../lib/status-presentation.js'
import { Button } from '../ui/button.js'

export type TaskRowItem = Pick<TaskReceipt, 'execution_state' | 'task_result'> & {
  task_id: string
  goal: string
  turn_summaries?: TurnSummary[] | undefined
  queue_wait?: QueueWait | undefined
}

const statusDotTone = {
  running: 'bg-blue-500',
  success: 'bg-emerald-500',
  danger: 'bg-red-500',
  neutral: 'bg-muted-foreground/50',
} as const

export interface TaskRowProps {
  task: TaskRowItem
  selected: boolean
  indent?: boolean
  onSelect(): void
}

export function TaskRow({ task, selected, indent = false, onSelect }: TaskRowProps) {
  const queued = task.execution_state === 'Queued'
  const label = taskStatus(task)
  // Status dot carries compact state in narrow sidebars; the accessible label spells it out without altering title=goal.
  return (
    <Button type="button" data-task-id={task.task_id} data-queued={queued || undefined} data-turn-count={task.turn_summaries?.length}
      aria-current={selected ? 'true' : undefined} aria-label={`${task.goal}（${label}）`}
      title={task.goal} onClick={onSelect}
      className={cn('w-full min-w-0 justify-start gap-2 border-transparent bg-transparent py-1.5 text-left', indent ? 'pl-8 pr-2' : 'px-2', selected ? 'bg-selected text-primary hover:bg-selected' : 'hover:bg-hover')}>
      <span className={cn('size-1.5 shrink-0 rounded-full', statusDotTone[taskStatusTone(task)])} title={label} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] font-medium">{task.goal}</span>
      </span>
    </Button>
  )
}
