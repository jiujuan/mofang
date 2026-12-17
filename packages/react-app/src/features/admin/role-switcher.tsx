// Rail role switcher and confirmation dialog: lists held roles, asks for confirmation before calling identity.switchRole
// and surfaces command failures without changing the current role.
import { useId } from 'react'
import { Menu } from '@base-ui/react/menu'
import { Check, ChevronDown, UserRound } from 'lucide-react'
import type { LocalRole } from '@mofang/contracts/public'
import { cn } from '../../lib/utils.js'
import { Button } from '../../ui/button.js'
import { Modal } from '../../ui/modal.js'
import type { RoleSwitchFailure } from './role-switch.js'

interface RoleSwitcherProps {
  roles: readonly LocalRole[]
  activeRole: LocalRole | undefined
  switchingTo: LocalRole | undefined
  onRequestSwitch(role: LocalRole): void
}

export function RoleSwitcher({ roles, activeRole, switchingTo, onRequestSwitch }: RoleSwitcherProps) {
  const busy = switchingTo !== undefined
  return (
    <Menu.Root>
      <Menu.Trigger
        type="button"
        disabled={busy || !activeRole}
        aria-label={`切换角色（当前：${activeRole ?? '未知'}）`}
        title={`当前角色：${activeRole ?? '未知'}`}
        className={cn(
          'flex w-12 flex-col items-center gap-0.5 rounded-lg px-0.5 py-1 text-[10px] leading-none text-muted-foreground',
          'hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary',
          'data-[popup-open]:bg-hover data-[popup-open]:text-foreground disabled:cursor-not-allowed disabled:opacity-60',
        )}
      >
        <UserRound size={18} aria-hidden />
        <span className="flex max-w-full items-center gap-0.5">
          <span className="truncate">{switchingTo ?? activeRole ?? '—'}</span>
          <ChevronDown size={10} aria-hidden className="shrink-0 opacity-70" />
        </span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="right" align="end" sideOffset={6} collisionPadding={8} className="z-50">
          <Menu.Popup
            aria-label="选择活动角色"
            className="min-w-52 rounded-lg border border-border bg-background p-1 text-sm text-foreground shadow-md outline-none"
          >
            <div className="px-2 py-1 text-[11px] text-muted-foreground">切换活动角色（同一账户）</div>
            {roles.map(role => {
              const current = role === activeRole
              return (
                <Menu.Item
                  key={role}
                  data-role-option={role}
                  disabled={busy || current}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-[highlighted]:bg-hover data-[disabled]:cursor-not-allowed data-[disabled]:opacity-60"
                  onClick={() => onRequestSwitch(role)}
                >
                  <span className="flex-1 truncate">{role}</span>
                  {current && <Check size={13} className="shrink-0 text-primary" aria-hidden />}
                </Menu.Item>
              )
            })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}

interface RoleSwitchDialogProps {
  target: LocalRole
  currentRole: LocalRole
  busy: boolean
  failure: RoleSwitchFailure | undefined
  onConfirm(): void
  onCancel(): void
}

export function RoleSwitchDialog({ target, currentRole, busy, failure, onConfirm, onCancel }: RoleSwitchDialogProps) {
  const titleId = useId()
  const descriptionId = useId()
  return (
    <Modal labelId={titleId} className="workspace-editor" onClose={() => { if (!busy) onCancel() }}>
      <div className="space-y-4">
        <h2 id={titleId} className="text-base font-semibold">切换角色</h2>
        <div id={descriptionId} className="space-y-2 text-sm text-muted-foreground">
          <p>
            将活动角色从 <span className="font-medium text-foreground">{currentRole}</span> 切换到{' '}
            <span className="font-medium text-foreground">{target}</span>。
          </p>
          <p className="text-xs">切换只改变同一账户的活动角色，不改变操作者身份。平台将按新角色能力裁决查询与操作；若当前页面失去权限，将返回工作台并提示。</p>
        </div>
        {failure && <p role="alert" className="rounded-lg border border-border bg-muted px-3 py-2 text-xs wrap-anywhere">{failure.message}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" data-initial-focus disabled={busy} onClick={onCancel}>取消</Button>
          <Button
            type="button"
            disabled={busy}
            aria-describedby={descriptionId}
            className="border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
            onClick={onConfirm}
          >
            {busy ? '正在切换…' : `切换到 ${target}`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
