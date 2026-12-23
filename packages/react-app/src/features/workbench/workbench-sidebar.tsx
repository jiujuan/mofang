// Sidebar of the workbench overview page: task search, status/Agent/time filters and recent tasks.
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { TaskFilterBar, TaskFilterChipList } from './task-filter-bar.js'
import { TaskSearchField } from './task-search-field.js'
import type { TaskFilterAgentOption, TaskFilterChipKey, TaskFilterState } from './task-filter.js'

interface WorkbenchSidebarProps {
  searchValue: string
  onSearchChange(value: string): void
  filter: TaskFilterState
  agents: readonly TaskFilterAgentOption[]
  onFilterChange(next: TaskFilterState): void
  onClearFilter(key: TaskFilterChipKey): void
  recent: ReactNode
  workspaces?: ReactNode
}

export function WorkbenchSidebar({
  searchValue, onSearchChange, filter, agents, onFilterChange, onClearFilter, recent, workspaces,
}: WorkbenchSidebarProps) {
  const [recentCollapsed, setRecentCollapsed] = useState(false)
  return (
    <div className="workbench-sidebar-scroll min-h-0 flex-1 overflow-auto px-1 pt-1 pb-4">
      <div className="px-1 pb-2">
        <TaskSearchField
          value={searchValue}
          onChange={onSearchChange}
          trailing={<TaskFilterBar filter={filter} agents={agents} onChange={onFilterChange} />}
        />
        <TaskFilterChipList filter={filter} agents={agents} onClear={onClearFilter} />
      </div>
      {workspaces}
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
