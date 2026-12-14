import { useRef, useState } from 'react'
import type { PlatformClient } from '@mofang/client'
import { apiErrorSchema } from '@mofang/contracts/public'
import type { SubmitTaskInput } from '@mofang/contracts/public'
import { clearRejectedModel, clearSentDraft, emptyDraft } from './task-intent.js'
import type { TaskDraft } from './task-intent.js'

interface Intent { input: SubmitTaskInput; key: string; revision: number; navigation: number }
type Submission =
  | { state: 'sending' }
  | { state: 'uncertain'; intent: Intent; message: string }
  | { state: 'error'; message: string }

export function useTaskSubmission(client: PlatformClient, onAccepted: (workspace: string, task: string, navigation: number) => void, refreshCatalog: () => void) {
  const [drafts, setDrafts] = useState<Partial<Record<string, TaskDraft>>>({})
  const [submissions, setSubmissions] = useState<Partial<Record<string, Submission>>>({})
  const inFlight = useRef(new Set<string>())

  function edit(workspace: string, patch: Partial<Omit<TaskDraft, 'revision'>>) {
    setDrafts(current => {
      const previous = current[workspace] ?? emptyDraft
      return { ...current, [workspace]: { ...previous, ...patch, revision: previous.revision + 1 } }
    })
  }

  async function send(intent: Intent, verifyFirst: boolean) {
    const workspace = intent.input.workspace_id
    if (inFlight.current.has(workspace)) return
    inFlight.current.add(workspace)
    const update = (submission: Submission | undefined) => setSubmissions(current => ({ ...current, [workspace]: submission }))
    update({ state: 'sending' })
    let checking = verifyFirst
    try {
      let task: string | undefined
      if (checking) {
        const receipt = await client.lookupRequest({ operation: 'tasks.submit', idempotency_key: intent.key })
        if (receipt.status === 'found' && receipt.resource.operation === 'tasks.submit') task = receipt.resource.task_id
        checking = false
      }
      if (!task) {
        const receipt = await client.submitTask(intent.input, {
          request_id: crypto.randomUUID(), idempotency_key: intent.key,
        })
        task = receipt.task_id
      }
      setDrafts(current => ({ ...current, [workspace]: clearSentDraft(current[workspace] ?? emptyDraft, intent.revision) }))
      update(undefined)
      onAccepted(workspace, task, intent.navigation)
    } catch (error) {
      const parsed = apiErrorSchema.safeParse(error)
      const message = parsed.success ? parsed.data.message + ' 诊断编号 ' + parsed.data.diagnostic_id : '本机平台连接中断。'
      if (checking || !parsed.success || parsed.data.next_action === 'lookup_request') {
        update({ state: 'uncertain', intent, message })
      } else {
        update({ state: 'error', message: '任务未受理。' + message })
        if (['VERSION_CHANGED', 'INVALID_MODEL_BINDING'].includes(parsed.data.code)) {
          setDrafts(current => ({ ...current, [workspace]: clearRejectedModel(current[workspace] ?? emptyDraft, intent.input) }))
        }
        if (['VERSION_CHANGED', 'INVALID_MODEL_BINDING', 'MODEL_ACCESS_RESTRICTED'].includes(parsed.data.code)) refreshCatalog()
      }
    } finally {
      inFlight.current.delete(workspace)
    }
  }

  return {
    drafts, submissions, edit,
    submit: (input: SubmitTaskInput, revision: number, navigation: number) =>
      void send({ input, key: crypto.randomUUID(), revision, navigation }, false),
    reconcile: (workspace: string) => {
      const pending = submissions[workspace]
      if (pending?.state === 'uncertain') void send(pending.intent, true)
    },
  }
}
