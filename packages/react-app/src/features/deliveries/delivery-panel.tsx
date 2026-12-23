// Right-panel delivery list: per-turn manifests, safe preview/download actions, provenance verification and retry.
import { useRef, useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Copy, Download, FileText, RotateCw, ShieldCheck } from 'lucide-react'
import type {
  ArtifactPreview, ArtifactProvenance, DeliveryTurn, TaskView,
} from '@mofang/contracts/public'
import { describeCommandError, diagnosticSuffix, parseApiError } from '../../lib/command-error.js'
import {
  deliveryStatusLabels, deliveryStatusTone, failurePhaseLabels, turnStatusLabel, turnStatusTone,
} from '../../lib/status-presentation.js'
import { useCommandFlow } from '../../hooks/use-command-flow.js'
import type { CommandIntent } from '../../state/command-flow.js'
import { queryKeys } from '../../state/query-keys.js'
import { invalidateTaskViews } from '../../state/task-cache.js'
import { useHostFiles, usePlatformClient } from '../../state/platform-context.js'
import { Button } from '../../ui/button.js'
import { Modal } from '../../ui/modal.js'
import { StatusLabel } from '../../components/status-label.js'
import { deliveryAttemptLabel, deliveryAttempts } from './delivery-attempts.js'
import { ArtifactPreviewContent } from './artifact-preview.js'
import { previewGateFor, previewKindLabel } from './preview-policy.js'
import { useTaskDeliveries } from './use-task-document.js'

function attemptStatus(status: DeliveryTurn['task_result'], executionState: DeliveryTurn['execution_state']) {
  return {
    label: turnStatusLabel({ status, execution_state: executionState }),
    tone: turnStatusTone({ status, execution_state: executionState }),
  }
}
type FileAction = 'preview' | 'copy' | 'save' | 'provenance'
type DeliveryItem = DeliveryTurn['items'][number]
type DeliveryArtifact = DeliveryItem['artifacts'][number]

interface RetryDeliveryIntent extends CommandIntent {
  taskId: string
  executionId: string
  itemId: string
  failedAttemptId: string
}

export function DeliveryPanel({ task }: { task: TaskView }) {
  const client = usePlatformClient()
  const files = useHostFiles()
  const cache = useQueryClient()
  const query = useTaskDeliveries(task.task_id)
  const [preview, setPreview] = useState<ArtifactPreview>()
  const [provenance, setProvenance] = useState<{ name: string; data: ArtifactProvenance }>()
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>()
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const retryFlow = useCommandFlow<RetryDeliveryIntent, { status: string }>('deliveries:retry-pending', {
    lookup: async intent => {
      const receipt = await client.lookupRequest({ operation: 'deliveries.retry', idempotency_key: intent.key })
      if (receipt.status === 'found' && receipt.resource.operation === 'deliveries.retry' &&
          receipt.resource.task_id === intent.taskId && receipt.resource.execution_id === intent.executionId &&
          receipt.resource.item_id === intent.itemId) {
        return { found: true, result: { status: receipt.resource.status } }
      }
      return { found: false }
    },
    send: (intent, metadata) => client.retryDelivery({
      execution_id: intent.executionId, item_id: intent.itemId, failed_attempt_id: intent.failedAttemptId,
    }, metadata),
    describeFailure: failure => ({
      rejected: '重新交付未受理。' + failure.message,
      uncertain: '重新交付待核对，可重试原请求。' + failure.message,
    }),
  }, { restoreMessage: '重新交付待核对，可重试原请求。' })
  const apiError = parseApiError(query.error)
  const revoked = !!apiError && ['SESSION_EXPIRED', 'RESOURCE_NOT_FOUND', 'ACCESS_DENIED'].includes(apiError.code)

  async function run(action: FileAction, artifact: DeliveryArtifact) {
    if (active.current) return
    active.current = true
    setBusy(true)
    setFeedback(undefined)
    try {
      const reference = { artifact_id: artifact.artifact_id }
      if (action === 'provenance') {
        setProvenance({ name: artifact.name, data: await client.artifactProvenance(reference) })
      } else if (action === 'preview') setPreview(await files.previewArtifact(reference))
      else if (action === 'copy') {
        await files.copyArtifact(reference)
        setFeedback({ message: '已复制成果。' })
      } else {
        const saved = await files.saveArtifactAs(reference)
        setFeedback({ message: { saved: '成果已另存。', cancelled: '已取消另存。', started: '已开始保存成果。' }[saved.status] })
      }
    } catch (cause) {
      const failure = describeCommandError(cause, { fallback: '无法连接本机平台。' })
      const title = { preview: '预览失败。', copy: '复制失败。', save: '另存失败。', provenance: '来源核验失败。' }[action]
      setFeedback({ message: title + failure.message, error: true })
      const code = failure.error?.code
      if (code && ['ARTIFACT_UNAVAILABLE', 'ACCESS_DENIED', 'RESOURCE_NOT_FOUND', 'SESSION_EXPIRED', 'ARTIFACT_TICKET_INVALID'].includes(code)) {
        // A revoked or expired grant stops showing restricted content and drops every cached preview body.
        if (action !== 'provenance') setPreview(undefined)
        cache.removeQueries({ queryKey: queryKeys.artifacts.previewPrefix })
        void query.refetch()
      }
    } finally {
      active.current = false
      setBusy(false)
    }
  }

  async function retry(executionId: string, item: DeliveryItem, key: string) {
    const current = retryFlow.stateOf(key)
    if (current?.state === 'sending') return
    const pending = current?.state === 'uncertain' ? current : undefined
    const failedAttemptId = pending?.intent.failedAttemptId ?? item.last_attempt_id
    if (!failedAttemptId) return
    setFeedback(undefined)
    const outcome = pending
      ? await retryFlow.reconcile(key)
      : await retryFlow.execute(key, {
          operation: 'deliveries.retry', key: crypto.randomUUID(), requestId: crypto.randomUUID(),
          taskId: task.task_id, executionId, itemId: item.item_id, failedAttemptId,
        })
    if (!outcome || outcome.state === 'sending') return
    if (outcome.state === 'accepted') {
      setFeedback({ message: `重新交付已提交（${outcome.result?.status ?? ''}）。` })
      await query.refetch()
      void invalidateTaskViews(cache, { taskId: task.task_id, workspaceId: task.workspace_id })
      return
    }
    setFeedback({ message: outcome.message, error: true })
    if (outcome.state === 'error') void query.refetch()
  }

  const turns = query.data?.turns ?? []

  function renderItem(executionId: string, item: DeliveryItem, keyPrefix: string) {
    const retryKey = `${keyPrefix}:${executionId}:${item.item_id}`
    const retryState = retryFlow.stateOf(retryKey)
    const sendingRetry = retryState?.state === 'sending'
    const pendingRetry = retryState?.state === 'uncertain'
    const canRetry = item.allowed_actions.includes('retry_delivery') && !!item.last_attempt_id
    return (
      <div key={item.item_id} data-delivery-item={item.key} className="space-y-2 border-t border-border pt-2 first:border-t-0 first:pt-0">
        <p className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold">{item.key}</span>
          <span className="rounded-full border border-border bg-muted px-1.5 py-0.5 text-[11px] font-medium">{item.required ? '必交' : '可选'}</span>
          <StatusLabel label={deliveryStatusLabels[item.status]} tone={deliveryStatusTone[item.status]} className="text-muted-foreground" />
          {item.reason_code && <span className="text-muted-foreground"> · {item.reason_code}</span>}
        </p>
        {item.artifacts.map(artifact => {
          const previewGate = previewGateFor(artifact)
          return (
            <div key={artifact.artifact_id} className="space-y-2 border-t border-border pt-2">
              <p className="font-semibold">{artifact.name}</p>
              <dl className="space-y-1 text-muted-foreground">
                <div><dt className="inline font-medium">大小 </dt><dd className="inline">{artifact.size_bytes.toLocaleString()} 字节</dd></div>
                <div><dt className="font-medium">SHA-256</dt><dd className="font-mono" data-artifact-sha={artifact.sha256}>{artifact.sha256}</dd></div>
                <div><dt className="font-medium">来源事件</dt><dd className="font-mono">{artifact.source_event_id}</dd></div>
                <div><dt className="font-medium">执行 ID</dt><dd className="font-mono">{artifact.execution_id}</dd></div>
                <div><dt className="font-medium">Agent 版本</dt><dd className="font-mono">{artifact.agent_version_id}</dd></div>
                <div><dt className="font-medium">可用性</dt><dd className="inline">{artifact.availability === 'available' ? '可用' : artifact.availability === 'expired' ? '已过期' : artifact.availability === 'quarantined' ? '已隔离' : '不可用'}{artifact.expires_at && ' · 有效至 ' + new Date(artifact.expires_at).toLocaleString()}</dd></div>
              </dl>
              <div className="flex flex-wrap gap-1.5">
                {artifact.availability === 'available' && item.status === 'verified' ? (
                  <>
                    <Button type="button" className="px-2 py-1 text-xs" disabled={busy || !previewGate.enabled}
                      title={previewGate.enabled ? undefined : previewGate.reason}
                      onClick={() => void run('preview', artifact)}>预览</Button>
                    {!previewGate.enabled && <span className="self-center text-muted-foreground" data-preview-disabled>{previewGate.reason}</span>}
                    <Button type="button" className="px-2 py-1 text-xs" disabled={busy} onClick={() => void run('copy', artifact)}>
                      <Copy size={13} aria-hidden />复制
                    </Button>
                    <Button type="button" className="px-2 py-1 text-xs" disabled={busy} onClick={() => void run('save', artifact)}>
                      <Download size={13} aria-hidden />另存
                    </Button>
                  </>
                ) : <p role="status" className="text-muted-foreground">成果文件当前不可用。</p>}
                <Button type="button" className="px-2 py-1 text-xs" disabled={busy} onClick={() => void run('provenance', artifact)}>
                  <ShieldCheck size={13} aria-hidden />核验来源
                </Button>
              </div>
            </div>
          )
        })}
        {canRetry && (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" className="px-2 py-1 text-xs" disabled={sendingRetry} onClick={() => void retry(executionId, item, retryKey)}>
              <RotateCw size={13} aria-hidden />{sendingRetry ? '正在重新交付…' : pendingRetry ? '核对并重试原请求' : '重新交付'}
            </Button>
            {pendingRetry && <span role="status" className="text-muted-foreground">上次重新交付回执未确认。</span>}
          </div>
        )}
      </div>
    )
  }

  return (
    <section className="space-y-2 rounded-lg border border-border p-3 text-xs wrap-anywhere" aria-labelledby="deliveries-title">
      <h3 id="deliveries-title" className="flex items-center gap-2 text-sm font-semibold"><FileText size={16} aria-hidden />交付物</h3>
      {query.isPending && <p role="status">正在读取交付清单…</p>}
      {query.isError && <div><p role="alert">无法读取交付清单。{apiError && diagnosticSuffix(apiError.diagnostic_id)}</p>
        <Button type="button" className="mt-1 px-2 py-1 text-xs" onClick={() => void query.refetch()}>刷新交付清单</Button></div>}
      {!revoked && turns.map(turn => (
        <details key={turn.turn_id} data-delivery-turn={turn.turn_no} aria-label={`第 ${turn.turn_no} 轮交付物`}
          className="group border-t border-border pt-2 first:border-t-0 first:pt-0">
          <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 font-semibold focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
            <span className="inline-flex items-center gap-1.5">
              <ChevronRight size={14} aria-hidden className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
              第 {turn.turn_no} 轮
            </span>
            <StatusLabel {...attemptStatus(turn.task_result, turn.execution_state)} className="text-muted-foreground" />
          </summary>
          <div className="mt-2 space-y-2">
            {deliveryAttempts(turn).map(attempt => (
              <section key={attempt.execution_id} data-delivery-attempt={attempt.attempt_no}
                data-execution-id={attempt.execution_id} aria-label={`第 ${turn.turn_no} 轮第 ${attempt.attempt_no} 次尝试交付物`}
                className="space-y-2 border-t border-border pt-2">
                <h5 className="flex flex-wrap items-center justify-between gap-2 font-medium">
                  <span>{deliveryAttemptLabel(attempt, attempt.execution_id === turn.execution_id)}</span>
                  <StatusLabel {...attemptStatus(attempt.task_result, attempt.execution_state)} className="text-muted-foreground" />
                </h5>
                {attempt.failure_phase && <p className="text-muted-foreground">失败阶段：{failurePhaseLabels[attempt.failure_phase]}</p>}
                {attempt.items.length > 0
                  ? attempt.items.map(item => renderItem(attempt.execution_id, item, turn.turn_id))
                  : <p className="text-muted-foreground">本次尝试暂无交付项。</p>}
              </section>
            ))}
          </div>
        </details>
      ))}
      {!revoked && !turns.length && query.data?.items.map(item => (
        <div key={item.item_id} className="space-y-2">
          <p className="text-muted-foreground">
            <StatusLabel label={deliveryStatusLabels[item.status]} tone={deliveryStatusTone[item.status]} />
            {item.reason_code && ' · ' + item.reason_code}
          </p>
          {item.artifacts.map(artifact => (
            <div key={artifact.artifact_id} className="space-y-2 border-t border-border pt-2">
              <p className="font-semibold">{artifact.name}</p>
              <dl className="space-y-1 text-muted-foreground">
                <div><dt className="inline font-medium">大小 </dt><dd className="inline">{artifact.size_bytes.toLocaleString()} 字节</dd></div>
                <div><dt className="font-medium">SHA-256</dt><dd className="font-mono" data-artifact-sha={artifact.sha256}>{artifact.sha256}</dd></div>
              </dl>
              {artifact.availability === 'available' && item.status === 'verified' && (
                <Button type="button" className="px-2 py-1 text-xs" disabled={busy} onClick={() => void run('provenance', artifact)}>
                  <ShieldCheck size={13} aria-hidden />核验来源
                </Button>
              )}
            </div>
          ))}
        </div>
      ))}
      {!revoked && query.isSuccess && !turns.length && !query.data.items.length && <p>暂无交付物。</p>}
      {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      {!revoked && preview && (
        <Modal labelId="artifact-preview-title" className="workspace-editor artifact-preview" onClose={() => setPreview(undefined)}>
          <div className="flex items-center justify-between gap-3">
            <h2 id="artifact-preview-title" className="text-base font-semibold wrap-anywhere">{preview.name}</h2>
            <Button type="button" data-initial-focus onClick={() => setPreview(undefined)}>关闭预览</Button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground" data-preview-meta>
            {previewKindLabel(preview.kind)} · {preview.size_bytes.toLocaleString()} 字节 · 已核验
          </p>
          <div className="mt-3">
            <ArtifactPreviewContent preview={preview} />
          </div>
        </Modal>
      )}
      {!revoked && provenance && (
        <Modal labelId="artifact-provenance-title" className="workspace-editor artifact-preview" onClose={() => setProvenance(undefined)}>
          <div className="flex items-center justify-between gap-3">
            <h2 id="artifact-provenance-title" className="text-base font-semibold wrap-anywhere">来源核验 · {provenance.name}</h2>
            <Button type="button" data-initial-focus onClick={() => setProvenance(undefined)}>关闭来源</Button>
          </div>
          <dl className="mt-3 max-h-[65dvh] space-y-1 overflow-auto text-xs wrap-anywhere">
            <div><dt className="inline font-medium">任务 </dt><dd className="inline font-mono">{provenance.data.task_id}</dd></div>
            <div><dt className="inline font-medium">会话 </dt><dd className="inline font-mono">{provenance.data.session_id}</dd></div>
            <div><dt className="inline font-medium">轮次 </dt><dd className="inline">第 {provenance.data.turn_no} 轮</dd></div>
            <div><dt className="inline font-medium">执行 </dt><dd className="inline font-mono">{provenance.data.execution_id}</dd></div>
            <div><dt className="inline font-medium">Agent 版本 </dt><dd className="inline font-mono">{provenance.data.agent_version_id}</dd></div>
            <div><dt className="inline font-medium">上下文快照 </dt><dd className="inline font-mono">{provenance.data.context_snapshot_id}</dd></div>
            <div><dt className="inline font-medium">快照摘要 </dt><dd className="inline font-mono">{provenance.data.context_snapshot_digest}</dd></div>
            <div><dt className="inline font-medium">输入引用 </dt><dd className="inline font-mono">{provenance.data.input_ref_ids.length ? provenance.data.input_ref_ids.join('、') : '无'}</dd></div>
            <div><dt className="inline font-medium">交付项 </dt><dd className="inline font-mono">{provenance.data.item_id}</dd></div>
            <div><dt className="inline font-medium">交付尝试 </dt><dd className="inline font-mono">{provenance.data.attempt_id}</dd></div>
            <div><dt className="inline font-medium">来源事件 </dt><dd className="inline font-mono">{provenance.data.source_event_id}（{provenance.data.source_event_type}）</dd></div>
            <div><dt className="inline font-medium">来源消息 </dt><dd className="inline font-mono">{provenance.data.source_message_id ?? '无'}</dd></div>
            <div><dt className="inline font-medium">SHA-256 </dt><dd className="inline font-mono">{provenance.data.sha256}</dd></div>
            <div><dt className="inline font-medium">大小 </dt><dd className="inline">{provenance.data.size_bytes.toLocaleString()} 字节</dd></div>
            <div><dt className="inline font-medium">可用性 </dt><dd className="inline">{provenance.data.availability}</dd></div>
          </dl>
        </Modal>
      )}
    </section>
  )
}
