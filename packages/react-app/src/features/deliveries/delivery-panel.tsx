import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Copy, Download, FileText } from 'lucide-react'
import type { HostFiles, PlatformClient } from '@mofang/client'
import { apiErrorSchema } from '@mofang/contracts/public'
import type { ArtifactPreview, DeliveryList, TaskView } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { Modal } from '../../ui/modal.js'
import { deliveryKey } from '../task-detail/use-tasks.js'

const deliveryStatus: Record<DeliveryList['items'][number]['status'], string> = {
  pending: '等待执行', checking: '正在核验', missing: '缺少成果', invalid: '成果未通过核验',
  transferring: '正在交付', transfer_failed: '交付失败', verified: '已核验',
}
type FileAction = 'preview' | 'copy' | 'save'

export function DeliveryPanel({ client, files, task }: { client: PlatformClient; files: HostFiles; task: TaskView }) {
  const query = useQuery({ queryKey: deliveryKey(task.task_id), queryFn: () => client.listDeliveries({ task_id: task.task_id }), retry: false })
  const [preview, setPreview] = useState<ArtifactPreview>()
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>()
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const error = apiErrorSchema.safeParse(query.error)
  const revoked = error.success && ['SESSION_EXPIRED', 'RESOURCE_NOT_FOUND', 'ACCESS_DENIED'].includes(error.data.code)

  async function run(action: FileAction, artifactId: string) {
    if (active.current) return
    active.current = true
    setBusy(true)
    setFeedback(undefined)
    try {
      const reference = { artifact_id: artifactId }
      if (action === 'preview') setPreview(await files.previewArtifact(reference))
      else if (action === 'copy') {
        await files.copyArtifact(reference)
        setFeedback({ message: '已复制成果。' })
      } else {
        const saved = await files.saveArtifactAs(reference)
        setFeedback({ message: { saved: '成果已另存。', cancelled: '已取消另存。', started: '已开始保存成果。' }[saved.status] })
      }
    } catch (error) {
      const parsed = apiErrorSchema.safeParse(error)
      const reason = parsed.success ? parsed.data.message + ' 诊断编号 ' + parsed.data.diagnostic_id : '无法连接本机平台。'
      const title = { preview: '预览失败。', copy: '复制失败。', save: '另存失败。' }[action]
      setFeedback({ message: title + reason, error: true })
      if (parsed.success && ['ARTIFACT_UNAVAILABLE', 'ACCESS_DENIED', 'RESOURCE_NOT_FOUND', 'SESSION_EXPIRED'].includes(parsed.data.code)) {
        setPreview(undefined)
        void query.refetch()
      }
    } finally {
      active.current = false
      setBusy(false)
    }
  }

  return (
    <section className="space-y-2 rounded-lg border border-border p-3 text-xs wrap-anywhere" aria-labelledby="deliveries-title">
      <h3 id="deliveries-title" className="flex items-center gap-2 text-sm font-semibold"><FileText size={16} aria-hidden />交付物</h3>
      {query.isPending && <p role="status">正在读取交付清单…</p>}
      {query.isError && <div><p role="alert">无法读取交付清单。{error.success && ' 诊断编号 ' + error.data.diagnostic_id}</p>
        <Button type="button" className="mt-1 px-2 py-1 text-xs" onClick={() => void query.refetch()}>刷新交付清单</Button></div>}
      {!revoked && query.data?.items.map(item => (
        <div key={item.item_id} className="space-y-2">
          <p className="text-muted-foreground">{deliveryStatus[item.status]}{item.reason_code && ' · ' + item.reason_code}</p>
          {item.artifacts.map(artifact => (
            <div key={artifact.artifact_id} className="space-y-2 border-t border-border pt-2">
              <p className="font-semibold">{artifact.name}</p>
              <dl className="space-y-1 text-muted-foreground">
                <div><dt className="inline font-medium">大小 </dt><dd className="inline">{artifact.size_bytes.toLocaleString()} 字节</dd></div>
                <div><dt className="font-medium">SHA-256</dt><dd className="font-mono" data-artifact-sha={artifact.sha256}>{artifact.sha256}</dd></div>
                <div><dt className="font-medium">来源事件</dt><dd className="font-mono">{artifact.source_event_id}</dd></div>
                <div><dt className="font-medium">执行 ID</dt><dd className="font-mono">{task.execution_id}</dd></div>
                <div><dt className="font-medium">Agent 版本</dt><dd className="font-mono">{artifact.agent_version_id}</dd></div>
              </dl>
              {artifact.availability === 'available' && item.status === 'verified' ? (
                <div className="flex flex-wrap gap-1.5">
                  <Button type="button" className="px-2 py-1 text-xs" disabled={busy} onClick={() => void run('preview', artifact.artifact_id)}>预览</Button>
                  <Button type="button" className="px-2 py-1 text-xs" disabled={busy} onClick={() => void run('copy', artifact.artifact_id)}>
                    <Copy size={13} aria-hidden />复制
                  </Button>
                  <Button type="button" className="px-2 py-1 text-xs" disabled={busy} onClick={() => void run('save', artifact.artifact_id)}>
                    <Download size={13} aria-hidden />另存
                  </Button>
                </div>
              ) : <p role="status">成果文件当前不可用。</p>}
            </div>
          ))}
        </div>
      ))}
      {query.isSuccess && !query.data.items.length && <p>暂无交付物。</p>}
      {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      {!revoked && preview && (
        <Modal labelId="artifact-preview-title" className="workspace-editor artifact-preview" onClose={() => setPreview(undefined)}>
          <div className="flex items-center justify-between gap-3">
            <h2 id="artifact-preview-title" className="text-base font-semibold wrap-anywhere">{preview.name}</h2>
            <Button type="button" data-initial-focus onClick={() => setPreview(undefined)}>关闭预览</Button>
          </div>
          <pre className="mt-3 max-h-[65dvh] overflow-auto rounded-lg border border-border bg-muted p-3 text-sm whitespace-pre-wrap wrap-anywhere"
            tabIndex={0} aria-label="成果全文">{preview.text}</pre>
        </Modal>
      )}
    </section>
  )
}
