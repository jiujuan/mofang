import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPlatform } from '../../packages/platform-core/dist/index.js'

test('the platform reports setup and worker states independently', () => {
  const platform = createPlatform({ isInitialized: () => false, workerState: () => 'ready' })
  assert.deepEqual(platform.getStatus(), { database: 'ready', initialized: false, worker: 'ready' })
})

test('storage errors do not leak paths or imply successful setup', () => {
  const platform = createPlatform({
    isInitialized() { throw new Error('private filename') },
    workerState: () => 'offline',
  })
  assert.deepEqual(platform.getStatus(), { database: 'unavailable', initialized: false, worker: 'offline' })
})
