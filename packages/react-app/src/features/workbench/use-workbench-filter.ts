// Session-backed search, task filter and overview tab state shared by the overview and workspace pages.
// Keeping it in the account-scoped session store above the page subtree lets conditions survive navigation and role remounts.
import { useEffect, useMemo, useState } from 'react'
import { workbenchOverviewTabSchema, type WorkbenchOverviewTab } from '@mofang/contracts/public'
import { useSessionState } from '../../state/session-store.js'
import { normalizeTaskSearch } from '../task-detail/index.js'
import {
  clearTaskFilterKey, hasTaskFilters, normalizeTaskFilter, toTaskFilterInput,
  type TaskFilterChipKey, type TaskFilterState,
} from './task-filter.js'

export function useWorkbenchFilter() {
  const [storedFilter, setStoredFilter] = useSessionState<TaskFilterState>('workbench:task-filters', {})
  const [storedOverviewTab, setStoredOverviewTab] = useSessionState<string>('workbench:overview-tab', 'all')
  const [searchDraft, setSearchDraft] = useSessionState<string>('workbench:task-search', '')
  const [search, setSearch] = useState<string | undefined>(undefined)
  const taskFilter = useMemo(() => normalizeTaskFilter(storedFilter), [storedFilter])
  const filterInput = useMemo(() => toTaskFilterInput(taskFilter), [taskFilter])
  const filterActive = hasTaskFilters(taskFilter)
  const overviewTab: WorkbenchOverviewTab = workbenchOverviewTabSchema.safeParse(storedOverviewTab).data ?? 'all'

  // Debounce the raw input so each keystroke does not dispatch a list query; invalid input keeps the previous result.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(normalizeTaskSearch(searchDraft)), 250)
    return () => clearTimeout(timer)
  }, [searchDraft])

  return {
    searchDraft,
    setSearchDraft,
    search,
    taskFilter,
    filterInput,
    filterActive,
    overviewTab,
    setFilter(next: TaskFilterState) { setStoredFilter(normalizeTaskFilter(next)) },
    clearFilter(key: TaskFilterChipKey) { setStoredFilter(clearTaskFilterKey(taskFilter, key)) },
    setOverviewTab(tab: WorkbenchOverviewTab) { setStoredOverviewTab(tab) },
  }
}
