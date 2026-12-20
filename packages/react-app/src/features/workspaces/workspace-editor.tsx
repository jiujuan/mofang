// Workspace create/rename modal: validation, revision conflict recovery, directory selection/trust
// confirmation and the shared command flow for idempotent workspace commands with lost-reply reconciliation.
import { useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createWorkspaceOperation, renameWorkspaceOperation } from '@mofang/contracts/public'
import type { DirectoryGrantView, OperationInput, Workspace } from '@mofang/contracts/public'
import { useCommandFlow } from '../../hooks/use-command-flow.js'
import { formatApiError, formatDirectoryError } from '../../lib/command-error.js'
import { cn } from '../../lib/utils.js'
import type { CommandIntent } from '../../state/command-flow.js'
import { useDirectoryHost, usePlatformClient } from '../../state/platform-context.js'
import { Button } from '../../ui/button.js'
import { Modal } from '../../ui/modal.js'
import { formatDirectoryGrantExpiry, isDirectoryGrantExpired } from './directory-grant.js'
import { WorkspaceDirectorySettings } from './workspace-directory-settings.js'
import { suggestWorkspaceName } from './workspace-name.js'

export type WorkspaceEdit = { kind: 'create' } | { kind: 'rename', workspace: Workspace }

type CreateWorkspaceInput = OperationInput<typeof createWorkspaceOperation>
type WorkspaceIntent = CommandIntent & (
  | {
    operation: typeof createWorkspaceOperation.name
    name: string
    directory?: CreateWorkspaceInput['directory']
  }
  | { operation: typeof renameWorkspaceOperation.name; name: string; workspaceId: string; expectedRevision: number }
)

const pendingNotice = '保存结果待确认。请核对原请求。'
const conflictNotice = '工作空间名称已更新。请刷新后核对当前名称，再保存。'

function isDirectoryErrorCode(code: string | undefined) {
  return !!code && (code.startsWith('DIRECTORY_') || code === 'WORKSPACE_CONFLICT')
}

interface WorkspaceEditorProps {
  edit: WorkspaceEdit
  refresh(): Promise<Workspace[]>
  existingNames?: readonly string[]
  onClose(): void
  onSaved(workspace: Workspace, created: boolean): Promise<void>
  /** Records a created workspace without closing, used while its selected directory awaits trust. */
  onAccepted?(workspace: Workspace, created: boolean): Promise<void>
}

export function WorkspaceEditor({ edit, refresh, existingNames = [], onClose, onSaved, onAccepted }: WorkspaceEditorProps) {
  const client = usePlatformClient()
  const directories = useDirectoryHost()
  const directoryEnabled = !!directories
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
  const [directoryMode, setDirectoryMode] = useState<'default' | 'selected'>('default')
  const [grant, setGrant] = useState<DirectoryGrantView>()
  const [autoFilledName, setAutoFilledName] = useState<string>()
  const [choosing, setChoosing] = useState(false)
  const [confirming, setConfirming] = useState<Workspace>()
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
      : client.createWorkspace({ name: intent.name, ...(intent.directory ? { directory: intent.directory } : {}) }, metadata),
    describeFailure: failure => ({ rejected: failure.message, uncertain: failure.message }),
  }, { restoreMessage: pendingNotice })
  const state = flow.stateOf(resource)
  const pending = state?.state === 'uncertain'
  const busy = state?.state === 'sending' || refreshing || choosing
  const validated = createWorkspaceOperation.input.shape.name.safeParse(name)
  const unchanged = !!original && validated.success && validated.data === original.name
  const selectedGrant = directoryMode === 'selected' ? grant : undefined
  const grantExpired = !!selectedGrant && isDirectoryGrantExpired(selectedGrant)
  const directoryReady = !directoryEnabled || (directoryMode === 'default' ? true : !!selectedGrant && !grantExpired)

  async function chooseCreateDirectory() {
    if (!directories || choosing || busy || pending) return
    setChoosing(true)
    setNotice('')
    try {
      const chosen = await directories.chooseDirectory({ purpose: 'create' })
      if (!chosen) return
      if (isDirectoryGrantExpired(chosen)) {
        setGrant(undefined)
        setNotice('目录授权已过期，请重新选择目录。')
        return
      }
      // Fill the workspace name from the directory only when the user has not typed or kept their own name.
      if (name.trim().length === 0 || name === autoFilledName) {
        const suggested = suggestWorkspaceName(chosen.display_name, existingNames)
        setName(suggested)
        setAutoFilledName(suggested)
      }
      setGrant(chosen)
      setDirectoryMode('selected')
    } catch (error) {
      setNotice(formatDirectoryError(error, '无法选择目录，请重试。'))
    } finally {
      setChoosing(false)
    }
  }

  function useDefaultDirectory() {
    if (busy || pending) return
    setDirectoryMode('default')
    setGrant(undefined)
    setNotice('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || busy || conflict || unchanged || !validated.success) return
    if (!pending && created && !directoryReady) {
      setNotice(directoryMode === 'selected' && grantExpired ? '目录授权已过期，请重新选择目录。' : '请选择本机目录。')
      return
    }
    inFlight.current = true
    setNotice('')
    try {
      const selection = !directoryEnabled
        ? undefined
        : directoryMode === 'default'
          ? { mode: 'default' as const }
          : selectedGrant ? { grant_id: selectedGrant.grant_id } : undefined
      const outcome = pending
        ? await flow.reconcile(resource)
        : await flow.execute(resource, original
            ? {
                operation: renameWorkspaceOperation.name, key: crypto.randomUUID(), requestId: crypto.randomUUID(),
                name: validated.data, workspaceId: original.workspace_id, expectedRevision: original.revision,
              }
            : {
                operation: createWorkspaceOperation.name, key: crypto.randomUUID(), requestId: crypto.randomUUID(),
                name: validated.data,
                ...(selection ? { directory: selection } : {}),
              })
      if (!outcome || outcome.state === 'sending') return
      if (outcome.state === 'accepted') {
        if (!outcome.result) {
          setNotice(pendingNotice)
          return
        }
        const saved = outcome.result
        const intentSelection = outcome.intent.operation === createWorkspaceOperation.name
          ? outcome.intent.directory : undefined
        const needsTrust = created && !!intentSelection && 'grant_id' in intentSelection &&
          saved.directory?.trust === 'untrusted'
        try {
          if (needsTrust && onAccepted) {
            await onAccepted(saved, true)
            setConfirming(saved)
            setGrant(undefined)
            setNotice('')
            return
          }
          await onSaved(saved, created)
        } catch {
          setNotice(pendingNotice)
        }
        return
      }
      if (outcome.state === 'uncertain') {
        setNotice(pendingNotice)
        return
      }
      if (outcome.error?.code === 'DIRECTORY_GRANT_INVALID') setGrant(undefined)
      if (outcome.error?.code === 'REVISION_CONFLICT') {
        setConflict(true)
        setNotice(conflictNotice)
        return
      }
      setNotice(isDirectoryErrorCode(outcome.error?.code)
        ? formatDirectoryError(outcome.error)
        : formatApiError(outcome.error))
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

  if (confirming) {
    return (
      <Modal key="confirm-directory" labelId={titleId} className="workspace-editor" onClose={onClose}>
        <div className="space-y-4">
          <h2 id={titleId} className="text-base font-semibold">确认目录信任</h2>
          <p tabIndex={-1} data-initial-focus className="text-sm text-muted-foreground outline-none">
            工作空间「{confirming.name}」已创建并绑定所选目录。确认信任后才能提交任务。
          </p>
          <WorkspaceDirectorySettings workspaceId={confirming.workspace_id} mode="confirm"
            onTrusted={onClose} onSkip={onClose} />
        </div>
      </Modal>
    )
  }

  const validation = !validated.success && name.length > 0
    ? '请输入 1 至 64 个字符的名称，避免使用控制字符。'
    : ''
  const directoryValidation = created && directoryEnabled && directoryMode === 'selected'
    ? grantExpired
      ? '目录授权已过期，请重新选择目录。'
      : !selectedGrant ? '请选择本机目录。' : ''
    : ''
  const displayedNotice = notice || (pending ? pendingNotice : '')

  return (
    <Modal key="workspace-form" labelId={titleId} className="workspace-editor" onClose={() => { if (!inFlight.current && !busy) onClose() }}>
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
            onChange={event => {
              setName(event.target.value)
              if (autoFilledName !== undefined && event.target.value !== autoFilledName) setAutoFilledName(undefined)
            }}
          />
          <div id={feedbackId} className="space-y-1 text-xs text-muted-foreground wrap-anywhere">
            {original && <p>当前名称 {original.name}</p>}
            {validation && <p>{validation}</p>}
            {displayedNotice && <p role="alert">{displayedNotice}</p>}
          </div>
        </div>
        {created && directoryEnabled && (
          <fieldset className="space-y-2" disabled={busy || pending}>
            <legend className="text-sm font-medium">工作空间目录</legend>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                data-directory-mode="default"
                aria-pressed={directoryMode === 'default'}
                onClick={useDefaultDirectory}
                className={cn('px-2 py-1 text-xs', directoryMode === 'default' && 'border-primary bg-primary text-primary-foreground hover:bg-primary-hover')}
              >
                使用默认目录
              </Button>
              <Button
                type="button"
                data-directory-mode="selected"
                aria-pressed={directoryMode === 'selected'}
                disabled={choosing}
                onClick={() => void chooseCreateDirectory()}
                className={cn('px-2 py-1 text-xs', directoryMode === 'selected' && 'border-primary bg-primary text-primary-foreground hover:bg-primary-hover')}
              >
                {choosing ? '正在打开…' : grant ? '重新选择目录' : '选择本机目录'}
              </Button>
            </div>
            {directoryMode === 'default' ? (
              <p className="text-xs text-muted-foreground">使用平台管理的默认目录，自动受信任。</p>
            ) : selectedGrant ? (
              <div data-directory-grant className="space-y-1 rounded-md bg-muted p-2 text-xs">
                <p>已选择目录：<span className="font-medium wrap-anywhere">{selectedGrant.display_name}</span></p>
                <p className="text-muted-foreground">
                  授权有效至 {formatDirectoryGrantExpiry(selectedGrant.expires_at)}；过期后需重新选择。
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">尚未选择目录，请从本机选择后创建并确认信任。</p>
            )}
            {directoryValidation && <p role="alert" className="text-xs text-muted-foreground">{directoryValidation}</p>}
            <p data-directory-warning className="text-xs text-muted-foreground">
              Mofang 会读取所选目录内容；回写时可能新增、覆盖或删除目录中的条目。
            </p>
          </fieldset>
        )}
        {!created && original && directoryEnabled && (
          <WorkspaceDirectorySettings workspaceId={original.workspace_id} />
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={onClose} disabled={busy}>取消</Button>
          {conflict
            ? <Button type="button" disabled={busy} onClick={() => void refreshName()}>刷新空间</Button>
            : <Button
                type="submit"
                disabled={busy || unchanged || !validated.success || (!pending && created && !directoryReady)}
                className="border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
              >
                {busy ? '正在保存…' : pending ? '核对并重试' : created ? '新建' : '保存'}
              </Button>}
        </div>
      </form>
    </Modal>
  )
}
