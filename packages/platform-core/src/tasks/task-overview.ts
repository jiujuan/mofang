// Pure task status grouping for the workbench overview tabs and KPI buckets; no IO or storage access.
import {
  isFailedTaskResult, isInProgressExecutionState, isPendingConfirmationState, isProblemExecutionState,
  type ExecutionState, type TaskFilterStatus, type TaskResult,
} from '@mofang/contracts/public'
import type { TaskQueryFilter } from './task-repo.js'

export interface TaskFilterInputFields {
  status?: TaskFilterStatus | undefined
  agent_id?: string | undefined
  updated_after?: string | undefined
  updated_before?: string | undefined
}

// Maps public snake_case ISO bounds to the repository's epoch-millisecond filter; invalid dates are rejected upstream.
export function taskRepoFilter(input: TaskFilterInputFields): TaskQueryFilter {
  return {
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.agent_id === undefined ? {} : { agent_id: input.agent_id }),
    ...(input.updated_after === undefined ? {} : { updatedAfter: Date.parse(input.updated_after) }),
    ...(input.updated_before === undefined ? {} : { updatedBefore: Date.parse(input.updated_before) }),
  }
}

// 'abnormal' backs the KPI exception tile and is not exposed as a recent-tasks tab.
export const taskOverviewFilterTabs = ['all', 'in_progress', 'pending', 'delivered', 'delivery_failed', 'abnormal'] as const
export type TaskOverviewFilterTab = typeof taskOverviewFilterTabs[number]

export interface TaskStatePair {
  execution_state: ExecutionState | string
  task_result: TaskResult | string
}

export function isOverviewFilterTab(value: string): value is TaskOverviewFilterTab {
  return (taskOverviewFilterTabs as readonly string[]).includes(value)
}

export function matchesOverviewTab(task: TaskStatePair, tab: TaskOverviewFilterTab): boolean {
  switch (tab) {
    case 'all':
      return true
    case 'in_progress':
      return task.task_result === 'pending' && isInProgressExecutionState(task.execution_state)
    case 'pending':
      return task.task_result === 'awaiting_input' || isPendingConfirmationState(task.execution_state)
    case 'delivered':
      return task.task_result === 'delivered'
    case 'delivery_failed':
      return task.task_result === 'delivery_failed'
    case 'abnormal':
      return isFailedTaskResult(task.task_result) || isProblemExecutionState(task.execution_state)
    default: {
      const unreachable: never = tab
      return unreachable
    }
  }
}
