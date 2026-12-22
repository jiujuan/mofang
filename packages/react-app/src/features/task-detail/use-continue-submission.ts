// Continuation submission hook: per-task drafts plus the shared command flow for idempotent tasks.continue calls
// and lost-reply reconciliation.
import type { ContinueTaskInput, TaskView } from '@mofang/contracts/public'
import { useCommandFlow } from '../../hooks/use-command-flow.js'
import type { CommandIntent, CommandState } from '../../state/command-flow.js'
import { usePlatformClient } from '../../state/platform-context.js'
import { useSessionState } from '../../state/session-store.js'
import { clearSentContinueDraft, emptyContinueDraft, prepareContinuation, type ContinueDraft } from '../task-create/index.js'

interface ContinueIntent extends CommandIntent {
  taskId: string
  input: ContinueTaskInput
  revision: number
}

export type ContinueSubmissionState =
  | { state: 'sending' }
  | { state: 'uncertain'; intent: ContinueIntent; message: string }
  | { state: 'error'; message: string }

function present(state: CommandState<ContinueIntent, { task_id: string }> | undefined): ContinueSubmissionState | undefined {
  if (!state) return undefined
  if (state.state === 'sending') return { state: 'sending' }
  if (state.state === 'accepted') return undefined
  if (state.state === 'uncertain') return { state: 'uncertain', intent: state.intent, message: state.message }
  return { state: 'error', message: state.message }
}

export function useContinueSubmission(onAccepted: (taskId: string) => void) {
  const client = usePlatformClient()
  const [drafts, setDrafts] = useSessionState<Partial<Record<string, ContinueDraft>>>('task-detail:continue-drafts', {})
  const flow = useCommandFlow<ContinueIntent, { task_id: string }>('task-detail:continue-pending', {
    lookup: async intent => {
      const receipt = await client.lookupRequest({ operation: 'tasks.continue', idempotency_key: intent.key })
      if (receipt.status === 'found' && receipt.resource.operation === 'tasks.continue' &&
          receipt.resource.task_id === intent.taskId) {
        return { found: true, result: { task_id: receipt.resource.task_id } }
      }
      return { found: false }
    },
    send: (intent, metadata) => client.continueTask(intent.input, metadata).then(receipt => ({ task_id: receipt.task_id })),
    describeFailure: failure => ({
      rejected: '续聊未受理。' + failure.message,
      uncertain: failure.message,
    }),
    onAccepted: (taskId, intent) => {
      setDrafts(current => ({
        ...current,
        [taskId]: clearSentContinueDraft(current[taskId] ?? emptyContinueDraft, intent.revision),
      }))
      onAccepted(taskId)
    },
  })

  function edit(taskId: string, patch: Partial<Omit<ContinueDraft, 'revision'>>) {
    setDrafts(current => {
      const previous = current[taskId] ?? emptyContinueDraft
      return { ...current, [taskId]: { ...previous, ...patch, revision: previous.revision + 1 } }
    })
  }

  const submissions: Partial<Record<string, ContinueSubmissionState>> = {}
  for (const [taskId, state] of flow.entries()) {
    const presented = present(state)
    if (presented) submissions[taskId] = presented
  }

  return {
    drafts, submissions, edit,
    submit(task: Pick<TaskView, 'task_id' | 'session_id' | 'turn_id'>,
      pending?: { pending_changeset_id: string; pending_changeset_revision: number }) {
      const draft = drafts[task.task_id] ?? emptyContinueDraft
      const prepared = prepareContinuation(task, draft)
      if (!prepared.input) return
      const input = pending ? { ...prepared.input, ...pending } : prepared.input
      void flow.execute(task.task_id, {
        operation: 'tasks.continue', key: crypto.randomUUID(), requestId: crypto.randomUUID(),
        taskId: task.task_id, input, revision: draft.revision,
      })
    },
    reconcile(taskId: string) { void flow.reconcile(taskId) },
  }
}

export type ContinueSubmission = ReturnType<typeof useContinueSubmission>
