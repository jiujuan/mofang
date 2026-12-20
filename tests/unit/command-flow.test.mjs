import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCommandFlow } from '@mofang/react-app/state/command-flow'

const apiError = (code, extra = {}) => ({
  code, phase: 'acceptance', message: '平台拒绝了请求。', diagnostic_id: 'diag-1', ...extra,
})

const intent = (overrides = {}) => ({
  operation: 'tasks.retry', key: 'key-1', requestId: 'client-1', ...overrides,
})

function setup(handlers = {}) {
  const calls = { lookup: [], send: [], pending: [], accepted: [], changes: [] }
  let requestId = 0
  const flow = createCommandFlow({
    newRequestId: () => `req-${++requestId}`,
    lookup: async command => {
      calls.lookup.push({ operation: command.operation, key: command.key })
      return handlers.lookup ? handlers.lookup(command, calls.lookup.length) : { found: false }
    },
    send: async (command, metadata) => {
      calls.send.push({ intent: command, metadata })
      return handlers.send ? handlers.send(command, metadata, calls.send.length) : { id: 'R-1' }
    },
    describeFailure: failure => ({
      rejected: '操作未受理。' + failure.message,
      uncertain: '结果待核对。' + failure.message,
    }),
    onPendingChange: (resource, pending) => calls.pending.push({ resource, intent: pending }),
    onAccepted: (resource, command, result) => calls.accepted.push({ resource, key: command.key, result }),
    onChange: (_resource, state) => calls.changes.push(state?.state ?? 'cleared'),
  })
  return { flow, calls }
}

test('a lost reply is reconciled by its original key and a verified receipt is not resent', async () => {
  const { flow, calls } = setup({
    send: async () => { throw new Error('socket closed') },
    lookup: async () => ({ found: true, result: { id: 'R-1' } }),
  })
  const first = await flow.execute('T-1', intent())
  assert.equal(first.state, 'uncertain')
  assert.equal(first.intent.key, 'key-1')
  assert.match(first.message, /结果待核对/)
  assert.deepEqual(calls.send[0].metadata, { request_id: 'client-1', idempotency_key: 'key-1' })
  assert.deepEqual(calls.pending.map(item => item.intent?.key), ['key-1'])

  const reconciled = await flow.reconcile('T-1')
  assert.equal(reconciled.state, 'accepted')
  assert.deepEqual(reconciled.result, { id: 'R-1' })
  assert.deepEqual(calls.lookup, [{ operation: 'tasks.retry', key: 'key-1' }])
  assert.equal(calls.send.length, 1)
  assert.deepEqual(calls.accepted, [{ resource: 'T-1', key: 'key-1', result: { id: 'R-1' } }])
  assert.equal(calls.pending.at(-1).intent, undefined)
  assert.deepEqual(calls.changes, ['sending', 'uncertain', 'sending', 'accepted'])

  // A settled command is neither reconciled nor resent again.
  assert.equal(await flow.reconcile('T-1'), undefined)
  assert.equal(calls.lookup.length, 1)
  assert.equal(calls.send.length, 1)
})

test('a verified lookup miss resends with the same key and a fresh request id', async () => {
  const { flow, calls } = setup({
    send: async (_command, _metadata, count) => {
      if (count === 1) throw new Error('socket closed')
      return { id: 'R-2' }
    },
  })
  await flow.execute('T-1', intent())
  const outcome = await flow.reconcile('T-1')
  assert.equal(outcome.state, 'accepted')
  assert.equal(calls.lookup.length, 1)
  assert.equal(calls.send.length, 2)
  assert.equal(calls.send[0].metadata.idempotency_key, 'key-1')
  assert.equal(calls.send[1].metadata.idempotency_key, 'key-1')
  assert.equal(calls.send[0].metadata.request_id, 'client-1')
  assert.equal(calls.send[1].metadata.request_id, 'req-1')
  assert.equal(calls.send[1].intent.requestId, 'req-1')
})

test('a failure while checking the receipt stays uncertain and keeps the pending intent', async () => {
  const { flow, calls } = setup({
    lookup: async () => { throw apiError('PLATFORM_TIMEOUT', { next_action: 'lookup_request' }) },
  })
  flow.restore('T-1', intent())
  const outcome = await flow.reconcile('T-1')
  assert.equal(outcome.state, 'uncertain')
  assert.equal(calls.pending.at(-1).intent?.key, 'key-1')
  assert.equal(calls.send.length, 0)
})

test('a definite rejection clears the unresolved intent and refuses reconciliation', async () => {
  const { flow, calls } = setup({
    send: async () => { throw apiError('REVISION_CONFLICT', { next_action: 'refresh_snapshot' }) },
  })
  const outcome = await flow.execute('T-1', intent())
  assert.equal(outcome.state, 'error')
  assert.equal(outcome.error?.code, 'REVISION_CONFLICT')
  assert.match(outcome.message, /^操作未受理。平台拒绝了请求。 诊断编号 diag-1$/)
  assert.deepEqual(calls.pending.map(item => item.intent?.key ?? null), ['key-1', null])
  assert.equal(calls.accepted.length, 0)
  assert.equal(await flow.reconcile('T-1'), undefined)
  assert.equal(calls.lookup.length, 0)
  assert.equal(calls.send.length, 1)
})

test('an in-flight command blocks a second execution until the first settles', async () => {
  let release = () => {}
  const held = new Promise(resolve => { release = resolve })
  const { flow, calls } = setup({
    send: async () => { await held; return { id: 'R-9' } },
  })
  const first = flow.execute('T-1', intent())
  const duplicate = await flow.execute('T-1', intent({ key: 'key-2', requestId: 'client-2' }))
  assert.equal(duplicate.state, 'sending')
  assert.equal(calls.send.length, 1)
  assert.deepEqual(calls.changes, ['sending'])
  release()
  const done = await first
  assert.equal(done.state, 'accepted')
  assert.deepEqual(calls.changes, ['sending', 'accepted'])
  assert.equal(calls.send.length, 1)
  assert.equal(calls.send[0].metadata.idempotency_key, 'key-1')
})

test('a restored unresolved intent reconciles under its original key and message', async () => {
  const { flow, calls } = setup({
    lookup: async () => ({ found: true, result: { id: 'R-3' } }),
  })
  flow.restore('T-1', intent({ key: 'restored-key' }), '上次请求待核对。')
  const restored = flow.stateOf('T-1')
  assert.equal(restored.state, 'uncertain')
  assert.equal(restored.message, '上次请求待核对。')
  assert.equal(calls.pending.length, 0)
  const outcome = await flow.reconcile('T-1')
  assert.equal(outcome.state, 'accepted')
  assert.deepEqual(calls.lookup, [{ operation: 'tasks.retry', key: 'restored-key' }])
  assert.equal(calls.send.length, 0)
})

test('delivery retry reconciles through the shared lookup request and carries the receipt status', async () => {
  const { flow, calls } = setup({
    send: async () => { throw new Error('reply lost') },
    lookup: async () => ({ found: true, result: { status: 'verified' } }),
  })
  await flow.execute('turn-1:E-1:item-1', intent({ operation: 'deliveries.retry', key: 'delivery-key' }))
  const outcome = await flow.reconcile('turn-1:E-1:item-1')
  assert.equal(outcome.state, 'accepted')
  assert.deepEqual(outcome.result, { status: 'verified' })
  assert.deepEqual(calls.lookup, [{ operation: 'deliveries.retry', key: 'delivery-key' }])
  assert.equal(calls.send.length, 1)
  assert.equal(calls.send[0].metadata.idempotency_key, 'delivery-key')
})
