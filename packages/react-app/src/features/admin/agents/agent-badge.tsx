// Shared status and tag badges for the Agent center lists, editor and version drawer.
import type { ReactNode } from 'react'
import type { AgentStatus } from '@mofang/contracts/public'
import { cn } from '../../../lib/utils.js'
import { agentStatusLabels } from './agent-labels.js'
import { agentStatusTone } from './agent-list-model.js'

const toneClasses = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  danger: 'border-red-200 bg-red-50 text-red-700',
  neutral: 'border-border bg-muted text-muted-foreground',
} as const

export function AgentStatusBadge({ status, className }: { status: AgentStatus, className?: string }) {
  return (
    <span
      data-agent-status={status}
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[11px] leading-none',
        toneClasses[agentStatusTone[status]],
        className,
      )}
    >
      {agentStatusLabels[status]}
    </span>
  )
}

export function AgentTag({ children, tone = 'neutral', className, title }: {
  children: ReactNode
  tone?: keyof typeof toneClasses
  className?: string
  title?: string
}) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[11px] leading-none',
        toneClasses[tone],
        className,
      )}
    >
      {children}
    </span>
  )
}
