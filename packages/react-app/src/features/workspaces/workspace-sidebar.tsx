import { Folder, FolderOpen, Pencil, Plus } from 'lucide-react'
import { cn } from '../../lib/utils.js'
import { Button } from '../../ui/button.js'
import type { WorkspaceListItem } from './use-workspaces.js'

interface WorkspaceSidebarProps {
  workspaces: WorkspaceListItem[] | undefined
  refreshing: boolean
  selected: WorkspaceListItem | undefined
  onSelect(id: string): void
  onRename(workspace: WorkspaceListItem): void
  onNewTask(): void
}

export function WorkspaceSidebar({ workspaces, refreshing, selected, onSelect, onRename, onNewTask }: WorkspaceSidebarProps) {
  return (
    <div className="min-h-0 flex-1 overflow-auto px-2 pt-3 pb-4">
      {!!workspaces?.length && (
        <ul aria-label="工作空间列表" aria-busy={refreshing} className="space-y-1">
          {workspaces.map(item => {
            const active = item.workspace_id === selected?.workspace_id
            const Icon = active ? FolderOpen : Folder
            return (
              <li key={item.workspace_id} className={cn('flex min-w-0 items-center gap-0.5 rounded-md px-1', active && 'bg-selected')}>
                <Button
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  data-workspace-id={item.workspace_id}
                  className={cn('h-9 min-w-0 flex-1 justify-start gap-2 border-transparent bg-transparent px-1.5 py-0', active && 'font-medium text-primary hover:bg-selected')}
                  title={item.name}
                  onClick={() => onSelect(item.workspace_id)}
                >
                  <Icon size={16} className="shrink-0" aria-hidden />
                  <span className="truncate">{item.name}</span>
                </Button>
                <Button
                  type="button"
                  className="size-7 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground"
                  title="工作空间改名"
                  aria-label={`重命名工作空间 ${item.name}`}
                  onClick={() => onRename(item)}
                >
                  <Pencil size={14} aria-hidden />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {selected && (
        <section aria-label="当前空间的任务" className="mt-5 space-y-2 border-t border-border px-1 pt-3">
          <h3 className="px-1 text-xs font-semibold text-muted-foreground">任务</h3>
          <Button type="button" className="w-full justify-start border-transparent bg-transparent px-1.5 py-1.5" onClick={onNewTask}>
            <Plus size={15} aria-hidden />新任务
          </Button>
          <p className="px-1.5 text-xs text-muted-foreground">{selected.task_count ? `已保存 ${selected.task_count} 个任务` : '暂无任务'}</p>
        </section>
      )}
    </div>
  )
}
