import { useState } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { Box, CheckCircle2, Cpu, Database, Layers, RefreshCw } from 'lucide-react'
import type { PlatformClient } from '@mofang/client'
import { Button } from '../ui/button.js'

interface AppProps { client: Pick<PlatformClient, 'getStatus'> }

export function App({ client }: AppProps) {
  const [queries] = useState(() => new QueryClient())
  return (
    <QueryClientProvider client={queries}>
      <Startup client={client} />
    </QueryClientProvider>
  )
}

function Startup({ client }: AppProps) {
  const status = useQuery({
    queryKey: ['platform', 'status'],
    queryFn: () => client.getStatus(),
    refetchInterval: query => query.state.data?.worker === 'starting' ? 500 : false,
    retry: 1,
  })
  const { data } = status
  const ready = !status.isError && data?.database === 'ready' && data.worker === 'ready'
  const entries = [
    { label: '平台服务', icon: Layers, online: !!data && !status.isError },
    { label: '本地数据库', icon: Database, online: data?.database === 'ready' && !status.isError },
    { label: '执行进程', icon: Cpu, online: data?.worker === 'ready' && !status.isError },
  ]
  return (
    <main className="grid min-h-screen place-items-center px-8">
      <section className="w-full max-w-lg" aria-live="polite">
        <div className="mb-9 flex items-center gap-2 font-semibold">
          <Box className="text-primary" aria-hidden /> Mofang
        </div>
        <h1 className="text-2xl font-semibold" data-ready={ready}>
          {ready ? '本地环境已就绪' : status.isPending ? '正在连接本地服务' : '检查本地服务'}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {ready ? '桌面端已连接平台和执行进程。' : '请稍候，或重新检查各项服务的连接状态。'}
        </p>
        <ul className="my-6 divide-y divide-border border-y border-border">
          {entries.map(({ label, icon: Icon, online }) => (
            <li className="flex items-center gap-3 py-4 text-sm" key={label}>
              <Icon size={18} className="text-muted-foreground" aria-hidden /> {label}
              <span className="ml-auto flex items-center gap-1.5 text-muted-foreground">
                {online && <CheckCircle2 size={16} className="text-emerald-600" aria-hidden />}
                {online ? '已连接' : status.isPending ? '正在连接' : '未连接'}
              </span>
            </li>
          ))}
        </ul>
        <Button onClick={() => void status.refetch()} disabled={status.isFetching}>
          <RefreshCw size={15} className={status.isFetching ? 'animate-spin' : ''} aria-hidden />重新检查
        </Button>
      </section>
    </main>
  )
}
