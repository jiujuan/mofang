import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Search } from 'lucide-react'
import { Menu } from '@base-ui/react/menu'
import { Popover } from '@base-ui/react/popover'
import type { ModelCandidate } from '@mofang/contracts/public'
import { cn } from '../../lib/utils.js'
import { groupModelCandidates, resolveEffort } from './model-catalog.js'
import { describeAccess } from './task-intent.js'

interface ModelPickerProps {
  models: ModelCandidate[]
  selected: ModelCandidate | undefined
  effort: string
  disabled?: boolean
  onSelect(candidate: ModelCandidate): void
  onEffort(effort: string): void
}

const triggerButton = 'flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 data-[popup-open]:bg-hover data-[popup-open]:text-foreground'

const optionId = (baseId: string, binding: string) => `${baseId}-option-${binding.replace(/[^A-Za-z0-9_-]/g, '_')}`

function accessTag(model: ModelCandidate) {
  if (model.access.state === 'available') return undefined
  return model.access.state === 'cooldown' ? '冷却中' : '受限'
}

export function ModelPicker({ models, selected, effort, disabled, onSelect, onEffort }: ModelPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const searchRef = useRef<HTMLInputElement>(null)
  const baseId = useId()
  const listId = `${baseId}-models`
  const groups = useMemo(() => groupModelCandidates(models, query), [models, query])
  const options = useMemo(() => groups.flatMap(group => group.models), [groups])
  const effortOptions = selected?.effort_options ?? []
  const effortId = resolveEffort(selected, effort)
  const effortLabel = effortOptions.find(option => option.id === effortId)?.label

  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => searchRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open])

  useEffect(() => {
    if (!open) return
    const binding = options[activeIndex]?.model_binding_id
    if (binding) document.getElementById(optionId(baseId, binding))?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex, baseId, options])

  function changeOpen(next: boolean) {
    setOpen(next)
    if (!next) return
    setQuery('')
    const index = models.findIndex(item => item.model_binding_id === selected?.model_binding_id)
    setActiveIndex(index >= 0 ? index : 0)
  }

  function choose(model: ModelCandidate) {
    // Unavailable candidates stay visible with their reason but cannot become the submission target.
    if (model.access.state !== 'available') return
    onSelect(model)
    setOpen(false)
  }

  const modelLabel = selected?.selection.model_label ?? '模型选择'

  return (
    <div className={cn('inline-flex min-w-0 items-center text-sm', disabled && 'opacity-60')}>
      <Popover.Root open={open} onOpenChange={changeOpen}>
        <Popover.Trigger
          type="button"
          disabled={disabled}
          data-model-picker-trigger
          className={cn(triggerButton, 'max-w-64')}
          title={modelLabel}
        >
          <span className="truncate">{modelLabel}</span>
          {open ? <ChevronUp size={14} className="shrink-0" aria-hidden /> : <ChevronDown size={14} className="shrink-0" aria-hidden />}
        </Popover.Trigger>
        {effortOptions.length > 0 && (
          <Menu.Root>
            <Menu.Trigger
              type="button"
              aria-label={`推理档位：${effortLabel}`}
              className="ml-0.5 flex items-center gap-0.5 rounded-md px-1 py-1 text-xs text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary data-[popup-open]:bg-hover data-[popup-open]:text-foreground"
            >
              <span>{effortLabel}</span>
              <ChevronDown size={12} aria-hidden />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner side="top" align="end" sideOffset={6} className="z-50">
                <Menu.Popup className="min-w-24 rounded-lg border border-border bg-background p-1 text-xs text-foreground shadow-md outline-none">
                  {effortOptions.map(option => (
                    <Menu.Item
                      key={option.id}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-[highlighted]:bg-hover"
                      onClick={() => onEffort(option.id)}
                    >
                      <span className="flex-1">{option.label}</span>
                      {option.id === effortId && <Check size={12} className="shrink-0 text-primary" aria-hidden />}
                    </Menu.Item>
                  ))}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        )}
        <Popover.Portal>
          <Popover.Positioner side="top" align="start" sideOffset={6} collisionPadding={8} className="z-50">
            <Popover.Popup
              className="w-72 max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-background p-1.5 text-xs text-foreground shadow-lg outline-none"
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || !options.length) return
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setActiveIndex(index => (index + 1) % options.length)
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setActiveIndex(index => (index - 1 + options.length) % options.length)
                } else if (event.key === 'Home') {
                  event.preventDefault()
                  setActiveIndex(0)
                } else if (event.key === 'End') {
                  event.preventDefault()
                  setActiveIndex(options.length - 1)
                } else if (event.key === 'Enter') {
                  event.preventDefault()
                  const candidate = options[Math.min(activeIndex, options.length - 1)]
                  if (candidate) choose(candidate)
                }
              }}
            >
              <div className="relative">
                <Search size={14} className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  placeholder="搜索模型..."
                  aria-label="搜索模型"
                  role="combobox"
                  aria-expanded="true"
                  aria-controls={listId}
                  aria-autocomplete="list"
                  aria-activedescendant={options[activeIndex] ? optionId(baseId, options[activeIndex].model_binding_id) : undefined}
                  className="mb-1 w-full rounded-lg bg-transparent py-1.5 pr-2 pl-7 text-sm outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary"
                  onChange={event => {
                    setQuery(event.target.value)
                    setActiveIndex(0)
                  }}
                />
              </div>
              <div id={listId} role="listbox" aria-label="模型列表" className="max-h-80 overflow-y-auto">
                {groups.length === 0 && <p className="px-2 py-6 text-center text-muted-foreground">没有匹配的模型</p>}
                {groups.map(group => (
                  <div key={group.provider} role="group" aria-label={group.label}>
                    <div className="px-2 pt-2 pb-1 font-semibold text-muted-foreground">{group.label}</div>
                    {group.models.map(model => {
                      const index = options.indexOf(model)
                      const isSelected = selected?.model_binding_id === model.model_binding_id
                      const tag = accessTag(model)
                      const unavailable = model.access.state !== 'available'
                      const reason = unavailable ? describeAccess(model.access) : undefined
                      return (
                        <div
                          key={model.model_binding_id}
                          id={optionId(baseId, model.model_binding_id)}
                          role="option"
                          aria-selected={isSelected}
                          aria-disabled={unavailable || undefined}
                          title={reason}
                          className={cn(
                            'flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm',
                            unavailable ? 'cursor-not-allowed opacity-70' : 'cursor-pointer',
                            isSelected ? 'bg-selected' : index === activeIndex && 'bg-hover',
                            tag && 'text-muted-foreground',
                          )}
                          onMouseMove={() => setActiveIndex(index)}
                          onMouseDown={event => event.preventDefault()}
                          onClick={() => choose(model)}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{model.selection.model_label}</span>
                            {reason && <span className="mt-0.5 block text-[11px] text-muted-foreground wrap-anywhere">{reason}</span>}
                          </span>
                          {tag && <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{tag}</span>}
                          {isSelected && <Check size={14} className="shrink-0 text-primary" aria-hidden />}
                        </div>
                      )
                    })}
                  </div>
                ))}
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
