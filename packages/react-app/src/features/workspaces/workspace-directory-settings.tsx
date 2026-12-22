// Workspace directory settings: current binding revision, trust state, occupancy, rebind and revoke
// commands through the shared command flow with receipt reconciliation.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  bindDirectoryOperation, setIsolationPolicyOperation, trustDirectoryOperation,
  type DirectoryGrantView, type WorkspaceDirectoryState, type WorkspaceDirectoryStatus, type WorkspaceDirectoryTrust,
  type WorkspaceIsolationPolicy,
} from '@mofang/contracts/public'
import { useCommandFlow } from '../../hooks/use-command-flow.js'
import { describeDirectoryCommandFailure, formatDirectoryError } from '../../lib/command-error.js'
import {
  directoryKindLabels, directoryTrustLabels, directoryTrustNotice, isolationPolicyLabels, isolationPolicyNotices,
} from '../../lib/status-presentation.js'
import { cn } from '../../lib/utils.js'
import type { CommandIntent } from '../../state/command-flow.js'
import { queryKeys } from '../../state/query-keys.js'
import { useDirectoryHost, usePlatformClient } from '../../state/platform-context.js'
import { Button } from '../../ui/button.js'
import { formatDirectoryGrantExpiry, isDirectoryGrantExpired } from './directory-grant.js'

type DirectoryIntent = CommandIntent & (
  | {
    operation: typeof bindDirectoryOperation.name
    workspaceId: string
    expectedRevision: number
    grantId: string
  }
  | {
    operation: typeof trustDirectoryOperation.name
    workspaceId: string
    expectedRevision: number
    directoryId: string
    decision: 'trusted' | 'rejected' | 'revoked'
  }
  | {
    operation: typeof setIsolationPolicyOperation.name
    workspaceId: string
    expectedRevision: number
    isolationPolicy: WorkspaceIsolationPolicy
  }
)

interface WorkspaceDirectorySettingsProps {
  workspaceId: string
  mode?: 'settings' | 'confirm'
  initialFocus?: boolean
  onTrusted?(): void
  onSkip?(): void
}

function trustBadgeClass(trust: WorkspaceDirectoryTrust | 'pending') {
  if (trust === 'trusted') return 'bg-emerald-50 text-emerald-700'
  if (trust === 'untrusted' || trust === 'pending') return 'bg-blue-50 text-blue-700'
  return 'bg-red-50 text-red-700'
}

export function WorkspaceDirectorySettings({
  workspaceId, mode = 'settings', initialFocus = false, onTrusted, onSkip,
}: WorkspaceDirectorySettingsProps) {
  const client = usePlatformClient()
  const directories = useDirectoryHost()
  const cache = useQueryClient()
  const [choosing, setChoosing] = useState(false)
  const [pendingGrant, setPendingGrant] = useState<DirectoryGrantView>()
  const [notice, setNotice] = useState('')
  const statusKey = queryKeys.workspaceDirectory(workspaceId)
  const query = useQuery({
    queryKey: statusKey,
    enabled: !!directories,
    queryFn: () => client.directoryStatus({ workspace_id: workspaceId }),
    retry: false,
  })
  const flow = useCommandFlow<DirectoryIntent, WorkspaceDirectoryState>('workspaces:directory-pending', {
    lookup: async intent => {
      const receipt = await client.lookupRequest({ operation: intent.operation, idempotency_key: intent.key })
      if (receipt.status !== 'found' || receipt.resource.operation !== intent.operation ||
          !('workspace_id' in receipt.resource)) {
        return { found: false }
      }
      // A found receipt means the original command committed; read the current projection instead of resending.
      const status = await client.directoryStatus({ workspace_id: intent.workspaceId })
      if (status.pending_binding || !status.directory) return { found: false }
      return {
        found: true,
        result: { workspace_id: status.workspace_id, revision: status.directory.revision, directory: status.directory },
      }
    },
    send: (intent, metadata) => {
      if (intent.operation === bindDirectoryOperation.name) {
        return client.bindDirectory({
          workspace_id: intent.workspaceId, expected_revision: intent.expectedRevision, grant_id: intent.grantId,
        }, metadata)
      }
      if (intent.operation === setIsolationPolicyOperation.name) {
        return client.setIsolationPolicy({
          workspace_id: intent.workspaceId, expected_revision: intent.expectedRevision,
          isolation_policy: intent.isolationPolicy,
        }, metadata)
      }
      return client.trustDirectory({
        workspace_id: intent.workspaceId, directory_id: intent.directoryId,
        expected_revision: intent.expectedRevision, decision: intent.decision,
      }, metadata)
    },
    describeFailure: failure => describeDirectoryCommandFailure(failure),
    onAccepted: (_resource, intent, result) => {
      if (result) {
        cache.setQueryData<WorkspaceDirectoryStatus>(statusKey, previous => ({
          workspace_id: workspaceId, pending_binding: false, directory: result.directory,
          occupied_workspaces: previous?.occupied_workspaces ?? [],
        }))
      }
      void cache.invalidateQueries({ queryKey: statusKey })
      void cache.invalidateQueries({ queryKey: queryKeys.workspacesList, exact: true })
      if (intent.operation === bindDirectoryOperation.name) {
        setPendingGrant(undefined)
        setNotice('目录已绑定，请核对当前修订并确认信任。')
      } else if (intent.operation === setIsolationPolicyOperation.name) {
        setNotice(intent.isolationPolicy === 'serial'
          ? '已切换为串行：同一物理目录一次只执行一轮任务，后续任务排队等待；变更仍需确认后回写。'
          : '已切换为并行：同一工作空间最多同时执行两个任务。')
      } else if (intent.decision === 'revoked') {
        setNotice('已撤销信任。历史任务仍可查看，后续任务与回写需重新确认信任或选择目录。')
      } else if (intent.decision === 'trusted') {
        setNotice('目录已确认信任。')
        onTrusted?.()
      } else {
        setNotice('已拒绝信任，后续任务与回写会被阻止。')
      }
    },
  })
  const state = flow.stateOf(workspaceId)
  const pending = state?.state === 'uncertain'
  const sending = state?.state === 'sending'
  const busy = sending || choosing
  const locked = busy || pending
  const status = query.data
  const directory = status?.directory
  const revision = directory?.revision
  const pendingBinding = status?.pending_binding ?? false
  const stateMessage = state && (state.state === 'uncertain' || state.state === 'error') ? state.message : ''
  const message = notice || stateMessage

  async function choose() {
    if (!directories || locked) return
    setChoosing(true)
    setNotice('')
    try {
      const chosen = await directories.chooseDirectory({ purpose: 'bind', workspace_id: workspaceId })
      if (!chosen) return
      if (isDirectoryGrantExpired(chosen)) {
        setPendingGrant(undefined)
        setNotice('目录授权已过期，请重新选择目录。')
        return
      }
      setPendingGrant(chosen)
    } catch (error) {
      setNotice(formatDirectoryError(error, '无法选择目录，请重试。'))
    } finally {
      setChoosing(false)
    }
  }

  async function bind() {
    if (!pendingGrant || locked) return
    if (isDirectoryGrantExpired(pendingGrant)) {
      setPendingGrant(undefined)
      setNotice('目录授权已过期，请重新选择目录。')
      return
    }
    const expectedRevision = pendingBinding ? 0 : revision
    if (expectedRevision === undefined) {
      setNotice('目录状态尚未读取，请稍后重试。')
      return
    }
    setNotice('')
    const outcome = await flow.execute(workspaceId, {
      operation: bindDirectoryOperation.name, key: crypto.randomUUID(), requestId: crypto.randomUUID(),
      workspaceId, expectedRevision, grantId: pendingGrant.grant_id,
    })
    if (!outcome) return
    if (outcome.state === 'accepted') {
      setPendingGrant(undefined)
      return
    }
    if (outcome.state === 'error' && outcome.error?.code === 'DIRECTORY_GRANT_INVALID') setPendingGrant(undefined)
  }

  function trust(decision: 'trusted' | 'revoked' | 'rejected') {
    if (!directory || revision === undefined || locked || pendingGrant) return
    setNotice('')
    void flow.execute(workspaceId, {
      operation: trustDirectoryOperation.name, key: crypto.randomUUID(), requestId: crypto.randomUUID(),
      workspaceId, expectedRevision: revision, directoryId: directory.directory_id, decision,
    })
  }

  function setPolicy(isolationPolicy: WorkspaceIsolationPolicy) {
    if (!directory || revision === undefined || locked || pendingGrant) return
    if (directory.isolation_policy === isolationPolicy) return
    setNotice('')
    void flow.execute(workspaceId, {
      operation: setIsolationPolicyOperation.name, key: crypto.randomUUID(), requestId: crypto.randomUUID(),
      workspaceId, expectedRevision: revision, isolationPolicy,
    })
  }

  if (!directories) {
    return <p className="text-xs text-muted-foreground">当前平台未启用目录能力，继续使用原有工作空间流程。</p>
  }

  const trustValue: WorkspaceDirectoryTrust | 'pending' = pendingBinding || !directory ? 'pending' : directory.trust

  return (
    <section aria-label="工作空间目录" data-directory-settings className="space-y-2 rounded-lg border border-border p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{mode === 'confirm' ? '确认目录信任' : '工作空间目录'}</h3>
        {status && (
          <span data-directory-trust={trustValue}
            className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', trustBadgeClass(trustValue))}>
            {trustValue === 'pending' ? '待绑定' : directoryTrustLabels[trustValue]}
          </span>
        )}
      </div>
      {query.isPending && <p role="status" className="text-muted-foreground">正在读取目录状态…</p>}
      {query.isError && (
        <div role="alert" className="space-y-1">
          <p className="wrap-anywhere">{formatDirectoryError(query.error, '无法读取目录状态，请重试。')}</p>
          <Button type="button" className="px-2 py-1 text-xs" onClick={() => void query.refetch()}>重试</Button>
        </div>
      )}
      {status && !query.isError && (
        <>
          {directory ? (
            <div className="space-y-1">
              <p data-directory-name className="font-medium wrap-anywhere">{directory.display_name}</p>
              <p className="text-muted-foreground">
                {directoryKindLabels[directory.kind]} · {isolationPolicyLabels[directory.isolation_policy]} · 修订 {directory.revision}
              </p>
              <p data-directory-guidance>{directoryTrustNotice(directory.trust)}</p>
            </div>
          ) : (
            <p data-directory-guidance>当前设备尚未绑定目录，请选择本机目录后确认信任。</p>
          )}
          {directory && (
            <div data-isolation-policy className="space-y-1 rounded-md bg-muted/50 p-2">
              <p className="font-medium">目录执行策略</p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="目录执行策略">
                {(['parallel', 'serial'] as const).map(policy => (
                  <Button type="button" key={policy} data-isolation-policy-option={policy}
                    aria-pressed={directory.isolation_policy === policy}
                    disabled={locked || pendingGrant !== undefined}
                    onClick={() => setPolicy(policy)}
                    className={cn('px-2 py-1 text-xs',
                      directory.isolation_policy === policy ? 'border-primary bg-primary text-primary-foreground hover:bg-primary-hover' : '')}>
                    {isolationPolicyLabels[policy]}
                  </Button>
                ))}
              </div>
              <p data-isolation-policy-notice className="text-muted-foreground">
                {isolationPolicyNotices[directory.isolation_policy]}
              </p>
            </div>
          )}
          <p data-directory-warning className="text-muted-foreground">
            Mofang 会读取此目录内容；回写时可能新增、覆盖或删除目录中的条目。
          </p>
          {!!status.occupied_workspaces.length && (
            <p data-directory-occupancy className="wrap-anywhere text-amber-700">
              该目录同时被以下工作空间使用：{status.occupied_workspaces.map(item => item.name).join('、')}。对目录的修改会在这些空间之间共享。
            </p>
          )}
          {pendingGrant && (
            <div data-directory-grant className="space-y-1 rounded-md bg-muted p-2">
              <p>已选择目录：<span className="font-medium wrap-anywhere">{pendingGrant.display_name}</span></p>
              <p className="text-muted-foreground">
                授权有效至 {formatDirectoryGrantExpiry(pendingGrant.expires_at)}；过期后需重新选择。
              </p>
              {directory && <p className="text-muted-foreground">绑定后将撤销当前目录的写入授权，并需要重新确认信任。</p>}
              <div className="flex flex-wrap gap-2 pt-1">
                <Button type="button" data-directory-bind disabled={locked} onClick={() => void bind()}
                  className="border-primary bg-primary px-2 py-1 text-xs text-primary-foreground hover:bg-primary-hover">
                  {sending ? '正在绑定…' : '绑定所选目录'}
                </Button>
                <Button type="button" disabled={locked} className="px-2 py-1 text-xs"
                  onClick={() => { setPendingGrant(undefined); setNotice('') }}>
                  取消选择
                </Button>
              </div>
            </div>
          )}
          {!pendingGrant && (
            <div className="flex flex-wrap items-center gap-2">
              {(!directory || directory.trust === 'untrusted') && (
                <Button type="button" data-directory-trust-action="trusted" disabled={locked || !directory}
                  {...(initialFocus && directory ? { 'data-initial-focus': '' } : {})}
                  onClick={() => trust('trusted')}
                  className="border-primary bg-primary px-2 py-1 text-xs text-primary-foreground hover:bg-primary-hover">
                  {sending ? '正在保存…' : '确认信任'}
                </Button>
              )}
              {(!directory || directory.trust !== 'trusted') && (
                <Button type="button" data-directory-choose disabled={locked} onClick={() => void choose()}
                  className="px-2 py-1 text-xs">
                  {choosing ? '正在打开…' : directory ? '重新选择目录' : '选择目录'}
                </Button>
              )}
              {directory?.trust === 'trusted' && (
                <>
                  <Button type="button" data-directory-choose disabled={locked} onClick={() => void choose()}
                    className="px-2 py-1 text-xs">
                    {choosing ? '正在打开…' : '重新选择目录'}
                  </Button>
                  <Button type="button" data-directory-trust-action="revoked" disabled={locked} onClick={() => trust('revoked')}
                    className="px-2 py-1 text-xs">
                    撤销信任
                  </Button>
                </>
              )}
              {directory && directory.trust !== 'trusted' && directory.trust !== 'untrusted' && (
                <span className="text-muted-foreground">目录恢复或替换后请重新选择并确认信任。</span>
              )}
            </div>
          )}
          {message && <p role={pending || state?.state === 'error' ? 'alert' : 'status'} className="wrap-anywhere">{message}</p>}
          {pending && (
            <Button type="button" disabled={sending} className="px-2 py-1 text-xs"
              onClick={() => void flow.reconcile(workspaceId)}>
              核对并重试
            </Button>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button type="button" disabled={locked} className="border-transparent bg-transparent px-2 py-1 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
              onClick={() => { setNotice(''); void query.refetch() }}>
              重新检测
            </Button>
            {mode === 'confirm' && onSkip && (
              <Button type="button" disabled={sending} className="px-2 py-1 text-xs" onClick={onSkip}>稍后确认</Button>
            )}
          </div>
        </>
      )}
      {mode === 'confirm' && query.isPending && onSkip && (
        <Button type="button" className="px-2 py-1 text-xs" onClick={onSkip}>稍后确认</Button>
      )}
    </section>
  )
}
