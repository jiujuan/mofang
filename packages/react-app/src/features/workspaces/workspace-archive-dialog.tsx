// Archive/restore confirmation modal: explains the lifecycle impact and runs the idempotent workspace command
// through the shared command flow, including revision-conflict refresh and lost-reply reconciliation.
import { useId, useRef, useState } from 'react'
import { archiveWorkspaceOperation, restoreWorkspaceOperation } from '@mofang/contracts/public'
import type { Workspace } from '@mofang/contracts/public'
import { useCommandFlow } from '../../hooks/use-command-flow.js'
import { formatApiError } from '../../lib/command-error.js'
import { usePlatformClient } from '../../state/platform-context.js'
import type { CommandIntent } from '../../state/command-flow.js'
import { Button } from '../../ui/button.js'
import { Modal } from '../../ui/modal.js'

export type WorkspaceArchiveAction = 'archive' | 'restore'

export interface WorkspaceArchiveTarget {
  action: WorkspaceArchiveAction
  workspace: Workspace
}

type WorkspaceArchiveIntent = CommandIntent & {
  operation: typeof archiveWorkspaceOperation.name | typeof restoreWorkspaceOperation.name
  workspaceId: string
  expectedRevision: number
  action: WorkspaceArchiveAction
}

const pendingNotice = '操作结果待确认。请核对原请求。'
const conflictNotice = '工作空间状态已更新，请刷新后重试。'

interface WorkspaceArchiveDialogProps {
  target: WorkspaceArchiveTarget
  refresh(): Promise<Workspace[]>
  onClose(): void
  onSaved(workspace: Workspace): Promise<void> | void
}

export function WorkspaceArchiveDialog({ target, refresh, onClose, onSaved }: WorkspaceArchiveDialogProps) {
  const client = usePlatformClient()
  const titleId = useId()
  const [current, setCurrent] = useState(target.workspace)
  const [notice, setNotice] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const inFlight = useRef(false)
  const archiving = target.action === 'archive'
  const flow = useCommandFlow<WorkspaceArchiveIntent, Workspace>('workspaces:archive-pending', {
    lookup: async intent => {
      const receipt = await client.lookupRequest({ operation: intent.operation, idempotency_key: intent.key })
      if (receipt.status === 'found' && receipt.resource.operation === intent.operation &&
          'workspace_id' in receipt.resource) {
        const workspaceId = receipt.resource.workspace_id
        const workspace = (await refresh()).find(item => item.workspace_id === workspaceId)
        if (!workspace) throw new Error('Workspace receipt could not be reconciled')
        return { found: true, result: workspace }
      }
      return { found: false }
    },
    send: (intent, metadata) => intent.operation === archiveWorkspaceOperation.name
      ? client.archiveWorkspace({ workspace_id: intent.workspaceId, expected_revision: intent.expectedRevision }, metadata)
      : client.restoreWorkspace({ workspace_id: intent.workspaceId, expected_revision: intent.expectedRevision }, metadata),
    describeFailure: failure => ({ rejected: failure.message, uncertain: failure.message }),
  }, { restoreMessage: pendingNotice })
  const state = flow.stateOf(current.workspace_id)
  const pending = state?.state === 'uncertain'
  const busy = state?.state === 'sending' || refreshing
  const displayedNotice = notice || (pending ? pendingNotice : '')

  async function confirm() {
    if (inFlight.current || busy) return
    inFlight.current = true
    setNotice('')
    try {
      const outcome = pending
        ? await flow.reconcile(current.workspace_id)
        : await flow.execute(current.workspace_id, {
            operation: archiving ? archiveWorkspaceOperation.name : restoreWorkspaceOperation.name,
            key: crypto.randomUUID(), requestId: crypto.randomUUID(),
            workspaceId: current.workspace_id, expectedRevision: current.revision, action: target.action,
          })
      if (!outcome || outcome.state === 'sending') return
      if (outcome.state === 'accepted') {
        if (!outcome.result) {
          setNotice(pendingNotice)
          return
        }
        await onSaved(outcome.result)
        return
      }
      if (outcome.state === 'uncertain') {
        setNotice(pendingNotice)
        return
      }
      if (outcome.error?.code === 'REVISION_CONFLICT' || outcome.error?.code === 'WORKSPACE_STATE_CONFLICT') {
        setNotice(conflictNotice)
        return
      }
      setNotice(formatApiError(outcome.error))
    } catch {
      setNotice(pendingNotice)
    } finally {
      inFlight.current = false
    }
  }

  async function reload() {
    if (refreshing) return
    setRefreshing(true)
    try {
      const latest = (await refresh()).find(item => item.workspace_id === current.workspace_id)
      if (!latest) {
        setNotice('无法访问此工作空间。')
        return
      }
      setCurrent(latest)
      setNotice('')
      flow.clear(current.workspace_id)
    } catch {
      setNotice('刷新失败。请重试。')
    } finally {
      setRefreshing(false)
    }
  }

  const conflict = displayedNotice === conflictNotice

  return (
    <Modal labelId={titleId} className="workspace-editor" onClose={() => { if (!inFlight.current && !busy) onClose() }}>
      <div className="space-y-4">
        <h2 id={titleId} className="text-base font-semibold">{archiving ? '归档工作空间' : '恢复工作空间'}</h2>
        <p tabIndex={-1} data-initial-focus className="text-sm text-muted-foreground outline-none wrap-anywhere">
          {archiving
            ? `归档「${current.name}」后禁止新建任务与续聊提交新轮；运行中任务继续完成，排队中任务取消；历史事件、交付物与有效期内文件仍可查看。`
            : `恢复「${current.name}」后可重新新建任务与续聊，历史保持不变。`}
        </p>
        {displayedNotice && <p role="alert" className="text-xs text-muted-foreground wrap-anywhere">{displayedNotice}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={onClose} disabled={busy}>取消</Button>
          {conflict
            ? <Button type="button" disabled={busy} onClick={() => void reload()}>刷新空间</Button>
            : pending
              ? <Button type="button" disabled={busy} onClick={() => void confirm()}>核对并重试原请求</Button>
              : (
                  <Button
                    type="button"
                    disabled={busy}
                    className={archiving
                      ? 'border-danger bg-danger text-white hover:bg-danger/90'
                      : 'border-primary bg-primary text-primary-foreground hover:bg-primary-hover'}
                    onClick={() => void confirm()}
                  >
                    {busy ? '正在提交…' : archiving ? '确认归档' : '确认恢复'}
                  </Button>
                )}
        </div>
      </div>
    </Modal>
  )
}
