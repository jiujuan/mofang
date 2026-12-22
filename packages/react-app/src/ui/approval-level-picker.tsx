// Approval level selector shared by the new-task and continuation composers: the chosen level is sent with the
// task command and fixed in that execution's tool policy snapshot.
import { Check, ChevronDown, ShieldCheck } from 'lucide-react'
import { Menu } from '@base-ui/react/menu'
import type { ApprovalLevel } from '@mofang/contracts/public'
import {
  APPROVAL_LEVEL_BOUNDARY_NOTE, approvalLevelOptions, defaultApprovalLevelOption,
} from '../lib/approval-level.js'
import { cn } from '../lib/utils.js'

export { approvalLevelLabel, approvalLevelOptions, APPROVAL_LEVEL_BOUNDARY_NOTE } from '../lib/approval-level.js'
export type { ApprovalLevelOption } from '../lib/approval-level.js'

interface ApprovalLevelPickerProps {
  value: ApprovalLevel
  disabled?: boolean
  onChange(level: ApprovalLevel): void
}

export function ApprovalLevelPicker({ value, disabled, onChange }: ApprovalLevelPickerProps) {
  const current = approvalLevelOptions.find(option => option.id === value) ?? defaultApprovalLevelOption
  return (
    <Menu.Root>
      <Menu.Trigger
        type="button"
        disabled={disabled}
        aria-label={`审批级别：${current.label}`}
        title={`审批级别：${current.label} · ${current.description} · ${APPROVAL_LEVEL_BOUNDARY_NOTE}`}
        data-approval-level-trigger
        className={cn(
          'flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground',
          'hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary',
          'data-[popup-open]:bg-hover data-[popup-open]:text-foreground disabled:cursor-not-allowed disabled:opacity-60',
        )}
      >
        <ShieldCheck size={16} className="shrink-0" aria-hidden />
        <span className="max-w-28 truncate">{current.label}</span>
        <ChevronDown size={14} className="shrink-0" aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="start" sideOffset={6} className="z-50">
          <Menu.Popup className="min-w-64 max-w-[calc(100vw-1rem)] rounded-lg border border-border bg-background p-1 text-sm text-foreground shadow-md outline-none">
            {approvalLevelOptions.map(option => (
              <Menu.Item
                key={option.id}
                data-approval-level-option={option.id}
                className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 outline-none select-none data-[highlighted]:bg-hover"
                onClick={() => onChange(option.id)}
              >
                <ShieldCheck size={14} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{option.label}</span>
                  <span className="block text-xs text-muted-foreground">{option.description}</span>
                </span>
                {option.id === current.id && <Check size={12} className="mt-0.5 shrink-0 text-primary" aria-hidden />}
              </Menu.Item>
            ))}
            <p className="mt-1 border-t border-border px-2 py-1.5 text-[11px] text-muted-foreground">
              {APPROVAL_LEVEL_BOUNDARY_NOTE}
            </p>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
