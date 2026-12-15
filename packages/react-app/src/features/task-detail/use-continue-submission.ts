// Continuation submission hook: per-task drafts, idempotent tasks.continue calls and lost-reply reconciliation.
import { useRef, useState } from 'react'
import type { PlatformClient } from '@mofang/client'
import { apiErrorSchema } from '@mofang/contracts/public'
import type { ContinueTaskInput, TaskView } from '@mofang/contracts/public'
import { clearSentContinueDraft, emptyContinueDraft, prepareContinuation } from '../task-create/task-intent.js'
import type { ContinueDraft } from '../task-create/task-intent.js'

interface ContinueIntent { taskId: string; input: ContinueTaskInput; key: string; revision: number }
export type ContinueSubmissionState =
  | { state: 'sending' }
  | { state: 'uncertain'; intent: ContinueIntent; message: string }
  | { state: 'error'; message: string }

export function useContinueSubmission(client: PlatformClient, onAccepted: (taskId: string) => void) {
  const [drafts, setDrafts] = useState<Partial<Record<string, ContinueDraft>>>({})
  const [submissions, setSubmissions] = useState<Partial<Record<string, ContinueSubmissionState>>>({})
  const inFlight = useRef(new Set<string>())

  function edit(taskId: string, patch: Partial<Omit<ContinueDraft, 'revision'>>) {
    setDrafts(current => {
      const previous = current[taskId] ?? emptyContinueDraft
      return { ...current, [taskId]: { ...previous, ...patch, revision: previous.revision + 1 } }
    })
  }

  async function send(intent: ContinueIntent, verifyFirst: boolean) {
    const taskId = intent.taskId
    if (inFlight.current.has(taskId)) return
    inFlight.current.add(taskId)
    const update = (submission: ContinueSubmissionState | undefined) =>
      setSubmissions(current => ({ ...current, [taskId]: submission }))
    update({ state: 'sending' })
    let checking = verifyFirst
    try {
      let acceptedTaskId: string | undefined
      if (checking) {
        const receipt = await client.lookupRequest({ operation: 'tasks.continue', idempotency_key: intent.key })
        if (receipt.status === 'found' && receipt.resource.operation === 'tasks.continue' && receipt.resource.task_id === taskId) {
          acceptedTaskId = taskId
        }
        checking = false
      }
      if (!acceptedTaskId) {
        const receipt = await client.continueTask(intent.input, {
          request_id: crypto.randomUUID(), idempotency_key: intent.key,
        })
        acceptedTaskId = receipt.task_id
      }
      setDrafts(current => ({
        ...current,
        [taskId]: clearSentContinueDraft(current[taskId] ?? emptyContinueDraft, intent.revision),
      }))
      update(undefined)
      onAccepted(acceptedTaskId)
    } catch (error) {
      const parsed = apiErrorSchema.safeParse(error)
      const message = parsed.success ? parsed.data.message + ' 诊断编号 ' + parsed.data.diagnostic_id : '本机平台连接中断。'
      if (checking || !parsed.success || parsed.data.next_action === 'lookup_request') {
        update({ state: 'uncertain', intent, message })
      } else {
        update({ state: 'error', message: '续聊未受理。' + message })
      }
    } finally {
      inFlight.current.delete(taskId)
    }
  }

  return {
    drafts, submissions, edit,
    submit(task: Pick<TaskView, 'task_id' | 'session_id' | 'turn_id'>) {
      const draft = drafts[task.task_id] ?? emptyContinueDraft
      const prepared = prepareContinuation(task, draft)
      if (!prepared.input) return
      void send({ taskId: task.task_id, input: prepared.input, key: crypto.randomUUID(), revision: draft.revision }, false)
    },
    reconcile(taskId: string) {
      const pending = submissions[taskId]
      if (pending?.state === 'uncertain') void send(pending.intent, true)
    },
  }
}

export type ContinueSubmission = ReturnType<typeof useContinueSubmission>
