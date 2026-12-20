// Task-detail card for per-turn file changes: preview with conflict decisions, confirmed apply, discard
// and recovery close. Every command goes through the shared idempotent command flow with receipt lookup.
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  closeWorkspaceChangesRecoveryOperation, resolveWorkspaceChangesOperation,
  type WorkspaceChangePreview, type WorkspaceChangesResolution,
} from '@mofang/contracts/public'
import { useCommandFlow } from '../../hooks/use-command-flow.js'
import { describeDirectoryCommandFailure, formatApiError } from '../../lib/command-error.js'
import { workspaceChangeActionLabels, workspaceChangesStatusLabels } from '../../lib/status-presentation.js'
import type { CommandIntent } from '../../state/command-flow.js'
import { queryKeys } from '../../state/query-keys.js'
import { usePlatformClient } from '../../state/platform-context.js'
import { Button } from '../../ui/button.js'

type ConflictChoice = 'overwrite' | 'keep_both' | 'skip'

type ChangesIntent = CommandIntent & (
  | {
    operation: typeof resolveWorkspaceChangesOperation.name
    changesetId: string
    expectedRevision: number
    resolution: 'apply' | 'discard'
    previewDigest?: string
    conflicts?: { path: string; choice: ConflictChoice }[]
  }
  | {
    operation: typeof closeWorkspaceChangesRecoveryOperation.name
    changesetId: string
    operationId: string
    expectedRevision: number
  }
)

export function WorkspaceChangesPanel({ executionId }: { executionId: string }) {
  const client = usePlatformClient()
  const cache = useQueryClient()
  const [previewRequested, setPreviewRequested] = useState(false)
  const [preview, setPreview] = useState<WorkspaceChangePreview>()
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({})
  const query = useQuery({
    queryKey: queryKeys.tasks.workspaceChanges(executionId),
    queryFn: () => client.workspaceChanges({ execution_id: executionId }),
    retry: false,
  })
  const changeset = query.data?.changeset
  const choicesJson = useMemo(() => JSON.stringify(changeset?.conflicts.map(conflict => ({
    path: conflict.path, choice: choices[conflict.path] ?? 'overwrite',
  })) ?? []), [changeset, choices])
  const previewQuery = useQuery({
    queryKey: queryKeys.tasks.workspaceChangePreview(changeset?.changeset_id, choicesJson),
    enabled: previewRequested && !!changeset && ['pending', 'conflicted'].includes(changeset.status),
    queryFn: () => client.previewWorkspaceChanges({
      changeset_id: changeset!.changeset_id,
      expected_revision: changeset!.revision,
      ...(JSON.parse(choicesJson).length ? { conflicts: JSON.parse(choicesJson) } : {}),
    }),
    retry: false,
  })
  const visibleConflicts = previewQuery.data?.conflicts ?? changeset?.conflicts ?? []
  const resource = changeset?.changeset_id ?? executionId
  const flow = useCommandFlow<ChangesIntent, WorkspaceChangesResolution | undefined>('task-detail:changes-pending', {
    lookup: async intent => {
      const receipt = await client.lookupRequest({
        operation: intent.operation, idempotency_key: intent.key, changeset_id: intent.changesetId,
      })
      if (receipt.status !== 'found' || receipt.resource.operation !== intent.operation) return { found: false }
      return { found: true }
    },
    send: (intent, metadata) => {
      if (intent.operation === closeWorkspaceChangesRecoveryOperation.name) {
        return client.closeWorkspaceChangesRecovery({
          changeset_id: intent.changesetId, operation_id: intent.operationId,
          expected_revision: intent.expectedRevision,
        }, metadata)
      }
      return client.resolveWorkspaceChanges({
        changeset_id: intent.changesetId, expected_revision: intent.expectedRevision,
        resolution: intent.resolution,
        ...(intent.previewDigest ? { preview_digest: intent.previewDigest } : {}),
        ...(intent.conflicts?.length ? { conflicts: intent.conflicts } : {}),
      }, metadata)
    },
    describeFailure: failure => {
      const wording = failure.error?.code === 'WORKSPACE_CONFLICT'
        ? '目标文件与确认预览不一致，请刷新预览后重试。'
        : undefined
      const described = describeDirectoryCommandFailure(failure)
      return { rejected: wording ? formatApiError({ ...failure.error!, message: wording }) : described.rejected,
        uncertain: described.uncertain }
    },
    onAccepted: () => {
      setPreviewRequested(false)
      setPreview(undefined)
      void cache.invalidateQueries({ queryKey: queryKeys.tasks.workspaceChanges(executionId) })
    },
  })
  const state = flow.stateOf(resource)
  const busy = state?.state === 'sending'
  const uncertain = state?.state === 'uncertain'
  const message = state && (state.state === 'error' || state.state === 'uncertain') ? state.message : undefined

  function choose(path: string, choice: ConflictChoice) {
    setChoices(current => ({ ...current, [path]: choice }))
    setPreview(undefined)
  }

  function run(intent: ChangesIntent) {
    void flow.execute(resource, intent)
  }

  if (query.isPending) {
    return <p role="status" className="text-muted-foreground">正在读取文件变更集…</p>
  }
  if (query.isError) {
    return (
      <div className="space-y-1" role="alert">
        <p>{formatApiError(query.error, '无法读取文件变更集。')}</p>
        <Button type="button" className="px-2 py-1 text-xs" onClick={() => void query.refetch()}>重试</Button>
      </div>
    )
  }
  if (!changeset) return null

  const showPreview = previewQuery.data ?? preview
  return (
    <section data-workspace-changes className="space-y-2 rounded-md border border-border p-2" aria-label="文件变更集">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">文件变更集</h4>
        <span data-changes-status className="rounded-full bg-muted px-2 py-0.5 text-[11px]">
          {workspaceChangesStatusLabels[changeset.status]}
        </span>
      </div>
      <p className="text-muted-foreground">
        新增 {changeset.summary.added} · 覆盖 {changeset.summary.modified} · 删除 {changeset.summary.deleted} · 修订 {changeset.revision}
      </p>
      {visibleConflicts.length > 0 && (
        <div className="space-y-1" data-changes-conflicts>
          <p role="status" className="text-amber-700">目标目录与预览不一致，请逐项选择处理方式后重新预览。</p>
          {visibleConflicts.map(conflict => (
            <label key={conflict.path} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 wrap-anywhere">{conflict.path}</span>
              <select aria-label={`${conflict.path} 冲突处理`} className="rounded border border-border bg-background px-1 py-0.5"
                value={choices[conflict.path] ?? 'overwrite'} onChange={event => choose(conflict.path, event.target.value as ConflictChoice)}>
                <option value="overwrite">覆盖</option>
                <option value="keep_both">保留两者</option>
                <option value="skip">跳过</option>
              </select>
            </label>
          ))}
        </div>
      )}
      {showPreview && (
        <ul data-changes-preview className="space-y-0.5 divide-y divide-border">
          {showPreview.items.map(item => (
            <li key={item.path} className="flex flex-wrap justify-between gap-2 py-1">
              <span className="min-w-0 flex-1 wrap-anywhere">{item.path}{item.target_path ? ` → ${item.target_path}` : ''}</span>
              <span className="text-muted-foreground">{workspaceChangeActionLabels[item.action] ?? item.action}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {changeset.can_apply && (
          <>
            <Button type="button" data-changes-preview-action className="px-2 py-1 text-xs" disabled={busy || uncertain}
              onClick={() => { setPreviewRequested(true); void previewQuery.refetch() }}>
              预览文件变更
            </Button>
            <Button type="button" data-changes-apply disabled={busy || uncertain || !showPreview}
              className="border-primary bg-primary px-2 py-1 text-xs text-primary-foreground hover:bg-primary-hover"
              onClick={() => run({
                operation: resolveWorkspaceChangesOperation.name, key: crypto.randomUUID(),
                requestId: crypto.randomUUID(), changesetId: changeset.changeset_id,
                expectedRevision: changeset.revision, resolution: 'apply',
                previewDigest: showPreview!.preview_digest,
                conflicts: visibleConflicts.map(conflict => ({
                  path: conflict.path, choice: choices[conflict.path] ?? 'overwrite',
                })),
              })}>
              确认回写
            </Button>
            <Button type="button" data-changes-discard disabled={busy || uncertain} className="px-2 py-1 text-xs"
              onClick={() => run({
                operation: resolveWorkspaceChangesOperation.name, key: crypto.randomUUID(),
                requestId: crypto.randomUUID(), changesetId: changeset.changeset_id,
                expectedRevision: changeset.revision, resolution: 'discard',
              })}>
              丢弃并重建
            </Button>
          </>
        )}
        {changeset.status === 'recovery_required' && changeset.operation_id && (
          <Button type="button" data-changes-close-recovery disabled={busy || uncertain} className="px-2 py-1 text-xs"
            onClick={() => run({
              operation: closeWorkspaceChangesRecoveryOperation.name, key: crypto.randomUUID(),
              requestId: crypto.randomUUID(), changesetId: changeset.changeset_id,
              operationId: changeset.operation_id!, expectedRevision: changeset.revision,
            })}>
            核对并结束恢复
          </Button>
        )}
        {showPreview && (
          <Button type="button" disabled={busy} className="px-2 py-1 text-xs"
            onClick={() => { setPreview(undefined); setPreviewRequested(false) }}>
            取消预览
          </Button>
        )}
      </div>
      {previewQuery.isError && <p role="alert">{formatApiError(previewQuery.error, '无法预览文件变更。')}</p>}
      {message && <p role={uncertain ? 'status' : 'alert'} className="wrap-anywhere">{message}</p>}
      {uncertain && (
        <Button type="button" disabled={busy} className="px-2 py-1 text-xs"
          onClick={() => void flow.reconcile(resource)}>核对并重试</Button>
      )}
    </section>
  )
}
