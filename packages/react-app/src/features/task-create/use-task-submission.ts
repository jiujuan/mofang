// New-task submission hook: per-workspace drafts plus the shared command flow for idempotent tasks.submit and
// lost-reply reconciliation.
import { submitTaskOperation, type SubmitTaskInput } from '@mofang/contracts/public'
import { useCommandFlow } from '../../hooks/use-command-flow.js'
import type { CommandIntent, CommandState } from '../../state/command-flow.js'
import { usePlatformClient } from '../../state/platform-context.js'
import { useSessionState } from '../../state/session-store.js'
import { clearRejectedModel, clearSentDraft, emptyDraft } from './task-intent.js'
import type { TaskDraft } from './task-intent.js'

interface SubmitIntent extends CommandIntent {
  input: SubmitTaskInput
  revision: number
  navigation: number
}

type Submission =
  | { state: 'sending' }
  | { state: 'uncertain'; intent: SubmitIntent; message: string }
  | { state: 'error'; message: string }

function present(state: CommandState<SubmitIntent, { task_id: string }> | undefined): Submission | undefined {
  if (!state) return undefined
  if (state.state === 'sending') return { state: 'sending' }
  if (state.state === 'accepted') return undefined
  if (state.state === 'uncertain') return { state: 'uncertain', intent: state.intent, message: state.message }
  return { state: 'error', message: state.message }
}

export function useTaskSubmission(onAccepted: (workspace: string, task: string, navigation: number) => void, refreshCatalog: () => void) {
  const client = usePlatformClient()
  const [drafts, setDrafts] = useSessionState<Partial<Record<string, TaskDraft>>>('task-create:drafts', {})
  const flow = useCommandFlow<SubmitIntent, { task_id: string }>('task-create:submit-pending', {
    lookup: async intent => {
      const receipt = await client.lookupRequest({
        operation: submitTaskOperation.name, idempotency_key: intent.key,
      })
      if (receipt.status === 'found' && receipt.resource.operation === submitTaskOperation.name) {
        return { found: true, result: { task_id: receipt.resource.task_id } }
      }
      return { found: false }
    },
    send: (intent, metadata) => client.submitTask(intent.input, metadata).then(receipt => ({ task_id: receipt.task_id })),
    describeFailure: failure => ({
      rejected: '任务未受理。' + failure.message,
      uncertain: failure.message,
    }),
    onAccepted: (workspace, intent, result) => {
      if (!result) return
      setDrafts(current => ({
        ...current,
        [workspace]: clearSentDraft(current[workspace] ?? emptyDraft, intent.revision),
      }))
      onAccepted(workspace, result.task_id, intent.navigation)
    },
  })

  function edit(workspace: string, patch: Partial<Omit<TaskDraft, 'revision'>>) {
    setDrafts(current => {
      const previous = current[workspace] ?? emptyDraft
      return { ...current, [workspace]: { ...previous, ...patch, revision: previous.revision + 1 } }
    })
  }

  function handleRejected(intent: SubmitIntent, outcome: CommandState<SubmitIntent, { task_id: string }>) {
    if (outcome.state !== 'error') return
    const workspace = intent.input.workspace_id
    const code = outcome.error?.code
    if (code && ['VERSION_CHANGED', 'INVALID_MODEL_BINDING'].includes(code)) {
      setDrafts(current => ({
        ...current,
        [workspace]: clearRejectedModel(current[workspace] ?? emptyDraft, intent.input),
      }))
    }
    if (code && ['VERSION_CHANGED', 'INVALID_MODEL_BINDING', 'MODEL_ACCESS_RESTRICTED'].includes(code)) refreshCatalog()
  }

  const submissions: Partial<Record<string, Submission>> = {}
  for (const [workspace, state] of flow.entries()) {
    const presented = present(state)
    if (presented) submissions[workspace] = presented
  }

  return {
    drafts, submissions, edit,
    submit: (input: SubmitTaskInput, revision: number, navigation: number) => {
      const intent: SubmitIntent = {
        operation: submitTaskOperation.name, key: crypto.randomUUID(), requestId: crypto.randomUUID(),
        input, revision, navigation,
      }
      void flow.execute(intent.input.workspace_id, intent).then(outcome => {
        if (outcome) handleRejected(intent, outcome)
      })
    },
    reconcile: (workspace: string) => {
      void flow.reconcile(workspace).then(outcome => {
        if (outcome) handleRejected(outcome.intent, outcome)
      })
    },
  }
}
