// Guard tests: SQLite repositories must stay free of business-rule literals moved into domain plans.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { URL } from 'node:url'

const readSource = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

const deliveriesRepo = readSource('packages/storage/src/sqlite/deliveries-repo.ts')
const approvalsRepo = readSource('packages/storage/src/sqlite/approvals-repo.ts')
const tasksRepo = readSource('packages/storage/src/sqlite/tasks-repo.ts')

function assertAbsent(source, tokens, label) {
  for (const token of tokens) {
    assert.equal(source.includes(token), false, `${label} must not contain ${JSON.stringify(token)}`)
  }
}

test('deliveries repository persists domain plans without delivery rule literals', () => {
  assertAbsent(deliveriesRepo, [
    'candidate_persistence_failed',
    'publish_failed',
    'settled_with_final_answer',
    'allowed_actions',
    'digest_verified:',
    "status: 'delivered'",
    'export function mediaTypeOf',
  ], 'deliveries-repo.ts')
})

test('approvals repository does not hardcode terminal approval reasons', () => {
  assertAbsent(approvalsRepo, ['approval_timed_out', 'execution_stopped'], 'approvals-repo.ts')
})

test('tasks repository does not assemble the initial event or start command', () => {
  assertAbsent(tasksRepo, ['task.accepted', "dedupeKey: 'initial'"], 'tasks-repo.ts')
})
