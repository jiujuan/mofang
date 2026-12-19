// Host composition root: the built compose entry assembles services from explicit options and tears down cleanly.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { composeHost } from '../../apps/platform-host/dist/compose.mjs'

const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))

function fakePort() {
  const messages = []
  const listeners = new Set()
  const closeListeners = new Set()
  let started = false
  let closed = false
  return {
    messages,
    get started() { return started },
    get closed() { return closed },
    postMessage: message => { messages.push(message) },
    onMessage(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    onceClose(listener) { closeListeners.add(listener) },
    start() { started = true },
    close() {
      if (closed) return
      closed = true
      for (const listener of [...closeListeners]) listener()
      closeListeners.clear()
    },
    deliver(data) {
      for (const listener of [...listeners]) listener(data)
    },
  }
}

test('composeHost assembles the host from explicit options and supports worker attach and close', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mofang-compose-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const now = Date.UTC(2026, 11, 20)
  const host = composeHost({
    dataRoot: join(root, 'db'),
    migrationsDir: migrations,
    dispatchEnabled: false,
    clock: () => now,
    verifyProof: () => true,
  })
  try {
    assert.equal(typeof host.dispatch, 'function')
    assert.ok(host.installation?.instanceId)
    assert.equal(host.worker.status(), 'starting')
    assert.equal(host.execution.hasActiveRun, false)
    const port = fakePort()
    const generation = '00000000-0000-4000-8000-000000000001'
    host.worker.attach(port, generation)
    assert.equal(port.started, true)
    port.deliver({ kind: 'worker.hello', version: 1, generation })
    assert.equal(host.worker.status(), 'ready')
    assert.ok(host.worker.connection())
    port.close()
    assert.equal(host.worker.status(), 'offline')
    assert.equal(host.worker.connection(), undefined)
  } finally {
    host.storage.close()
  }
})
