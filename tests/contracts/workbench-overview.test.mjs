// Contract tests for task status/agent/time filters and workbench.overview DTOs, enums and HTTP mappings.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as api from '@mofang/contracts/public'
import v1 from '../fixtures/contracts/v1.json' with { type: 'json' }

test('task filters combine with search and stay backward compatible with unfiltered v1 queries', () => {
  const list = api.listTasksOperation.input
  const recent = api.recentTasksOperation.input
  assert.deepEqual(list.parse(v1.listTasksFilteredQuery), v1.listTasksFilteredQuery)
  assert.deepEqual(recent.parse(v1.recentTasksFilteredQuery), v1.recentTasksFilteredQuery)
  assert.deepEqual(list.parse({ workspace_id: 'W-3', query: '表格' }), { workspace_id: 'W-3', query: '表格' })
  assert.deepEqual(recent.parse({}), {})

  for (const status of [...api.executionStates, ...api.taskResultSchema.options]) {
    assert.equal(list.safeParse({ workspace_id: 'W-3', status }).success, true, status)
  }
  for (const bad of [
    { status: 'bogus' }, { status: '' }, { status: ['Running'] },
    { agent_id: '' }, { agent_id: 'has space' },
    { updated_after: 'yesterday' }, { updated_before: '2026-12-14' },
    { updated_after: '2026-12-16T00:00:00.000Z', updated_before: '2026-12-15T00:00:00.000Z' },
    { owner_id: 'U-other' }, { unknown_filter: true },
  ]) {
    assert.equal(list.safeParse({ workspace_id: 'W-3', ...bad }).success, false, JSON.stringify(bad))
    assert.equal(recent.safeParse({ ...bad }).success, false, JSON.stringify(bad))
  }
})

test('task list item agent_id is optional for older readers and preserved when present', () => {
  const item = api.taskListItemSchema.parse(v1.workbenchOverview.recent.items[0])
  assert.equal(item.agent_id, 'pi')
  const older = Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'agent_id'))
  assert.deepEqual(api.taskListItemSchema.parse(older), older)
})

test('workbench overview operation, HTTP mapping and DTO round-trip v1 sample', () => {
  assert.equal(api.workbenchOverviewOperation.name, 'workbench.overview')
  assert.equal(api.workbenchOverviewOperation.kind, 'query')
  assert.equal(api.workbenchOverviewOperation.idempotency, 'none')
  assert.deepEqual(api.workbenchOverviewOperation.input.parse({}), {})
  assert.deepEqual(api.workbenchOverviewOperation.output.parse(v1.workbenchOverview), v1.workbenchOverview)
  assert.equal(api.workbenchOverviewHttp.method, 'GET')
  assert.equal(api.workbenchOverviewHttp.path, '/api/v1/workbench/overview')
  assert.equal(api.workbenchOverviewHttp.successStatus, 200)
})

test('workbench overview rejects out-of-scope roles, unknown modules, bad targets and oversized metrics', () => {
  const result = api.workbenchOverviewOperation.output
  assert.equal(result.safeParse({ ...v1.workbenchOverview, actor_id: 'U-other' }).success, false)
  assert.equal(result.safeParse({ ...v1.workbenchOverview, unknown: 1 }).success, false)
  for (const modules of [
    [{ ...v1.workbenchOverview.modules[0], module: 'secrets' }],
    [{ ...v1.workbenchOverview.modules[0], status: 'offline' }],
    [{ ...v1.workbenchOverview.modules[0], metrics: [{ label: '仅一个', value: 1 }] }],
    [{ ...v1.workbenchOverview.modules[0], metrics: [{ label: '负值', value: -1 }, { label: 'B', value: 1 }] }],
    [{ ...v1.workbenchOverview.modules[0], target: { kind: 'admin', section: 'secrets' } }],
    [{ ...v1.workbenchOverview.modules[0], target: { kind: 'external', url: 'https://example.com' } }],
  ]) {
    assert.equal(result.safeParse({ ...v1.workbenchOverview, modules }).success, false)
  }
  for (const bad of [{ tab: 'abnormal' }, { limit: 0 }, { limit: 101 }, { cursor: 'bad cursor' }]) {
    assert.equal(api.workbenchOverviewOperation.input.safeParse(bad).success, false)
  }
})
