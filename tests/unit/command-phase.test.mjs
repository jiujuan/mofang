import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { URL } from 'node:url'
import {
  commandPhases, executionStartCommandPhase, isCommandPhase, parseCommandPhase,
} from '@mofang/platform-core/execution/command-phase'

test('commandPhases matches the SQLite command_phase CHECK constraint exactly', () => {
  assert.equal(commandPhases.length, 8)
  const sql = readFileSync(
    new URL('../../packages/storage/src/sqlite/migrations/0001_local_identity_and_storage.sql', import.meta.url),
    'utf8',
  )
  const match = sql.match(/CONSTRAINT "command_phase" CHECK\("commands"\."phase" in \(([^)]+)\)\)/)
  assert.ok(match, 'command_phase CHECK constraint exists in initial schema migration')
  const schemaPhases = [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1])
  assert.deepEqual([...commandPhases], schemaPhases)
})

test('executionStartCommandPhase preserves the exact mapping and only the original four keys', () => {
  assert.deepEqual({ ...executionStartCommandPhase }, {
    Queued: 'pending', Preparing: 'claimed', Starting: 'sending', Cancelled: 'voided',
  })
  assert.equal(Object.keys(executionStartCommandPhase).length, 4)
  for (const state of ['Running', 'Interrupting', 'Unknown', 'Failed', 'Succeeded']) {
    assert.equal(state in executionStartCommandPhase, false, state)
  }
})

test('isCommandPhase and parseCommandPhase accept only the eight known phases', () => {
  for (const phase of commandPhases) {
    assert.equal(isCommandPhase(phase), true, phase)
    assert.equal(parseCommandPhase(phase), phase)
  }
  for (const invalid of ['bogus', '', 'Pending', 'voided ']) {
    assert.equal(isCommandPhase(invalid), false, invalid)
  }
  for (const invalid of ['bogus', '']) {
    assert.throws(() => parseCommandPhase(invalid), /Unknown command phase/)
  }
})
