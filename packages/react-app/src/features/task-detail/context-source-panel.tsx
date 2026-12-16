// Right-panel context provenance: per-turn collapsed source cards backed by the read-only tasks.context query.
import { Layers } from 'lucide-react'
import type { PlatformClient } from '@mofang/client'
import { Button } from '../../ui/button.js'
import { contextSourceSummary, shortDigest } from './task-progress.js'
import { useTaskContext } from './use-task-context.js'
import type { useTaskDetail } from './use-tasks.js'

type Detail = ReturnType<typeof useTaskDetail>

const roleLabel = { user: '用户', assistant: '助手' } as const
const availabilityLabel = {
  available: '可用', expired: '已过期', unavailable: '不可用', quarantined: '已隔离',
} as const

export function ContextSourcePanel({ client, detail }: { client: PlatformClient; detail: Detail }) {
  const { task, revoked } = detail
  const query = useTaskContext(client, task?.task_id)
  const turns = query.data?.turns ?? []

  return (
    <section className="space-y-2 rounded-lg border border-border p-3 text-xs wrap-anywhere" aria-labelledby="context-sources-title">
      <h3 id="context-sources-title" className="flex items-center gap-2 text-sm font-semibold">
        <Layers size={16} aria-hidden />上下文来源
      </h3>
      {revoked && <p role="alert" className="text-muted-foreground">{revoked}</p>}
      {!task && !revoked && <p className="text-muted-foreground">请选择任务以查看上下文来源。</p>}
      {task && query.isPending && <p role="status">正在读取上下文来源…</p>}
      {task && query.isError && (
        <div className="space-y-1">
          <p role="alert">无法读取上下文来源。</p>
          <Button type="button" className="px-2 py-1 text-xs" onClick={() => void query.refetch()}>
            重试读取来源
          </Button>
        </div>
      )}
      {task && query.isSuccess && !turns.length && <p className="text-muted-foreground">暂无上下文来源记录。</p>}
      {task && !revoked && turns.map(turn => {
        const summary = contextSourceSummary(turn)
        return (
          <details
            key={`${turn.turn_id}:${turn.execution_id}`}
            data-context-turn={turn.turn_no}
            data-execution-id={turn.execution_id}
            className="rounded-lg border border-border bg-muted/40 px-3 py-2"
          >
            <summary className="cursor-pointer text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary">
              <span className="font-medium text-foreground">
                第 {turn.turn_no} 轮{turn.attempt_no === undefined ? '' : ` · 第 ${turn.attempt_no} 次尝试`}
              </span>
              {' · '}{summary.version}{' · '}摘要 {shortDigest(turn.snapshot_digest)}
              <span className="mt-0.5 block">{summary.counts} · {summary.authorization}</span>
            </summary>
            <div className="mt-2 space-y-2 border-t border-border pt-2">
              <dl className="space-y-0.5 text-muted-foreground">
                <div><dt className="inline font-medium">执行 ID </dt><dd className="inline font-mono">{turn.execution_id}</dd></div>
                <div><dt className="inline font-medium">快照版本 </dt><dd className="inline">v{turn.schema_version}</dd></div>
                <div><dt className="inline font-medium">快照摘要 </dt><dd className="inline font-mono">{turn.snapshot_digest}</dd></div>
                <div><dt className="inline font-medium">捕获时间 </dt><dd className="inline">{new Date(turn.captured_at).toLocaleString()}</dd></div>
              </dl>

              <section aria-label="授权依据" className="space-y-0.5">
                <h5 className="font-medium">授权依据</h5>
                {turn.authorization ? (
                  <p className="text-muted-foreground">
                    {turn.authorization.basis} · 授权版本 {turn.authorization.auth_version} · 安全纪元 {turn.authorization.security_epoch}
                  </p>
                ) : <p className="text-muted-foreground">无授权依据（v1 快照）。</p>}
              </section>

              <section aria-label="原生会话绑定" className="space-y-0.5">
                <h5 className="font-medium">原生会话绑定（{turn.native_bindings.length}）</h5>
                {turn.native_bindings.length ? (
                  <ul className="space-y-0.5 text-muted-foreground">
                    {turn.native_bindings.map((binding, index) => (
                      <li key={`${binding.runtime}:${binding.bound_at}:${index}`}>
                        {binding.runtime} · 绑定于 {new Date(binding.bound_at).toLocaleString()} · 结束于 {binding.ended_at ? new Date(binding.ended_at).toLocaleString() : '未结束'}
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-muted-foreground">无原生会话绑定。</p>}
              </section>

              <section aria-label="历史消息引用" className="space-y-0.5">
                <h5 className="font-medium">历史消息引用（{turn.history_messages.length}）</h5>
                {turn.history_messages.length ? (
                  <ul className="space-y-0.5 text-muted-foreground">
                    {turn.history_messages.map(message => (
                      <li key={message.message_id}>
                        {roleLabel[message.role]} · 第 {message.sequence} 条 · 消息 {message.message_id} · 轮次 {message.turn_id}
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-muted-foreground">无历史消息引用。</p>}
              </section>

              <section aria-label="附件引用" className="space-y-0.5">
                <h5 className="font-medium">附件引用（{turn.input_refs.length}）</h5>
                {turn.input_refs.length ? (
                  <ul className="space-y-0.5 text-muted-foreground">
                    {turn.input_refs.map(ref => (
                      <li key={ref.input_id}>
                        {ref.name} · {ref.media_type} · {ref.size_bytes.toLocaleString()} 字节 · 版本 {ref.version}
                        <span className="block font-mono">摘要 {shortDigest(ref.sha256)} · 有效至 {new Date(ref.expires_at).toLocaleString()} · 授权结论 {ref.authorization_conclusion}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-muted-foreground">无附件引用。</p>}
              </section>

              <section aria-label="产物引用" className="space-y-0.5">
                <h5 className="font-medium">产物引用（{turn.artifact_refs.length}）</h5>
                {turn.artifact_refs.length ? (
                  <ul className="space-y-0.5 text-muted-foreground">
                    {turn.artifact_refs.map(ref => (
                      <li key={ref.artifact_id}>
                        {ref.name} · {availabilityLabel[ref.availability]} · 产物 {ref.artifact_id}
                        <span className="block font-mono">执行 {ref.execution_id} · 轮次 {ref.turn_id} · 摘要 {shortDigest(ref.sha256)}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-muted-foreground">无产物引用。</p>}
              </section>
            </div>
          </details>
        )
      })}
    </section>
  )
}
