// Shared status label: success gets a green circled check, failure a red circled cross, both with matching text color.
import { CircleCheck, CircleX } from 'lucide-react'
import { cn } from '../lib/utils.js'
import type { TaskStatusTone } from '../lib/status-presentation.js'

export function StatusLabel({ label, className, tone }: {
  label: string; className?: string; tone?: TaskStatusTone
}) {
  const effectiveTone = tone ?? (label === '已交付' ? 'success' : undefined)
  if (effectiveTone === 'success') {
    return (
      <span className={cn(className, 'inline-flex items-center gap-1 text-emerald-600')}>
        <CircleCheck size={14} aria-hidden className="shrink-0" />
        {label}
      </span>
    )
  }
  if (effectiveTone === 'danger') {
    return (
      <span className={cn(className, 'inline-flex items-center gap-1 text-red-600')}>
        <CircleX size={14} aria-hidden className="shrink-0" />
        {label}
      </span>
    )
  }
  return <span className={className}>{label}</span>
}
