// React adapter for the retry flow: persists per-task phases, resumes pending reconciliation after a remount and
// refreshes task, timeline and delivery queries after acceptance.
import { useEffect, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { TaskView, TurnTimeline } from '@mofang/contracts/public'
import { invalidateTaskViews } from '../../state/task-cache.js'
import { usePlatformClient } from '../../state/platform-context.js'
import { useSessionState } from '../../state/session-store.js'
import { createRetryFlow, idleRetry, type RetryPhase } from './retry-flow.js'

export function useRetryTask() {
  const client = usePlatformClient()
  const cache = useQueryClient()
  const [phases, setPhases] = useSessionState<Partial<Record<string, RetryPhase>>>('task-detail:retry-phases', {})
  const initialPhases = useRef(phases)
  const flow = useMemo(() => createRetryFlow(client, {
    onChange(taskId, phase) {
      setPhases(current => ({ ...current, [taskId]: phase }))
    },
    onAccepted(taskId, workspaceId) {
      // Acceptance only invalidates queries; the selected task stays put and events drive the new attempt state.
      void invalidateTaskViews(cache, { taskId, workspaceId })
    },
  }), [cache, client, setPhases])

  // A reply lost across a role remount resumes as an uncertain intent keyed by the original idempotency key.
  useEffect(() => {
    for (const [taskId, phase] of Object.entries(initialPhases.current)) {
      if (phase) flow.restore(taskId, phase)
    }
  }, [flow])

  return {
    phases,
    open(task: Pick<TaskView, 'task_id' | 'workspace_id' | 'turn_id' | 'execution_id' | 'attempt_no' | 'revision'>,
      turn: Pick<TurnTimeline, 'turn_id' | 'attempt_no'>) {
      return flow.open(task, turn)
    },
    cancel(taskId: string) { flow.cancel(taskId) },
    confirm(taskId: string) { void flow.confirm(taskId) },
    reconcile(taskId: string) { void flow.reconcile(taskId) },
    dismiss(taskId: string) { flow.dismiss(taskId) },
    phase(taskId: string | undefined): RetryPhase {
      return (taskId ? phases[taskId] : undefined) ?? idleRetry
    },
  }
}

export type RetryTasks = ReturnType<typeof useRetryTask>
