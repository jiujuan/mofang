import { useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { apiErrorSchema, createWorkspaceOperation, renameWorkspaceOperation } from '@mofang/contracts/public'
import type { Workspace } from '@mofang/contracts/public'
import type { PlatformClient } from '@mofang/client'
import { withDiagnostic } from '../../lib/command-error.js'
import { Button } from '../../ui/button.js'
import { Modal } from '../../ui/modal.js'

export type WorkspaceEdit = { kind: 'create' } | { kind: 'rename', workspace: Workspace }

interface WorkspaceEditorProps {
  edit: WorkspaceEdit
  client: PlatformClient
  refresh(): Promise<Workspace[]>
  onClose(): void
  onSaved(workspace: Workspace, created: boolean): Promise<void>
}

export function WorkspaceEditor({ edit, client, refresh, onClose, onSaved }: WorkspaceEditorProps) {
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
  const [receiptKey, setReceiptKey] = useState<string | null>(null)
  const inFlight = useRef(false)
  const validated = createWorkspaceOperation.input.safeParse({ name })
  const unchanged = validated.success && validated.data.name === original?.name
  const command = useMutation({
    retry: false,
    async mutationFn({ name, key, checkReceipt }: { name: string, key: string, checkReceipt: boolean }) {
      if (checkReceipt) {
        const receipt = await client.lookupRequest({
          operation: created ? createWorkspaceOperation.name : renameWorkspaceOperation.name, idempotency_key: key,
        })
        if (receipt.status === 'found' && 'workspace_id' in receipt.resource) {
          const id = receipt.resource.workspace_id
          const workspace = (await refresh()).find(item => item.workspace_id === id)
          if (!workspace) throw new Error('Workspace receipt could not be reconciled')
          return workspace
        }
        setReceiptKey(null)
      }
      const metadata = { request_id: crypto.randomUUID(), idempotency_key: key }
      if (!original) return client.createWorkspace({ name }, metadata)
      return client.renameWorkspace({ workspace_id: original.workspace_id, expected_revision: original.revision, name }, metadata)
    },
  })

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || conflict || unchanged || !validated.success) return
    inFlight.current = true
    setNotice('')
    const key = receiptKey ?? crypto.randomUUID()
    try {
      const saved = await command.mutateAsync({ name: validated.data.name, key, checkReceipt: receiptKey !== null })
      await onSaved(saved, created)
    } catch (error) {
      const parsed = apiErrorSchema.safeParse(error)
      if (parsed.success && parsed.data.code === 'REVISION_CONFLICT') {
        setReceiptKey(null)
        setConflict(true)
        setNotice('工作空间名称已更新。请刷新后核对当前名称，再保存。')
      } else if (parsed.success && !receiptKey && parsed.data.next_action !== 'lookup_request') {
        setNotice(withDiagnostic(parsed.data.message, parsed.data.diagnostic_id))
      } else {
        setReceiptKey(key)
        setNotice('保存结果待确认。请核对原请求。')
      }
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
    } catch {
      setNotice('刷新失败。请重试。')
    } finally {
      setRefreshing(false)
    }
  }

  const busy = command.isPending || refreshing
  const validation = !validated.success && name.length > 0
    ? '请输入 1 至 64 个字符的名称，避免使用控制字符。'
    : ''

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
            readOnly={busy || receiptKey !== null}
            aria-describedby={feedbackId}
            aria-invalid={!!validation}
            onChange={event => setName(event.target.value)}
          />
          <div id={feedbackId} className="space-y-1 text-xs text-muted-foreground wrap-anywhere">
            {original && <p>当前名称 {original.name}</p>}
            {validation && <p>{validation}</p>}
            {notice && <p role="alert">{notice}</p>}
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
                {busy ? '正在保存…' : receiptKey ? '核对并重试' : created ? '新建' : '保存'}
              </Button>}
        </div>
      </form>
    </Modal>
  )
}
