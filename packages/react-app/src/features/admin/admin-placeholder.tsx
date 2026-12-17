// Admin placeholder page and shared section icons for menus that are filled by later tasks (T05 / T06 / T08 / T09).
import { Bot, KeyRound, ScrollText, Server, ShieldCheck } from 'lucide-react'
import type { AdminMenuItem, AdminSectionId } from './admin-menu.js'

const sectionIcons: Record<AdminSectionId, typeof Bot> = {
  agents: Bot,
  runtime: Server,
  approvals: ShieldCheck,
  audit: ScrollText,
  roles: KeyRound,
}

export function AdminSectionIcon({ id, size = 16, className }: {
  id: AdminSectionId
  size?: number
  className?: string
}) {
  const Icon = sectionIcons[id]
  return <Icon size={size} className={className} aria-hidden />
}

export function AdminPlaceholder({ item }: { item: AdminMenuItem }) {
  const headingId = `admin-placeholder-${item.id}`
  return (
    <section className="mx-auto max-w-4xl space-y-4 rounded-xl border border-border p-5" aria-labelledby={headingId}>
      <header className="flex items-center gap-2">
        <AdminSectionIcon id={item.id} size={18} className="shrink-0 text-muted-foreground" />
        <h2 id={headingId} className="text-base font-semibold">{item.label}</h2>
      </header>
      <p className="text-sm text-muted-foreground">{item.description}</p>
      <div className="space-y-1 rounded-lg bg-muted p-4 text-xs text-muted-foreground" data-admin-placeholder={item.id}>
        <p className="font-medium text-foreground">此管理页面将在 {item.task} 提供。</p>
        <p>管理区导航壳层、角色可见性与角色切换已完成；当前页面只提供容器、空态与错误边界，不展示示例业务数据。</p>
      </div>
    </section>
  )
}
