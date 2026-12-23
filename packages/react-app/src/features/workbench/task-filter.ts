// Pure task filter model for the sidebar: normalization, query payload mapping, removable chips and time presets.
import {
  listTasksInputSchema, taskFilterStatusSchema, type TaskFilterStatus,
} from '@mofang/contracts/public'
import { executionLabels, taskResultLabels } from '../../lib/status-presentation.js'

export interface TaskFilterState {
  status?: TaskFilterStatus | undefined
  agent_id?: string | undefined
  updated_after?: string | undefined
  updated_before?: string | undefined
}

export interface TaskFilterAgentOption {
  agent_id: string
  label: string
}

export type TaskFilterChipKey = 'status' | 'agent_id' | 'time'

export interface TaskFilterChip {
  key: TaskFilterChipKey
  label: string
}

export const taskStatusFilterLabels: Record<TaskFilterStatus, string> = {
  ...executionLabels,
  ...taskResultLabels,
}

export const taskExecutionStatusOptions = Object.keys(executionLabels).map(key => taskFilterStatusSchema.parse(key))
export const taskResultStatusOptions = Object.keys(taskResultLabels).map(key => taskFilterStatusSchema.parse(key))

export const timeFilterPresets = [
  { id: 'all', label: '全部时间' },
  { id: '1h', label: '最近 1 小时' },
  { id: '24h', label: '最近 24 小时' },
  { id: '7d', label: '最近 7 天' },
] as const

export type TimeFilterPresetId = typeof timeFilterPresets[number]['id']

const presetDurations: Record<Exclude<TimeFilterPresetId, 'all'>, number> = {
  '1h': 3_600_000,
  '24h': 86_400_000,
  '7d': 604_800_000,
}

export function timeRangeForPreset(preset: TimeFilterPresetId, now: number): Pick<TaskFilterState, 'updated_after'> {
  if (preset === 'all') return {}
  return { updated_after: new Date(now - presetDurations[preset]).toISOString() }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validTimeBound(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const schema = listTasksInputSchema.shape.updated_after
  const parsed = schema.safeParse(value)
  return parsed.success && parsed.data !== undefined ? parsed.data : undefined
}

// Sanitizes values read from the session store before they enter query keys or network payloads.
export function normalizeTaskFilter(value: unknown): TaskFilterState {
  if (!isRecord(value)) return {}
  const status = taskFilterStatusSchema.safeParse(value.status)
  const agent = typeof value.agent_id === 'string' ? value.agent_id.trim() : ''
  const after = validTimeBound(value.updated_after)
  const before = validTimeBound(value.updated_before)
  const validRange = after !== undefined && before !== undefined ? Date.parse(after) <= Date.parse(before) : true

  return {
    ...(status.success ? { status: status.data } : {}),
    ...(agent && !/\s/.test(agent) ? { agent_id: agent } : {}),
    ...(validRange && after !== undefined ? { updated_after: after } : {}),
    ...(validRange && before !== undefined ? { updated_before: before } : {}),
  }
}

// Stable, explicit-key payload for both PlatformClient calls and React Query keys.
export function toTaskFilterInput(filter: TaskFilterState): TaskFilterState {
  return normalizeTaskFilter(filter)
}

export function hasTaskFilters(filter: TaskFilterState): boolean {
  const clean = normalizeTaskFilter(filter)
  return clean.status !== undefined || clean.agent_id !== undefined ||
    clean.updated_after !== undefined || clean.updated_before !== undefined
}

export function patchTaskFilter(current: TaskFilterState, patch: Partial<TaskFilterState>): TaskFilterState {
  return normalizeTaskFilter({ ...current, ...patch })
}

export function clearTaskFilterKey(current: TaskFilterState, key: TaskFilterChipKey): TaskFilterState {
  const next: TaskFilterState = { ...current }
  if (key === 'status') delete next.status
  else if (key === 'agent_id') delete next.agent_id
  else {
    delete next.updated_after
    delete next.updated_before
  }
  return next
}

// Local timestamp formatter shared by chips and unit tests; avoids leaking raw ISO strings into narrow chips.
export function formatFilterTime(iso: string): string {
  const date = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function taskFilterChips(
  filter: TaskFilterState, agents: readonly TaskFilterAgentOption[] = [],
): TaskFilterChip[] {
  const clean = normalizeTaskFilter(filter)
  const chips: TaskFilterChip[] = []
  if (clean.status !== undefined) {
    chips.push({ key: 'status', label: `状态：${taskStatusFilterLabels[clean.status]}` })
  }
  if (clean.agent_id !== undefined) {
    const agent = agents.find(option => option.agent_id === clean.agent_id)
    chips.push({ key: 'agent_id', label: `Agent：${agent?.label ?? clean.agent_id}` })
  }
  const after = clean.updated_after
  const before = clean.updated_before
  if (after !== undefined && before !== undefined) {
    chips.push({ key: 'time', label: `时间：${formatFilterTime(after)} ~ ${formatFilterTime(before)}` })
  } else if (after !== undefined) {
    chips.push({ key: 'time', label: `时间：${formatFilterTime(after)} 起` })
  } else if (before !== undefined) {
    chips.push({ key: 'time', label: `时间：至 ${formatFilterTime(before)}` })
  }
  return chips
}

export function invertedTimeRange(after: string | undefined, before: string | undefined): boolean {
  return after !== undefined && before !== undefined && Date.parse(after) > Date.parse(before)
}

// Converts an ISO timestamp into the value format expected by <input type="datetime-local">.
export function toDatetimeLocalValue(iso: string | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function fromDatetimeLocalValue(value: string): string | undefined {
  if (!value) return undefined
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}
