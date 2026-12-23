// Status pill badges for runtime engine cards and model reference rows.
import type { RuntimeEngineStatus, RuntimeModelStatus } from '@mofang/contracts/public'
import { cn } from '../../../lib/utils.js'
import {
  runtimeEngineStatusLabels, runtimeEngineStatusTones, runtimeModelStatusLabels, runtimeModelStatusTones,
  type RuntimeBadgeTone,
} from './runtime-view-model.js'

const toneClasses: Record<RuntimeBadgeTone, string> = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  danger: 'border-red-200 bg-red-50 text-red-700',
  neutral: 'border-border bg-muted text-muted-foreground',
}

export function RuntimeEngineStatusBadge({ status }: { status: RuntimeEngineStatus }) {
  return (
    <span
      data-engine-status={status}
      className={cn('inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs leading-none', toneClasses[runtimeEngineStatusTones[status]])}
    >
      {runtimeEngineStatusLabels[status]}
    </span>
  )
}

export function RuntimeModelStatusBadge({ status }: { status: RuntimeModelStatus }) {
  return (
    <span
      data-model-status={status}
      className={cn('inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[11px] leading-none', toneClasses[runtimeModelStatusTones[status]])}
    >
      {runtimeModelStatusLabels[status]}
    </span>
  )
}
