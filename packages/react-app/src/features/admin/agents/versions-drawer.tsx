// Agent versions drawer: lists immutable releases with current-version marker, shows a selected release's
// full configuration and exposes the shared lifecycle action entry.
import { useId, useState } from 'react'
import { X } from 'lucide-react'
import type { AgentRelease, IdentityCapability } from '@mofang/contracts/public'
import { formatApiError } from '../../../lib/command-error.js'
import { Button } from '../../../ui/button.js'
import { Modal } from '../../../ui/modal.js'
import { AgentStatusBadge, AgentTag } from './agent-badge.js'
import { summarizeReleaseConfig } from './agent-editor-model.js'
import { agentRuntimeLabel } from './agent-labels.js'
import { describeAgentError } from './agent-errors.js'
import { agentLifecycleActionForDetail } from './agent-list-model.js'
import { useAgentDetail, useAgentVersionDetail, useAgentVersions } from './use-agent-queries.js'

export interface AgentLifecycleRequest {
  readonly agentId: string
  readonly label: string
  readonly action: 'disable' | 'enable'
  readonly revision: number
}

interface AgentVersionsDrawerProps {
  agentId: string
  fallbackLabel: string
  capabilities: readonly IdentityCapability[]
  onClose(): void
  onRequestLifecycle(request: AgentLifecycleRequest): void
}

function formatTime(value: string): string {
  const time = Date.parse(value)
  return Number.isNaN(time) ? value : new Date(time).toLocaleString()
}

function ReleaseConfig({ release }: { release: AgentRelease }) {
  const entries = summarizeReleaseConfig(release)
  return (
    <dl data-version-config className="space-y-1 rounded-lg border border-border bg-muted/40 p-2.5 text-xs">
      {entries.map(entry => (
        <div key={entry.label} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2">
          <dt className="text-muted-foreground">{entry.label}</dt>
          <dd className="min-w-0 wrap-anywhere">
            {entry.label === '发布时间' ? formatTime(entry.value) : entry.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function AgentVersionsDrawer({
  agentId, fallbackLabel, capabilities, onClose, onRequestLifecycle,
}: AgentVersionsDrawerProps) {
  const titleId = useId()
  const detail = useAgentDetail(agentId)
  const versions = useAgentVersions(agentId)
  const [viewingVersionId, setViewingVersionId] = useState<string>()
  const viewing = useAgentVersionDetail(agentId, viewingVersionId, viewingVersionId !== undefined)
  const label = detail.data?.label || fallbackLabel || '未命名 Agent'
  const lifecycle = detail.data ? agentLifecycleActionForDetail(detail.data, capabilities) : undefined

  return (
    <Modal
      labelId={titleId}
      className="workbench-drawer"
      style={{ width: 'min(30rem, calc(100vw - 2rem))' }}
      onClose={onClose}
    >
      <div className="flex h-full min-h-0 flex-col" data-agent-versions-drawer data-agent-id={agentId}>
        <header className="workbench-header items-start gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={titleId} className="truncate text-sm font-semibold">版本记录 · {label}</h2>
            {detail.data && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground">{agentRuntimeLabel(detail.data.current_version?.runtime ?? null)}</span>
                <AgentStatusBadge status={detail.data.status} />
                {detail.data.builtin && <AgentTag>内置</AgentTag>}
                {detail.data.draft && <AgentTag tone="warning">有未发布草稿</AgentTag>}
              </div>
            )}
          </div>
          <Button
            type="button"
            data-initial-focus
            aria-label="关闭版本记录"
            title="关闭版本记录"
            className="size-7 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground"
            onClick={onClose}
          >
            <X size={16} aria-hidden />
          </Button>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-4 text-xs">
          {detail.isPending && <p role="status" className="text-muted-foreground">正在读取 Agent 状态…</p>}
          {detail.isError && (
            <div role="alert" className="space-y-2 rounded-lg border border-border p-3">
              <p className="wrap-anywhere">无法读取 Agent 状态：{describeAgentError(detail.error).message}</p>
              <Button type="button" className="px-2 py-1 text-xs" onClick={() => void detail.refetch()}>重试</Button>
            </div>
          )}
          {detail.data && lifecycle && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                data-version-lifecycle={lifecycle.action}
                disabled={!lifecycle.enabled}
                title={lifecycle.reason}
                aria-describedby={lifecycle.reason ? 'agent-version-lifecycle-reason' : undefined}
                className="px-2 py-1 text-xs"
                onClick={() => {
                  if (!lifecycle.enabled || !detail.data) return
                  onRequestLifecycle({
                    agentId, label, action: lifecycle.action, revision: detail.data.revision,
                  })
                }}
              >
                {lifecycle.label}
              </Button>
              {lifecycle.reason && (
                <span id="agent-version-lifecycle-reason" className="text-muted-foreground wrap-anywhere">{lifecycle.reason}</span>
              )}
              {detail.data.disabled_at && (
                <span className="text-muted-foreground">停用时间：{formatTime(detail.data.disabled_at)}</span>
              )}
            </div>
          )}

          <section aria-label="版本列表" className="space-y-2">
            {versions.isPending && <p role="status" className="text-muted-foreground">正在读取版本列表…</p>}
            {versions.isError && (
              <div role="alert" className="space-y-2 rounded-lg border border-border p-3">
                <p className="wrap-anywhere">无法读取版本列表：{formatApiError(versions.error, '请稍后重试。')}</p>
                <Button type="button" className="px-2 py-1 text-xs" onClick={() => void versions.refetch()}>重试</Button>
              </div>
            )}
            {versions.isSuccess && versions.data.items.length === 0 && (
              <p role="status" data-agent-versions-empty className="rounded-lg border border-border p-3 text-muted-foreground">
                还没有已发布版本。发布草稿后会在这里生成第一个不可变版本。
              </p>
            )}
            {versions.isSuccess && versions.data.items.length > 0 && (
              <ul className="space-y-2">
                {versions.data.items.map(version => {
                  const expanded = viewingVersionId === version.agent_version_id
                  return (
                    <li
                      key={version.agent_version_id}
                      data-agent-version={version.version_no}
                      data-current-version={version.current ? 'true' : 'false'}
                      className="space-y-2 rounded-lg border border-border p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">v{version.version_no}</span>
                        <span className="min-w-0 flex-1 truncate">{version.label || '未命名 Agent'}</span>
                        {version.current && <AgentTag tone="success">当前活动版本</AgentTag>}
                      </div>
                      <p className="text-muted-foreground">
                        配置摘要：<span className="font-mono">{version.digest.slice(0, 12)}</span>
                      </p>
                      <p className="text-muted-foreground wrap-anywhere">
                        发布人：{version.published_by} · 发布时间：{formatTime(version.published_at)}
                      </p>
                      <Button
                        type="button"
                        aria-expanded={expanded}
                        data-version-config-toggle={version.agent_version_id}
                        className="px-2 py-1 text-xs"
                        onClick={() => setViewingVersionId(expanded ? undefined : version.agent_version_id)}
                      >
                        {expanded ? '收起配置' : '查看配置'}
                      </Button>
                      {expanded && (
                        viewing.isPending
                          ? <p role="status" className="text-muted-foreground">正在读取该版本配置…</p>
                          : viewing.isError
                            ? <p role="alert" className="text-red-600 wrap-anywhere">无法读取该版本配置：{formatApiError(viewing.error, '请稍后重试。')}</p>
                            : viewing.data
                              ? <ReleaseConfig release={viewing.data} />
                              : <p role="alert" className="text-muted-foreground">该版本配置不可用。</p>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <p className="text-muted-foreground">
            已发布版本不可变。停用后新任务不能再选择该 Agent，在途任务继续使用原版本；恢复后重新可被选择。
          </p>
        </div>
      </div>
    </Modal>
  )
}
