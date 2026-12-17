// Shared global navigation rail: workbench workspace controls or the admin return entry, plus the admin destination
// and the bottom role switcher. Both the workbench and admin shells mount this same rail.
import type { ReactNode } from 'react'
import { Settings2 } from 'lucide-react'
import { cn } from '../lib/utils.js'
import { MofangLogo } from '../ui/mofang-logo.js'

interface AppRailProps {
  mode: 'workbench' | 'admin'
  canAdmin: boolean
  onAdmin(): void
  onWorkbench?(): void
  roleSwitcher: ReactNode
  children?: ReactNode
}

const railButton = 'grid size-9 place-items-center rounded-lg text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary'
const railSelected = 'grid size-9 place-items-center rounded-lg bg-selected text-primary'

export function AppRail({ mode, canAdmin, onAdmin, onWorkbench, roleSwitcher, children }: AppRailProps) {
  return (
    <nav aria-label="全局导航" className="workbench-rail">
      {children ?? (mode === 'admin' && onWorkbench && (
        <button
          type="button"
          className={railButton}
          aria-label="返回工作台"
          title="返回工作台"
          onClick={onWorkbench}
        >
          <MofangLogo size={24} />
        </button>
      ))}
      <div className="mt-auto flex w-full flex-col items-center gap-2">
        {canAdmin && (mode === 'admin' ? (
          <span className={railSelected} title="管理" aria-current="page">
            <Settings2 size={20} aria-hidden />
            <span className="sr-only">管理</span>
          </span>
        ) : (
          <button
            type="button"
            className={cn(railButton)}
            aria-label="管理"
            title="管理"
            onClick={onAdmin}
          >
            <Settings2 size={20} aria-hidden />
          </button>
        ))}
        {roleSwitcher}
      </div>
    </nav>
  )
}
