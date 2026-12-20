// Workspace create/rename modal: validation, revision conflict recovery and the shared command flow for
// idempotent workspace commands with lost-reply reconciliation.
import { useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createWorkspaceOperation, renameWorkspaceOperation } from '@mofang/contracts/public'
import type { Workspace } from '@mofang/contracts/public'
import { useCommandFlow } from '../../hooks/use-command-flow.js'
import { formatApiError } from '../../lib/command-error.js'
import type { CommandIntent } from '../../state/command-flow.js'
import { usePlatformClient } from '../../state/platform-context.js'
import { Button } from '../../ui/button.js'
import { Modal } from '../../ui/modal.js'

export type WorkspaceEdit = { kind: 'create' } | { kind: 'rename', workspace: Workspace }

type WorkspaceIntent = CommandIntent & (
  | { operation: typeof createWorkspaceOperation.name; name: string }
  | { operation: typeof renameWorkspaceOperation.name; name: string; workspaceId: string; expectedRevision: number }
)

const pendingNotice = '保存结果待确认。请核对原请求。'
const conflictNotice = '工作空间名称已更新。请刷新后核对当前名称，再保存。'

interface WorkspaceEditorProps {
  edit: WorkspaceEdit
  refresh(): Promise<Workspace[]>
  onClose(): void
  onSaved(workspace: Workspace, created: boolean): Promise<void>
}

export function WorkspaceEditor({ edit, refresh, onClose, onSaved }: WorkspaceEditorProps) {
  const client = usePlatformClient()
  const created = edit.kind === 'create'
  const title = created ? '新建工作空间' : '重命名工作空间'
  const titleId = useId()
  const nameId = useId()
  const feedbackId = useId()
  const [original, setOriginal] = useState(edit.kind === 'rename' ? edit.workspace : null)
  const [name, setName] = useState(original?.name ?? '')
  const [notice, setNotice] = useState('')
  const [conflict, setConflict] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const inFlight = useRef(false)
  const resource = original?.workspace_id ?? 'create'
  const flow = useCommandFlow<WorkspaceIntent, Workspace>('workspaces:editor-pending', {
    lookup: async intent => {
      const receipt = await client.lookupRequest({ operation: intent.operation, idempotency_key: intent.key })
      if (receipt.status === 'found' && 'workspace_id' in receipt.resource) {
        const workspaceId = receipt.resource.workspace_id
        const workspace = (await refresh()).find(item => item.workspace_id === workspaceId)
        if (!workspace) throw new Error('Workspace receipt could not be reconciled')
        return { found: true, result: workspace }
      }
      return { found: false }
    },
    send: (intent, metadata) => intent.operation === renameWorkspaceOperation.name
      ? client.renameWorkspace({
          workspace_id: intent.workspaceId, expected_revision: intent.expectedRevision, name: intent.name,
        }, metadata)
      : client.createWorkspace({ name: intent.name }, metadata),
    describeFailure: failure => ({ rejected: failure.message, uncertain: failure.message }),
  }, { restoreMessage: pendingNotice })
  const state = flow.stateOf(resource)
  const pending = state?.state === 'uncertain'
  const busy = state?.state === 'sending' || refreshing
  const validated = createWorkspaceOperation.input.safeParse({ name })
  const unchanged = validated.success && validated.data.name === original?.name

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || busy || conflict || unchanged || !validated.success) return
    inFlight.current = true
    setNotice('')
    try {
      const outcome = pending
        ? await flow.reconcile(resource)
        : await flow.execute(resource, original
            ? {
                operation: renameWorkspaceOperation.name, key: crypto.randomUUID(), requestId: crypto.randomUUID(),
                name: validated.data.name, workspaceId: original.workspace_id, expectedRevision: original.revision,
              }
            : {
                operation: createWorkspaceOperation.name, key: crypto.randomUUID(), requestId: crypto.randomUUID(),
                name: validated.data.name,
              })
      if (!outcome || outcome.state === 'sending') return
      if (outcome.state === 'accepted') {
        if (!outcome.result) {
          setNotice(pendingNotice)
          return
        }
        try {
          await onSaved(outcome.result, created)
        } catch {
          setNotice(pendingNotice)
        }
        return
      }
      if (outcome.state === 'uncertain') {
        setNotice(pendingNotice)
        return
      }
      if (outcome.error?.code === 'REVISION_CONFLICT') {
        setConflict(true)
        setNotice(conflictNotice)
        return
      }
      setNotice(formatApiError(outcome.error))
    } finally {
      inFlight.current = false
    }
  }

  async function refreshName() {
    if (!original || refreshing) return
    setRefreshing(true)
    try {
      const latest = (await refresh()).find(item => item.workspace_id === original.workspace_id)
      if (!latest) {
        setNotice('无法访问此工作空间。')
        return
      }
      setOriginal(latest)
      setConflict(false)
      setNotice('')
      flow.clear(resource)
    } catch {
      setNotice('刷新失败。请重试。')
    } finally {
      setRefreshing(false)
    }
  }

  const validation = !validated.success && name.length > 0
    ? '请输入 1 至 64 个字符的名称，避免使用控制字符。'
    : ''
  const displayedNotice = notice || (pending ? pendingNotice : '')

  return (
    <Modal labelId={titleId} className="workspace-editor" onClose={() => { if (!inFlight.current && !busy) onClose() }}>
      <form className="space-y-4" onSubmit={event => void save(event)}>
        <h2 id={titleId} className="text-base font-semibold">{title}</h2>
        <div className="space-y-1.5">
          <label htmlFor={nameId} className="block text-sm font-medium">名称</label>
          <input
            id={nameId}
            data-initial-focus
            autoComplete="off"
            className="block w-full rounded-lg border border-border px-3 py-2 text-sm outline-none focus-visible:outline-2 focus-visible:outline-primary"
            value={name}
            readOnly={busy || pending}
            aria-describedby={feedbackId}
            aria-invalid={!!validation}
            onChange={event => setName(event.target.value)}
          />
          <div id={feedbackId} className="space-y-1 text-xs text-muted-foreground wrap-anywhere">
            {original && <p>当前名称 {original.name}</p>}
            {validation && <p>{validation}</p>}
            {displayedNotice && <p role="alert">{displayedNotice}</p>}
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={onClose} disabled={busy}>取消</Button>
          {conflict
            ? <Button type="button" disabled={busy} onClick={() => void refreshName()}>刷新空间</Button>
            : <Button
                type="submit"
                disabled={busy || unchanged || !validated.success}
                className="border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
              >
                {busy ? '正在保存…' : pending ? '核对并重试' : created ? '新建' : '保存'}
              </Button>}
        </div>
      </form>
    </Modal>
  )
}
