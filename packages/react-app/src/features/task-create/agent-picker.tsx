// Agent selector menu: lists published agents with their engine badge and selection state.
import { Bot, Check, ChevronDown } from 'lucide-react'
import { Menu } from '@base-ui/react/menu'
import { cn } from '../../lib/utils.js'

export interface AgentOption {
  id: string
  label: string
  engine?: string
}

interface AgentPickerProps {
  agents: AgentOption[]
  selected: string | undefined
  disabled?: boolean
  onSelect(agent: string): void
}

export function agentName(label: string) {
  return label.endsWith(' Agent') ? label : `${label} Agent`
}

export function AgentPicker({ agents, selected, disabled, onSelect }: AgentPickerProps) {
  const current = agents.find(agent => agent.id === selected) ?? agents[0]
  return (
    <Menu.Root>
      <Menu.Trigger
        type="button"
        disabled={disabled || !agents.length}
        aria-label={`Agent：${current ? agentName(current.label) : '未选择'}`}
        className={cn(
          'flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground',
          'hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary',
          'data-[popup-open]:bg-hover data-[popup-open]:text-foreground disabled:cursor-not-allowed disabled:opacity-60',
        )}
      >
        <Bot size={16} className="shrink-0" aria-hidden />
        <span className="max-w-40 truncate">{current ? agentName(current.label) : '选择 Agent'}</span>
        {current?.engine && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{current.engine}</span>}
        <ChevronDown size={14} className="shrink-0" aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="start" sideOffset={6} className="z-50">
          <Menu.Popup className="min-w-52 rounded-lg border border-border bg-background p-1 text-sm text-foreground shadow-md outline-none">
            {agents.map(agent => (
              <Menu.Item
                key={agent.id}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-[highlighted]:bg-hover"
                onClick={() => onSelect(agent.id)}
              >
                <Bot size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                <span className="flex-1 truncate">{agentName(agent.label)}</span>
                {agent.engine && <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{agent.engine}</span>}
                {agent.id === current?.id && <Check size={12} className="shrink-0 text-primary" aria-hidden />}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
