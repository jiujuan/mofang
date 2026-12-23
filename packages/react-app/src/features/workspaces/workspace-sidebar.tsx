import { ChevronDown, ChevronRight, EllipsisVertical, Folder, FolderOpen, Pencil, Plus, Search, X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Menu } from '@base-ui/react/menu'
import { cn } from '../../lib/utils.js'
import { Button } from '../../ui/button.js'
import type { WorkspaceListItem } from './use-workspaces.js'

const actionButton = 'size-6 shrink-0 border-transparent bg-transparent px-0 py-0 text-muted-foreground hover:bg-hover hover:text-foreground'

interface WorkspaceSidebarProps {
  workspaces: WorkspaceListItem[] | undefined
  refreshing: boolean
  selected: WorkspaceListItem | undefined
  expanded(id: string): boolean
  onSelect(id: string): void
  onRename(workspace: WorkspaceListItem): void
  workspacesCollapsed: boolean
  onNewTask(workspaceId: string): void
  tasks(workspaceId: string): ReactNode
  recent: ReactNode
  searchValue: string
  onSearchChange(value: string): void
  searchTrailing?: ReactNode
  filterChips?: ReactNode
}

export function WorkspaceSidebar({
  workspaces, refreshing, selected, expanded, workspacesCollapsed, onSelect, onRename, onNewTask, tasks, recent,
  searchValue, onSearchChange, searchTrailing, filterChips,
}: WorkspaceSidebarProps) {
  const [recentCollapsed, setRecentCollapsed] = useState(false)
  return (
    <div className="workbench-sidebar-scroll min-h-0 flex-1 overflow-auto px-1 pt-1 pb-4">
      <div className="px-1 pb-2">
        <div className="flex items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              type="search"
              value={searchValue}
              onChange={event => onSearchChange(event.target.value)}
              placeholder="搜索任务标题、编号或 Agent"
              aria-label="搜索任务"
              data-task-search
              className="w-full rounded-lg bg-hover py-1.5 pr-7 pl-7 text-xs outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-search-cancel-button]:hidden"
            />
            {!!searchValue && (
              <Button type="button" data-search-clear aria-label="清除搜索" title="清除搜索"
                className="absolute top-1/2 right-2 size-5 -translate-y-1/2 border-transparent bg-transparent p-0 text-muted-foreground hover:bg-hover hover:text-foreground"
                onClick={() => onSearchChange('')}>
                <X size={14} aria-hidden />
              </Button>
            )}
          </div>
          {searchTrailing}
        </div>
        {filterChips}
      </div>
      {!!workspaces?.length && !workspacesCollapsed && (
        <ul id="workspace-list" aria-label="工作空间列表" aria-busy={refreshing} className="space-y-0.5">
          {workspaces.map(item => {
            const active = item.workspace_id === selected?.workspace_id
            const open = expanded(item.workspace_id)
            const Icon = open ? FolderOpen : Folder
            return (
              <li key={item.workspace_id} className="min-w-0 rounded-md">
                <div className="flex min-w-0 items-center gap-0.5 px-1">
                  <Button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    aria-expanded={open}
                    aria-controls={open ? `workspace-tasks-${item.workspace_id}` : undefined}
                    data-workspace-id={item.workspace_id}
                    className={cn('h-7 min-w-0 flex-1 justify-start gap-2 border-transparent bg-transparent px-1.5 py-0 text-xs hover:bg-hover', active && 'font-medium text-primary')}
                    title={item.name}
                    onClick={() => onSelect(item.workspace_id)}
                  >
                    <Icon size={16} className="shrink-0" aria-hidden />
                    <span className="truncate">{item.name}</span>
                  </Button>
                  <Button
                    type="button"
                    className={actionButton}
                    title={`在 ${item.name} 新建任务`}
                    aria-label={`在 ${item.name} 新建任务`}
                    onClick={() => onNewTask(item.workspace_id)}
                  >
                    <Plus size={14} aria-hidden />
                  </Button>
                  <WorkspaceMenu name={item.name} onRename={() => onRename(item)} />
                </div>
                {open && (
                  <div id={`workspace-tasks-${item.workspace_id}`} className="pb-1" aria-label={`${item.name} 的任务`}>
                    {tasks(item.workspace_id)}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {recent && (
        <section aria-label="最近任务" className="mt-4">
          <h3>
            <button
              type="button"
              aria-expanded={!recentCollapsed}
              aria-controls="recent-task-list"
              className="flex h-7 w-full items-center gap-1 rounded-lg px-1.5 text-[10px] font-semibold hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary"
              onClick={() => setRecentCollapsed(value => !value)}
            >
              <span>最近</span>
              {recentCollapsed
                ? <ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                : <ChevronDown size={14} className="shrink-0 text-muted-foreground" aria-hidden />}
            </button>
          </h3>
          {!recentCollapsed && <div id="recent-task-list" className="mt-1">{recent}</div>}
        </section>
      )}
    </div>
  )
}

function WorkspaceMenu({ name, onRename }: { name: string, onRename(): void }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [container, setContainer] = useState<HTMLElement>()
  return (
    <Menu.Root onOpenChange={open => { if (open) setContainer(trigger.current?.closest('dialog') ?? document.body) }}>
      <Menu.Trigger
        ref={trigger}
        type="button"
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg border-0 bg-transparent p-0 text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary data-[popup-open]:bg-hover data-[popup-open]:text-foreground"
        title="更多操作"
        aria-label={`${name} 的更多操作`}
      >
        <EllipsisVertical size={14} aria-hidden />
      </Menu.Trigger>
      {container && (
        <Menu.Portal container={container}>
          <Menu.Positioner sideOffset={4} align="end" className="z-50">
            <Menu.Popup className="min-w-36 rounded-lg border border-border bg-white p-1 text-xs text-foreground shadow-md outline-none">
              <Menu.Item className="flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 outline-none select-none data-[highlighted]:bg-hover" onClick={onRename}>
                <Pencil size={12} aria-hidden />修改工作空间
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      )}
    </Menu.Root>
  )
}
