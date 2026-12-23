// Shared search box with a clear button and optional trailing control (the filter popover) for both sidebars.
import { Search, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '../../ui/button.js'

interface TaskSearchFieldProps {
  value: string
  onChange(value: string): void
  trailing?: ReactNode
}

export function TaskSearchField({ value, onChange, trailing }: TaskSearchFieldProps) {
  return (
    <div className="flex items-center gap-1">
      <div className="relative min-w-0 flex-1">
        <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input
          type="search"
          value={value}
          onChange={event => onChange(event.target.value)}
          placeholder="搜索任务标题、编号或 Agent"
          aria-label="搜索任务"
          data-task-search
          className="w-full rounded-lg bg-hover py-1.5 pr-7 pl-7 text-xs outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-search-cancel-button]:hidden"
        />
        {!!value && (
          <Button type="button" data-search-clear aria-label="清除搜索" title="清除搜索"
            className="absolute top-1/2 right-2 size-5 -translate-y-1/2 border-transparent bg-transparent p-0 text-muted-foreground hover:bg-hover hover:text-foreground"
            onClick={() => onChange('')}>
            <X size={14} aria-hidden />
          </Button>
        )}
      </div>
      {trailing}
    </div>
  )
}
