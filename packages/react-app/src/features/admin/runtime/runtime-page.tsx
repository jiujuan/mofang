// Admin capability and runtime environment page: engine cards, model references, banners and redacted drawer.
import { useState } from 'react'
import { AlertTriangle, RefreshCw, ShieldAlert } from 'lucide-react'
import type { IdentityCapability } from '@mofang/contracts/public'
import { cn } from '../../../lib/utils.js'
import { Button } from '../../../ui/button.js'
import { RuntimeEngineStatusBadge, RuntimeModelStatusBadge } from './runtime-badges.js'
import { RuntimeDiagnosticsDrawer } from './runtime-diagnostics-drawer.js'
import {
  RUNTIME_EMPTY_MODEL_MESSAGE, RUNTIME_FORBIDDEN_MESSAGE, RUNTIME_READONLY_PROBE_NOTE, RUNTIME_REDACTION_NOTE,
  canManageRuntime, degradationNotices, formatRuntimeTime, modelCooldownText, modelReasonLabel, modelScopeLabel,
  reprobeResultNotice, resolveRuntimeDrawer, runtimeEngineLabels, runtimeErrorMessage, runtimePageState,
  type RuntimeDrawerTarget,
} from './runtime-view-model.js'
import { useRuntimeOverview } from './use-runtime-overview.js'

export function RuntimePage({ capabilities }: { capabilities: readonly IdentityCapability[] }) {
  const canManage = canManageRuntime(capabilities)
  const { query, reprobeState, runReprobe, reconcileReprobe, clearReprobe } = useRuntimeOverview(canManage)
  const [target, setTarget] = useState<RuntimeDrawerTarget>()
  const overview = query.data
  const pageState = runtimePageState({
    canManage, isPending: query.isPending, isError: query.isError, error: query.error, hasData: overview !== undefined,
  })
  const notices = degradationNotices(overview)
  const reprobeFailedNotice = reprobeState?.state === 'accepted' ? reprobeResultNotice(reprobeState.result) : null
  const reprobeSending = reprobeState?.state === 'sending'
  const drawerContent = resolveRuntimeDrawer(overview, target)

  return (
    <div className="mx-auto max-w-6xl space-y-5" data-runtime-page>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">能力与运行环境</h2>
          <p className="text-sm text-muted-foreground">集中查看 Pi / Codex / Magpie 网关与模型引用的可用状态、版本与脱敏诊断。</p>
        </div>
        {pageState !== 'forbidden' && (
          <Button
            type="button"
            data-runtime-reprobe
            className="px-3 py-1.5 text-xs"
            disabled={!canManage || reprobeSending}
            onClick={() => void runReprobe()}
          >
            <RefreshCw size={14} aria-hidden className={cn(reprobeSending && 'animate-spin')} />
            {reprobeSending ? '正在探测…' : '重新探测'}
          </Button>
        )}
      </header>
      <p className="text-xs text-muted-foreground">{RUNTIME_READONLY_PROBE_NOTE}</p>

      {reprobeState?.state === 'sending' && (
        <p role="status" data-reprobe-sending className="text-xs text-muted-foreground">正在重新探测引擎与网关，请稍候…</p>
      )}
      {reprobeFailedNotice && (
        <div role="alert" data-reprobe-failed className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <p>{reprobeFailedNotice}</p>
          <div><Button type="button" className="px-2 py-1 text-xs" onClick={clearReprobe}>知道了</Button></div>
        </div>
      )}
      {reprobeState?.state === 'accepted' && reprobeState.result?.probe_ok && (
        <div role="status" data-reprobe-succeeded className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
          <span>重新探测已完成，引擎与模型状态已更新（只读探测未发送推理请求）。</span>
          <Button type="button" className="px-2 py-1 text-xs" onClick={clearReprobe}>关闭提示</Button>
        </div>
      )}
      {reprobeState?.state === 'error' && (
        <div role="alert" data-reprobe-rejected className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          <p className="wrap-anywhere">{reprobeState.message}</p>
          <Button type="button" className="px-2 py-1 text-xs" onClick={clearReprobe}>关闭提示</Button>
        </div>
      )}
      {reprobeState?.state === 'uncertain' && (
        <div role="alert" data-reprobe-uncertain className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <p className="wrap-anywhere">{reprobeState.message}（重新探测请求结果待核对，将沿用原幂等键重送。）</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="px-2 py-1 text-xs" onClick={() => void reconcileReprobe()}>核对并继续</Button>
            <Button type="button" className="px-2 py-1 text-xs" onClick={clearReprobe}>忽略</Button>
          </div>
        </div>
      )}

      {pageState === 'forbidden' && (
        <section role="alert" data-runtime-forbidden className="space-y-2 rounded-xl border border-border p-5 text-sm">
          <header className="flex items-center gap-2 font-semibold">
            <ShieldAlert size={18} className="text-muted-foreground" aria-hidden />无权访问能力与运行环境
          </header>
          <p className="text-muted-foreground">{RUNTIME_FORBIDDEN_MESSAGE}</p>
          <p className="text-xs text-muted-foreground">可在左轨底部将活动角色切换为 Admin；平台会按当前活动角色复核每次请求。</p>
        </section>
      )}

      {pageState === 'loading' && (
        <p role="status" data-runtime-loading className="rounded-xl border border-border p-5 text-sm text-muted-foreground">
          正在读取引擎、网关与模型引用状态…
        </p>
      )}

      {pageState === 'error' && (
        <div role="alert" data-runtime-error className="space-y-3 rounded-xl border border-border p-5 text-sm">
          <p className="text-red-600 wrap-anywhere">{runtimeErrorMessage(query.error)}</p>
          <Button type="button" className="px-2.5 py-1.5 text-xs" onClick={() => void query.refetch()}>重试读取</Button>
        </div>
      )}

      {pageState === 'ready' && overview && (
        <>
          {query.isError && (
            <div role="alert" data-runtime-refresh-error className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <span className="wrap-anywhere">后台刷新失败，已保留上次状态：{runtimeErrorMessage(query.error)}</span>
              <Button type="button" className="px-2 py-1 text-xs" onClick={() => void query.refetch()}>重试刷新</Button>
            </div>
          )}

          {notices.length > 0 && (
            <section
              role="status"
              aria-label="运行环境降级说明"
              data-runtime-banner
              className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900"
            >
              <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                <AlertTriangle size={16} aria-hidden />运行环境降级 / 受限说明
              </h3>
              <ul className="list-disc space-y-1 pl-5">
                {notices.map(text => <li key={text}>{text}</li>)}
              </ul>
            </section>
          )}

          <section aria-labelledby="runtime-engines-title" className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="runtime-engines-title" className="text-sm font-semibold">引擎与网关</h3>
              <p className="text-xs text-muted-foreground">最近探测：{formatRuntimeTime(overview.probed_at)}</p>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              {overview.engines.map(engine => {
                const selected = target?.kind === 'engine' && target.engine === engine.engine
                return (
                  <article
                    key={engine.engine}
                    data-engine-card={engine.engine}
                    data-engine-status={engine.status}
                    className={cn(
                      'flex cursor-pointer flex-col space-y-3 rounded-xl border bg-background p-4 text-xs transition-colors',
                      selected ? 'border-primary ring-1 ring-primary/30' : 'border-border hover:bg-muted/40',
                    )}
                    onClick={() => setTarget({ kind: 'engine', engine: engine.engine })}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-sm font-semibold">{runtimeEngineLabels[engine.engine]}</h4>
                      <RuntimeEngineStatusBadge status={engine.status} />
                    </div>
                    <dl className="space-y-1 text-muted-foreground">
                      <div><dt className="inline font-medium">版本 </dt>
                        <dd className="inline font-mono text-foreground">{engine.version ?? '未知版本'}</dd></div>
                      <div><dt className="inline font-medium">最近探测 </dt>
                        <dd className="inline text-foreground">{formatRuntimeTime(engine.probed_at)}</dd></div>
                    </dl>
                    {engine.status_reason && (
                      <p className="text-muted-foreground">分类：<code>{engine.status_reason}</code></p>
                    )}
                    <p className="text-muted-foreground">{engine.impact}</p>

                    <div className="space-y-2 border-t border-border pt-3" onClick={event => event.stopPropagation()}>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          data-engine-reprobe={engine.engine}
                          className="px-2 py-1 text-xs"
                          disabled={reprobeSending}
                          onClick={() => void runReprobe()}
                        >
                          重新探测
                        </Button>
                        <Button
                          type="button"
                          data-engine-toggle={engine.engine}
                          className="px-2 py-1 text-xs"
                          disabled={!engine.can_toggle}
                          title={engine.toggle_note}
                          onClick={() => { /* Runtime toggle is unsupported and disabled by contract. */ }}
                        >
                          启停
                        </Button>
                        <Button
                          type="button"
                          data-engine-detail={engine.engine}
                          className="px-2 py-1 text-xs"
                          aria-label={`查看${runtimeEngineLabels[engine.engine]}诊断详情`}
                          onClick={() => setTarget({ kind: 'engine', engine: engine.engine })}
                        >
                          诊断详情
                        </Button>
                      </div>
                      <p className="text-[11px] leading-relaxed text-muted-foreground" data-toggle-note={engine.engine}>
                        {engine.toggle_note}
                      </p>
                    </div>
                  </article>
                )
              })}
            </div>
          </section>

          <section aria-labelledby="runtime-models-title" className="space-y-3 rounded-xl border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="runtime-models-title" className="text-sm font-semibold">模型引用</h3>
              <span className="text-xs text-muted-foreground">{overview.models.length} 项</span>
            </div>
            {overview.models.length === 0 ? (
              <p role="status" data-runtime-models-empty className="rounded-lg border border-border p-4 text-xs text-muted-foreground">
                {RUNTIME_EMPTY_MODEL_MESSAGE}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                  <caption className="sr-only">模型引用可用状态列表</caption>
                  <thead>
                    <tr className="border-b border-border text-muted-foreground">
                      <th scope="col" className="py-2 pr-3 font-medium">模型 / 路由</th>
                      <th scope="col" className="px-2 py-2 font-medium">引擎</th>
                      <th scope="col" className="px-2 py-2 font-medium">状态</th>
                      <th scope="col" className="px-2 py-2 font-medium">原因</th>
                      <th scope="col" className="px-2 py-2 font-medium">冷却 / 截止时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.models.map(item => {
                      const active = target?.kind === 'model' && target.runtime === item.runtime && target.route === item.route
                      return (
                        <tr
                          key={`${item.runtime}:${item.route}`}
                          data-model-row={item.route}
                          data-model-runtime={item.runtime}
                          tabIndex={0}
                          aria-selected={active}
                          className={cn(
                            'cursor-pointer border-b border-border align-top last:border-b-0 focus-visible:outline-2 focus-visible:outline-primary',
                            active ? 'bg-selected/40' : 'hover:bg-muted',
                          )}
                          onClick={() => setTarget({ kind: 'model', runtime: item.runtime, route: item.route })}
                          onKeyDown={event => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              setTarget({ kind: 'model', runtime: item.runtime, route: item.route })
                            }
                          }}
                        >
                          <td className="py-2 pr-3">
                            <span className="font-medium">{item.model_label}</span>
                            <span className="block font-mono text-[11px] text-muted-foreground wrap-anywhere">{item.route}</span>
                          </td>
                          <td className="px-2 py-2 whitespace-nowrap">{runtimeEngineLabels[item.runtime]}</td>
                          <td className="px-2 py-2"><RuntimeModelStatusBadge status={item.status} /></td>
                          <td className="px-2 py-2 wrap-anywhere">
                            {item.reason ? modelReasonLabel(item.reason) : '—'}
                            {modelScopeLabel(item.scope) && (
                              <span className="block text-[11px] text-muted-foreground">范围：{modelScopeLabel(item.scope)}</span>
                            )}
                          </td>
                          <td className="px-2 py-2 wrap-anywhere text-muted-foreground">{modelCooldownText(item)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-xs text-muted-foreground">点击引擎卡片或模型行可打开右侧脱敏诊断抽屉。</p>
          </section>

          <p className="text-xs text-muted-foreground">{RUNTIME_REDACTION_NOTE}</p>
        </>
      )}

      {drawerContent && <RuntimeDiagnosticsDrawer content={drawerContent} onClose={() => setTarget(undefined)} />}
    </div>
  )
}
