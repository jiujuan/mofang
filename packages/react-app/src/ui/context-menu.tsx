// Context menu: a cursor-anchored popup driven by controlled open state.
// Owns only the popup mechanism (positioning, dismissal, keyboard); callers supply actions and gating.
import { Menu } from '@base-ui/react/menu'
import type { ReactNode } from 'react'

export interface ContextMenuAction {
  key: string
  label: string
  icon: ReactNode
  onSelect(): void
}

export interface ContextMenuPoint {
  x: number
  y: number
}

interface ContextMenuProps {
  marker: string
  open: boolean
  point: ContextMenuPoint
  actions: readonly ContextMenuAction[]
  onOpenChange(open: boolean): void
}

const itemClass = 'flex items-center gap-2 rounded-lg px-2.5 py-2 outline-none select-none data-[highlighted]:bg-hover'

export function ContextMenu({ marker, open, point, actions, onOpenChange }: ContextMenuProps) {
  // A zero-size virtual anchor at the cursor keeps the popup at the right-click point.
  const anchor = {
    getBoundingClientRect: () => DOMRect.fromRect({ x: point.x, y: point.y, width: 0, height: 0 }),
  }
  return (
    <Menu.Root open={open} onOpenChange={onOpenChange}>
      <Menu.Portal>
        <Menu.Positioner anchor={anchor} positionMethod="fixed" side="bottom" align="start" collisionPadding={8} className="z-50">
          <Menu.Popup
            data-context-menu={marker}
            className="min-w-36 rounded-xl border border-border bg-background p-1.5 text-sm text-foreground shadow-lg outline-none"
          >
            {actions.map(action => (
              <Menu.Item
                key={action.key}
                data-context-menu-item={action.key}
                className={itemClass}
                onClick={action.onSelect}
              >
                {action.icon}
                <span>{action.label}</span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
