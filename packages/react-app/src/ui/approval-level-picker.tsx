// Approval level selector shared by the new-task and continuation composers: the chosen level is sent with the
// task command and fixed in that execution's tool policy snapshot.
import { Check, ChevronDown, ShieldCheck } from 'lucide-react'
import { Menu } from '@base-ui/react/menu'
import type { ApprovalLevel } from '@mofang/contracts/public'
import { cn } from '../lib/utils.js'

export interface ApprovalLevelOption {
  id: ApprovalLevel
  label: string
  description: string
}

export const approvalLevelOptions: readonly ApprovalLevelOption[] = [
  { id: 'read_only', label: '只读', description: '读取直接执行；写入文件与执行命令前需本人确认' },
  { id: 'auto', label: '自动', description: '沿用当前 Agent 的审批模式，需要确认时由本人确认' },
  { id: 'full_access', label: '完全访问', description: '已绑定的工具在策略边界内直接执行，不再弹出确认' },
]

export function approvalLevelLabel(level: ApprovalLevel): string {
  return approvalLevelOptions.find(option => option.id === level)?.label ?? level
}

interface ApprovalLevelPickerProps {
  value: ApprovalLevel
  disabled?: boolean
  onChange(level: ApprovalLevel): void
}

export function ApprovalLevelPicker({ value, disabled, onChange }: ApprovalLevelPickerProps) {
  const current = approvalLevelOptions.find(option => option.id === value) ?? approvalLevelOptions[1]!
  return (
    <Menu.Root>
      <Menu.Trigger
        type="button"
        disabled={disabled}
        aria-label={`审批级别：${current.label}`}
        title={`审批级别：${current.label} · ${current.description}`}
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
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
