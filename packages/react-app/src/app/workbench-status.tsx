import { useQuery } from '@tanstack/react-query'
import { AlertCircle, RefreshCw } from 'lucide-react'
import { apiErrorSchema } from '@mofang/contracts/public'
import type { PlatformClient } from '@mofang/client'
import type { useWorkspaces } from '../features/workspaces/use-workspaces.js'
import { Button } from '../ui/button.js'

export function useWorkbenchStatus(client: PlatformClient) {
  const connection = useQuery({
    queryKey: ['platform', 'status'],
    queryFn: () => client.getStatus(),
    retry: false,
    refetchInterval: query => {
      const data = query.state.data
      return data?.database === 'ready' && (!data.initialized || data.worker === 'starting') ? 500 : false
    },
  })
  const localReady = !connection.isError && connection.data?.database === 'ready' && connection.data.initialized
  const workerReady = localReady && connection.data?.worker === 'ready'
  const agents = useQuery({
    queryKey: ['agents', 'list'], enabled: localReady, queryFn: () => client.listAgents({}), retry: false,
  })
  const pi = agents.data?.items.find(agent => agent.agent_id === 'pi')
  const runtime = useQuery({
    queryKey: ['agents', pi?.agent_id, 'run-summary'],
    enabled: workerReady && !!pi && !agents.isError,
    queryFn: () => {
      if (!pi) throw new Error('Missing Pi agent')
      return client.getAgentRunSummary({ agent_id: pi.agent_id, refresh: true })
    },
    staleTime: 30_000,
    retry: false,
  })
  async function refreshCatalog() {
    const latest = await agents.refetch()
    if (workerReady && pi && latest.isSuccess && latest.data.items.some(agent => agent.agent_id === pi.agent_id)) await runtime.refetch()
    else if (!workerReady) await connection.refetch()
  }
  return { connection, localReady: !!localReady, workerReady, agents, pi, runtime, refreshCatalog }
}

interface WorkbenchStatusProps {
  status: ReturnType<typeof useWorkbenchStatus>
  workspaces: ReturnType<typeof useWorkspaces>['query']
  onRetry(): void
}

export function WorkbenchStatus({ status, workspaces, onRetry }: WorkbenchStatusProps) {
  const { connection, localReady, workerReady, agents, pi, runtime } = status
  if (connection.isError) return <LoadError title="本机平台连接失败" error={connection.error} onRetry={onRetry} />
  if (connection.data?.database === 'unavailable') {
    return <LoadError title="本地数据库不可用" message="请检查数据目录的读写权限和磁盘空间，然后重试。" onRetry={onRetry} />
  }
  if (!localReady) return <Loading>正在初始化本机平台…</Loading>
  if (workspaces.isError) return <LoadError title="工作空间加载失败" error={workspaces.error} onRetry={onRetry} />
  if (workspaces.isPending) return <Loading>正在加载工作空间…</Loading>

  const environment = runtime.data?.environment
  let notice: string | undefined
  if (connection.data?.worker === 'starting') notice = '正在连接执行进程…'
  else if (!workerReady) notice = '执行进程未连接。'
  else if (agents.isError) notice = '无法读取 Agent 目录。'
  else if (agents.isSuccess && !pi) notice = '当前没有可用的 Pi Agent。'
  else if (runtime.isError) notice = '无法读取 Pi 和 Magpie 的状态。'
  else if (runtime.isPending) notice = '正在检查 Pi 和 Magpie…'
  else if (environment) {
    const unavailable = [
      environment.runtime !== 'ready' && (environment.runtime === 'missing' ? '未检测到 Pi' : 'Pi 不可用'),
      environment.gateway !== 'ready' && (environment.gateway === 'missing' ? '未检测到 Magpie 网关' : 'Magpie 网关不可用'),
    ].filter(Boolean)
    if (unavailable.length) notice = unavailable.join('，') + '。'
  }
  if (!notice) return null

  const checking = connection.isFetching || agents.isFetching || (workerReady && runtime.isFetching)
  return (
    <div className="mx-4 mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs md:mx-6">
      <AlertCircle size={15} aria-hidden className="shrink-0 text-muted-foreground" />
      <p role="status" className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">{notice}</p>
      <Button
        className="shrink-0 border-transparent bg-transparent px-2 py-1 text-xs"
        disabled={checking}
        onClick={() => void status.refreshCatalog()}
      >
        <RefreshCw size={13} aria-hidden />重查
      </Button>
    </div>
  )
}

function Loading({ children }: { children: string }) {
  return <p role="status" className="px-6 py-5 text-sm text-muted-foreground">{children}</p>
}

function LoadError({ title, error, message, onRetry }: { title: string, error?: unknown, message?: string, onRetry(): void }) {
  const parsed = apiErrorSchema.safeParse(error)
  return (
    <div className="space-y-3 px-6 py-5 text-sm">
      <div role="alert" className="space-y-1 wrap-anywhere">
        <p className="font-semibold">{title}</p>
        {message && <p className="text-muted-foreground">{message}</p>}
        {parsed.success && <p className="text-muted-foreground">{parsed.data.message} 诊断编号 {parsed.data.diagnostic_id}</p>}
      </div>
      <Button onClick={onRetry}><RefreshCw size={15} aria-hidden />重试</Button>
    </div>
  )
}
