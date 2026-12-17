// Composer add menu: the round "+" trigger in task composers that opens a dedicated popup of attachment and future capability entries.
import { Menu } from '@base-ui/react/menu'
import {
  ChevronRight, FileText, Link2, Loader2, Minimize2, Paperclip, Plus, Puzzle, Sparkles,
} from 'lucide-react'
import { cn } from '../../lib/utils.js'

interface ComposerAddMenuProps {
  ariaLabel: string
  title?: string
  busy?: boolean
  disabled?: boolean
  onAddFiles(): void
}

const defaultTitle = '添加受控资料（csv、tsv、txt、md、json、pdf）'

const itemClass = 'flex items-center gap-2 rounded-lg px-2.5 py-2 outline-none select-none data-[highlighted]:bg-hover data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50'
const separatorClass = 'my-1 h-px bg-border'

// Only "添加文件" is wired; the remaining entries stay disabled with a hint until their features ship.
export function ComposerAddMenu({ ariaLabel, title = defaultTitle, busy = false, disabled = false, onAddFiles }: ComposerAddMenuProps) {
  const blocked = disabled || busy
  return (
    <Menu.Root>
      <Menu.Trigger
        type="button"
        disabled={blocked}
        aria-label={ariaLabel}
        title={busy ? '正在上传附件…' : title}
        className={cn(
          'inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-foreground/70 hover:bg-hover',
          'focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60',
          'data-[popup-open]:bg-hover data-[popup-open]:text-foreground',
        )}
      >
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Plus size={16} aria-hidden />}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="start" sideOffset={6} collisionPadding={8} className="z-50">
          <Menu.Popup
            data-composer-add-menu
            className="min-w-56 rounded-xl border border-border bg-background p-1.5 text-sm text-foreground shadow-lg outline-none"
          >
            <Menu.Item
              data-menu-item="add-file"
              disabled={blocked}
              className={itemClass}
              onClick={onAddFiles}
            >
              <Paperclip size={16} className="shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex-1 truncate">添加文件</span>
            </Menu.Item>
            <Menu.Item
              data-menu-item="add-space-file"
              disabled
              title="资料空间将在后续版本开放"
              className={itemClass}
            >
              <FileText size={16} className="shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex-1 truncate">从资料空间添加文件</span>
            </Menu.Item>
            <Menu.Item
              data-menu-item="skills"
              disabled
              title="技能中心将在后续版本开放"
              className={itemClass}
            >
              <Sparkles size={16} className="shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex-1 truncate">技能</span>
              <ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden />
            </Menu.Item>
            <Menu.Item
              data-menu-item="plugins"
              disabled
              title="插件中心将在后续版本开放"
              className={itemClass}
            >
              <Puzzle size={16} className="shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex-1 truncate">插件</span>
              <ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden />
            </Menu.Item>
            <Menu.Separator className={separatorClass} />
            <Menu.Item
              data-menu-item="compress"
              disabled
              title="压缩将在后续版本开放"
              className={itemClass}
            >
              <Minimize2 size={16} className="shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex-1 truncate">压缩</span>
            </Menu.Item>
            <Menu.Separator className={separatorClass} />
            <Menu.Item
              data-menu-item="env"
              disabled
              title="环境变量将在后续版本开放"
              className={itemClass}
            >
              <Link2 size={16} className="shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex-1 truncate">环境变量</span>
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
