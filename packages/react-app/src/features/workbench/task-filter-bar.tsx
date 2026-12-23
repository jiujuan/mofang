// Sidebar task filter popover (status, Agent, time range) and removable selected-condition chips.
import { useState } from 'react'
import { ListFilter, X } from 'lucide-react'
import { Popover } from '@base-ui/react/popover'
import { taskFilterStatusSchema } from '@mofang/contracts/public'
import { Button } from '../../ui/button.js'
import { useNow } from '../../hooks/use-now.js'
import { cn } from '../../lib/utils.js'
import {
  fromDatetimeLocalValue, hasTaskFilters, invertedTimeRange, patchTaskFilter,
  taskExecutionStatusOptions, taskFilterChips, taskResultStatusOptions, taskStatusFilterLabels,
  timeRangeForPreset, timeFilterPresets, toDatetimeLocalValue,
  type TaskFilterAgentOption, type TaskFilterChipKey, type TaskFilterState, type TimeFilterPresetId,
} from './task-filter.js'

const inputClass = 'w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs outline-none focus-visible:outline-2 focus-visible:outline-primary'
const labelClass = 'block space-y-1 text-xs text-muted-foreground'

interface TaskFilterBarProps {
  filter: TaskFilterState
  agents: readonly TaskFilterAgentOption[]
  onChange(next: TaskFilterState): void
}

export function TaskFilterBar({ filter, agents, onChange }: TaskFilterBarProps) {
  const [open, setOpen] = useState(false)
  // Custom datetime-local edits stay in local drafts so an inverted range never wipes a valid bound mid-typing.
  const [afterDraft, setAfterDraft] = useState(() => toDatetimeLocalValue(filter.updated_after))
  const [beforeDraft, setBeforeDraft] = useState(() => toDatetimeLocalValue(filter.updated_before))
  const [preset, setPreset] = useState<TimeFilterPresetId | undefined>(undefined)
  const now = useNow(open, 30_000)
  const active = hasTaskFilters(filter)

  function changeOpen(next: boolean) {
    if (next) {
      setAfterDraft(toDatetimeLocalValue(filter.updated_after))
      setBeforeDraft(toDatetimeLocalValue(filter.updated_before))
      setPreset(undefined)
    }
    setOpen(next)
  }

  const selectStatus = (value: string) => {
    const parsed = taskFilterStatusSchema.safeParse(value)
    onChange(patchTaskFilter(filter, { status: parsed.success ? parsed.data : undefined }))
  }

  function applyCustomRange(nextAfter: string, nextBefore: string) {
    setAfterDraft(nextAfter)
    setBeforeDraft(nextBefore)
    const after = fromDatetimeLocalValue(nextAfter)
    const before = fromDatetimeLocalValue(nextBefore)
    if (invertedTimeRange(after, before)) return
    setPreset(undefined)
    const next: TaskFilterState = { ...filter }
    delete next.updated_after
    delete next.updated_before
    onChange(patchTaskFilter({ ...next, ...(after ? { updated_after: after } : {}), ...(before ? { updated_before: before } : {}) }, {}))
  }

  function choosePreset(id: TimeFilterPresetId) {
    setPreset(id)
    onChange(patchTaskFilter(filter, { updated_after: undefined, updated_before: undefined, ...timeRangeForPreset(id, now) }))
  }

  const customInvalid = invertedTimeRange(fromDatetimeLocalValue(afterDraft), fromDatetimeLocalValue(beforeDraft))
  const agentOptions = filter.agent_id && !agents.some(item => item.agent_id === filter.agent_id)
    ? [...agents, { agent_id: filter.agent_id, label: filter.agent_id }]
    : agents

  return (
    <Popover.Root open={open} onOpenChange={changeOpen}>
      <Popover.Trigger
        type="button"
        data-task-filter-trigger
        data-filter-active={active || undefined}
        aria-label="筛选任务"
        title="筛选任务（状态、Agent、时间）"
        className={cn(
          'grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary data-[popup-open]:bg-hover data-[popup-open]:text-foreground',
          active && 'bg-selected text-primary hover:bg-selected',
        )}
      >
        <ListFilter size={14} aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={6} collisionPadding={8} className="z-50">
          <Popover.Popup className="w-72 max-w-[calc(100vw-1rem)] space-y-3 rounded-xl border border-border bg-background p-3 text-xs text-foreground shadow-lg outline-none">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold">筛选任务</h3>
              <Button type="button" className="border-transparent bg-transparent px-1.5 py-0.5 text-[11px] text-muted-foreground"
                disabled={!active} onClick={() => onChange({})}>清除全部</Button>
            </div>

            <label className={labelClass}>
              <span>状态</span>
              <select
                aria-label="按状态筛选"
                data-filter-status
                className={inputClass}
                value={filter.status ?? ''}
                onChange={event => selectStatus(event.target.value)}
              >
                <option value="">全部状态</option>
                <optgroup label="执行状态">
                  {taskExecutionStatusOptions.map(value => (
                    <option key={value} value={value}>{taskStatusFilterLabels[value]}</option>
                  ))}
                </optgroup>
                <optgroup label="任务结果">
                  {taskResultStatusOptions.map(value => (
                    <option key={value} value={value}>{taskStatusFilterLabels[value]}</option>
                  ))}
                </optgroup>
              </select>
            </label>

            <label className={labelClass}>
              <span>Agent</span>
              <select
                aria-label="按 Agent 筛选"
                data-filter-agent
                className={inputClass}
                value={filter.agent_id ?? ''}
                onChange={event => onChange(patchTaskFilter(filter, { agent_id: event.target.value || undefined }))}
              >
                <option value="">全部 Agent</option>
                {agentOptions.map(option => (
                  <option key={option.agent_id} value={option.agent_id}>{option.label}</option>
                ))}
              </select>
            </label>

            <fieldset className="space-y-1.5">
              <legend className="text-xs text-muted-foreground">时间范围</legend>
              <div className="flex flex-wrap gap-1" data-filter-time-presets>
                {timeFilterPresets.map(option => {
                  const selected = option.id === 'all' ? !filter.updated_after && !filter.updated_before : preset === option.id
                  return (
                    <Button
                      key={option.id}
                      type="button"
                      aria-pressed={selected}
                      data-time-preset={option.id}
                      onClick={() => choosePreset(option.id)}
                      className={cn('border px-2 py-1 text-[11px]', selected ? 'border-primary bg-selected text-primary' : 'border-border bg-background')}
                    >
                      {option.label}
                    </Button>
                  )
                })}
              </div>
              <label className={labelClass}>
                <span>更新时间晚于</span>
                <input type="datetime-local" aria-label="更新时间起点" data-filter-after className={inputClass}
                  value={afterDraft} onChange={event => applyCustomRange(event.target.value, beforeDraft)} />
              </label>
              <label className={labelClass}>
                <span>更新时间早于</span>
                <input type="datetime-local" aria-label="更新时间终点" data-filter-before className={inputClass}
                  value={beforeDraft} onChange={event => applyCustomRange(afterDraft, event.target.value)} />
              </label>
              {customInvalid && <p role="alert" className="text-[11px] text-red-600">开始时间不能晚于结束时间</p>}
            </fieldset>

            <div className="flex justify-end">
              <Button type="button" className="px-3 py-1 text-xs" onClick={() => setOpen(false)}>完成</Button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

interface TaskFilterChipListProps {
  filter: TaskFilterState
  agents?: readonly TaskFilterAgentOption[]
  onClear(key: TaskFilterChipKey): void
}

export function TaskFilterChipList({ filter, agents = [], onClear }: TaskFilterChipListProps) {
  const chips = taskFilterChips(filter, agents)
  if (!chips.length) return null
  return (
    <ul aria-label="已选筛选条件" data-task-filter-chips className="flex flex-wrap gap-1 px-1 pb-2">
      {chips.map(chip => (
        <li key={chip.key}>
          <Button
            type="button"
            data-filter-chip={chip.key}
            title={`清除${chip.label}`}
            aria-label={`清除筛选：${chip.label}`}
            onClick={() => onClear(chip.key)}
            className="gap-1 rounded-full border border-primary/30 bg-selected px-2 py-0.5 text-[11px] font-normal text-primary hover:bg-selected"
          >
            <span className="max-w-44 truncate">{chip.label}</span>
            <X size={11} aria-hidden />
          </Button>
        </li>
      ))}
    </ul>
  )
}
