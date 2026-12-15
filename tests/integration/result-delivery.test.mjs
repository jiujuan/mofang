import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { createArtifactTickets } from '../../apps/platform-host/src/artifact-tickets.ts'
import { createDesktopDispatch } from '../../apps/platform-host/src/desktop-dispatch.ts'
import { stageCandidate } from '../../apps/platform-host/src/stage-candidate.ts'
import {
  createExecutionControl, createLocalIdentity, createPiCatalog, createPlatform, createResultDelivery,
  createTaskOperations, createTaskQueue, initializePiPreset,
} from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'

// The app source is bundled by Electron builds. Resolve its original TypeScript peers here.
const source = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === './stage-candidate.js' && context.parentURL?.endsWith('/result-files.ts') ||
      specifier === '../bridge/public-api.js' && context.parentURL?.endsWith('/artifact-access.ts')) {
    return nextResolve(specifier.replace(/\.js$/, '.ts'), context)
  }
  return nextResolve(specifier, context)
} })
const { createResultFiles } = await import('../../apps/platform-host/src/result-files.ts')
const { createArtifactAccess } = await import('../../apps/desktop/src/main/artifact-access.ts')
source.deregister()

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const migrations = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))
const route = 'agnes-cn/agnes-2.5-flash'
const hash = content => createHash('sha256').update(content).digest('hex')
const metadata = () => ({ request_id: randomUUID(), idempotency_key: randomUUID() })

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'mofang-delivery-'))
  const profile = join(root, 'profile')
  const dbRoot = join(profile, 'db')
  const objectRoot = join(profile, 'artifacts')
  await mkdir(dbRoot, { recursive: true })
  const filename = join(dbRoot, 'mofang.sqlite')
  let proof
  let time = Date.UTC(2026, 11, 15)
  const starts = []
  const closes = []
  const files = createResultFiles(dbRoot, objectRoot)
  t.after(async () => {
    for (const close of closes) close()
    await rm(root, { force: true, recursive: true })
  })
  function open(fileStore = files) {
    const storage = openStorage(filename, migrations)
    closes.push(storage.close)
    const clock = () => time
    const deps = { transaction: storage.transaction, clock, newId: randomUUID, hash }
    const identity = createLocalIdentity({ ...deps, read: storage.identity, verify: () => true })
    proof ??= { instanceId: identity.prepare().instanceId, credentialRef: randomUUID(),
      publicKey: 'P'.repeat(60), signature: '', pending: true }
    const session = identity.authenticate(randomUUID(), proof)
    assert.ok(session)
    initializePiPreset(deps, session)
    const catalog = createPiCatalog({ ...deps, probe: async () => ({
      runtime: { status: 'ready', version: '1.10.0' },
      gateway: { status: 'ready', routes: [{ route, routing: 'exact' }] },
    }) })
    const peer = { generation: randomUUID(), isCurrent: () => true, send: command => starts.push(command), inspect: async () => undefined }
    const execution = createExecutionControl({ ...deps, queue: createTaskQueue({ ...deps, catalog }), connection: () => peer,
      stage: (id, text, digest) => stageCandidate(dbRoot, id, text, digest) })
    const tasks = createTaskOperations({ ...deps, catalog, execution })
    const delivery = createResultDelivery({ ...deps, files: fileStore })
    const tickets = createArtifactTickets(delivery, clock, randomUUID)
    const platform = createPlatform({ isInitialized: storage.isInitialized, workerState: () => 'ready' }, deps)
    const dispatch = createDesktopDispatch(platform, identity.authorize, randomUUID, catalog, tasks, true, { delivery, tickets })
    const generation = randomUUID()
    return {
      session, storage, delivery, tickets, tasks,
      async dispatch(operation, input) {
        return (await dispatch({ kind: 'desktop.request', version: 1, id: randomUUID(), generation,
          request_id: randomUUID(), operation: operation.name, input }, session, generation)).response
      },
      list(task) { return delivery.listDeliveries(session, { task_id: task.task_id }) },
      async complete(text, { staged = true } = {}) {
        const summary = await catalog.getAgentRunSummary(session, { agent_id: 'pi' })
        const receipt = await tasks.submitTask(session, {
          workspace_id: storage.workspaces.findDefault(session.actorId).id, agent_id: 'pi',
          expected_agent_version_id: summary.agent_version_id, model_binding_id: summary.model_candidates[0].model_binding_id,
          goal: '写一段用于测试的回答', input_refs: [],
        }, metadata())
        await execution.tick(session)
        const command = starts.at(-1)
        assert.equal(command.execution_id, receipt.execution_id)
        const report = { kind: 'worker.report', version: 1, generation: command.generation, command_id: command.command_id,
          execution_id: command.execution_id, revision: command.revision, source_key: 'worker-finish',
          occurred_at: new Date(time).toISOString(), run: { state: 'finished', evidence: text.trim() ? {
            outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: text,
          } : { outcome: 'failed', evidence: 'settled_with_failure', code: 'invalid_answer' } } }
        execution.receive(report)
        execution.receive(report)
        const result = tasks.getTask(session, { task_id: receipt.task_id })
        assert.equal(result.execution_state, staged ? 'Finalizing' : 'Failed')
        return result
      },
    }
  }
  function sql(query) {
    const db = new Database(filename)
    try { return query(db) } finally { db.close() }
  }
  const paths = task => ({
    file: join(objectRoot, task.execution_id, 'result.md'),
    candidate: digest => join(dbRoot, 'candidates', task.execution_id + '-' + digest + '.candidate'),
  })
  return { open, sql, paths, root, profile, objectRoot, starts, files, advance: delta => { time += delta } }
}

test('two deliveries retain distinct bytes and provenance after reopening and through Main export', async t => {
  const env = await setup(t)
  let host = env.open()
  const texts = ['\uFEFF# 第一份报告 🧪\r\n<em>纯文本</em>\r\n', '# 第二份报告']
  const first = await host.complete(texts[0])
  host.delivery.finishPending()
  const second = await host.complete(texts[1])
  host.delivery.finishPending()
  host.delivery.finishPending()
  host.storage.close()
  host = env.open()
  for (const [i, task] of [first, second].entries()) {
    const listed = host.list(task)
    assert.equal(listed.task_result, 'delivered')
    assert.equal(listed.execution_state, 'Succeeded')
    const [item] = listed.items
    const [artifact] = item.artifacts
    assert.equal(item.status, 'verified')
    assert.ok(item.last_attempt_id)
    assert.equal(artifact.name, 'result.md')
    assert.equal(artifact.agent_version_id, task.agent_version_id)
    assert.equal(artifact.source_event_id, task.event_cursor.event_id)
    const timeline = host.tasks.listSessionEvents(host.session, { session_id: task.session_id })
    assert.equal(timeline.frames.at(-1).event.event_type, 'delivery.updated')
    assert.equal(timeline.frames.at(-1).event.payload.artifact_ids[0], artifact.artifact_id)
    const messages = host.tasks.listSessionMessages(host.session, { session_id: task.session_id })
    assert.deepEqual(messages.items.map(message => [message.role, message.content]), [
      ['user', '写一段用于测试的回答'], ['assistant', texts[i]],
    ])
    const projection = host.tasks.taskTimeline(host.session, { task_id: task.task_id })
    assert.equal(projection.turns.length, 1)
    const [turnView] = projection.turns
    assert.equal(turnView.turn_id, task.turn_id)
    assert.equal(turnView.status, 'delivered')
    assert.equal(turnView.execution_state, 'Succeeded')
    assert.deepEqual(turnView.messages.map(message => [message.role, message.text]), [
      ['user', '写一段用于测试的回答'], ['assistant', texts[i]],
    ])
    assert.equal(turnView.clarification, null)
    assert.deepEqual(turnView.files.map(file => [file.item.key, file.item.status, file.artifact_ids]),
      [['result', 'verified', [artifact.artifact_id]]])
    assert.ok(turnView.progress.every(event => event.turn_id === task.turn_id))
    assert.ok(turnView.progress.some(event => event.event_type === 'delivery.updated'))
    assert.equal(turnView.progress.some(event => event.event_type.startsWith('assistant.')), false)
    assert.deepEqual(turnView.errors, [])
    assert.throws(() => host.tasks.taskTimeline({ ...host.session, actorId: randomUUID() }, { task_id: task.task_id }),
      { code: 'SESSION_EXPIRED' })
    assert.throws(() => host.tasks.taskTimeline(host.session, { task_id: randomUUID() }), { code: 'RESOURCE_NOT_FOUND' })
    assert.equal(artifact.sha256, hash(texts[i]))
    assert.equal(artifact.size_bytes, Buffer.byteLength(texts[i]))
    assert.equal(hash(await readFile(env.paths(task).file)), artifact.sha256)
    const target = join(env.root, 'result-' + i + '.md')
    const access = createArtifactAccess({ profile: env.profile, invoke: host.dispatch, chooseDestination: async () => target })
    const context = { windowId: randomUUID(), signal: new globalThis.AbortController().signal, isCurrent: () => true }
    const reference = { artifact_id: artifact.artifact_id }
    const preview = await access('previewArtifact', reference, context)
    assert.deepEqual(preview.data, { name: 'result.md', size_bytes: artifact.size_bytes, text: texts[i] })
    assert.equal((await access('saveArtifactAs', reference, context)).data.status, 'saved')
    assert.equal(hash(await readFile(target)), artifact.sha256)
    assert.equal((await access('previewArtifact', { ...reference, path: target }, context)).error.code, 'MALFORMED_REQUEST')
  }
  assert.equal(env.starts.length, 2)
  assert.equal(env.sql(db => db.prepare('select count(*) as count from artifacts').get().count), 2)
})

test('published bytes reconcile with the same durable attempt after a failed database commit', async t => {
  const env = await setup(t)
  let host = env.open()
  const task = await host.complete('# 已发布但未登记')
  env.sql(db => db.exec("create trigger fail_publication before insert on artifacts begin select raise(abort, 'fixture failure'); end"))
  assert.throws(() => host.delivery.finishPending(), /fixture failure/)
  assert.equal(host.list(task).execution_state, 'Finalizing')
  assert.equal(host.list(task).items[0].artifacts.length, 0)
  const attempt = host.list(task).items[0].last_attempt_id
  assert.ok(attempt)
  const target = env.paths(task).file
  assert.equal(hash(await readFile(target)), hash('# 已发布但未登记'))
  host.storage.close()
  env.sql(db => db.exec('drop trigger fail_publication'))
  host = env.open()
  host.delivery.finishPending()
  assert.equal(host.list(task).items[0].last_attempt_id, attempt)
  assert.equal(host.list(task).items[0].artifacts.length, 1)
  assert.equal(env.starts.length, 1)
})

test('missing, oversized, sensitive, linked, and unwritable candidates never produce a download', async t => {
  for (const scenario of ['missing', 'sensitive', 'linked', 'write_failed', 'oversized', 'empty']) {
    await t.test(scenario, async t => {
      const env = await setup(t)
      const host = env.open(scenario === 'write_failed' ? { ...env.files, publish() {
        throw Object.assign(new Error('Fixture disk full'), { code: 'ENOSPC' })
      } } : env.files)
      const text = scenario === 'sensitive' ? '标记 MOFANG_TEST_SECRET' : scenario === 'oversized' ? '答'.repeat(360_000)
        : scenario === 'empty' ? '   ' : '合成报告'
      const staged = scenario !== 'oversized' && scenario !== 'empty'
      const task = await host.complete(text, { staged })
      if (scenario === 'missing') await rm(env.paths(task).candidate(hash(text)))
      if (scenario === 'linked') {
        const received = join(env.root, 'external')
        await mkdir(received)
        await mkdir(env.objectRoot, { recursive: true })
        await symlink(received, join(env.objectRoot, task.execution_id), 'junction')
      }
      host.delivery.finishPending()
      const listed = host.list(task)
      const empty = scenario === 'empty'
      assert.equal(listed.runtime_outcome, empty ? 'failed' : 'normal')
      assert.equal(listed.failure_phase, empty ? 'execution' : 'delivery')
      assert.equal(listed.task_result, empty ? 'execution_failed' : 'delivery_failed')
      assert.deepEqual(listed.items[0].artifacts, [])
      if (!empty) assert.ok(listed.items[0].reason_code)
      assert.equal(env.starts.length, 1)
      if (scenario === 'linked') assert.deepEqual(await readdir(join(env.root, 'external')), [])
      if (scenario === 'sensitive') assert.deepEqual(await readdir(join(env.profile, 'db', 'candidates')), [])
    })
  }
})

test('tickets bind action, document, artifact, principal, expiry and live authorization', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.complete('可信回答')
  host.delivery.finishPending()
  const { artifact_id } = host.list(task).items[0].artifacts[0]
  const input = { artifact_id, action: 'preview', window_id: randomUUID() }
  assert.throws(() => host.tickets.issue({ ...host.session, actorId: randomUUID() }, input), { code: 'SESSION_EXPIRED' })
  const consume = { ...input, ticket: host.tickets.issue(host.session, input).ticket }
  for (const update of [{ action: 'save_as' }, { window_id: randomUUID() }, { artifact_id: randomUUID() }]) {
    assert.throws(() => host.tickets.consume(host.session, { ...consume, ...update }), { code: 'ARTIFACT_TICKET_INVALID' })
  }
  assert.throws(() => host.tickets.consume({ ...host.session, actorId: randomUUID() }, consume), { code: 'ARTIFACT_TICKET_INVALID' })
  assert.equal(host.tickets.consume(host.session, consume).text, '可信回答')
  assert.throws(() => host.tickets.consume(host.session, consume), { code: 'ARTIFACT_TICKET_INVALID' })
  const next = { ...input, ticket: host.tickets.issue(host.session, input).ticket }
  const reopened = env.open()
  assert.throws(() => reopened.tickets.consume(reopened.session, next), { code: 'ARTIFACT_TICKET_INVALID' })
  env.advance(15_000)
  assert.throws(() => host.tickets.consume(host.session, next), { code: 'ARTIFACT_TICKET_INVALID' })
  const revoked = { ...input, ticket: host.tickets.issue(host.session, input).ticket }
  env.sql(db => db.prepare("update users set status = 'disabled' where id = ?").run(host.session.actorId))
  assert.throws(() => host.tickets.consume(host.session, revoked), { code: 'SESSION_EXPIRED' })
})

test('export cancellation and failure leave the delivery intact, while tampering blocks future reads', async t => {
  const env = await setup(t)
  const host = env.open()
  const task = await host.complete('可信回答')
  host.delivery.finishPending()
  const { artifact_id } = host.list(task).items[0].artifacts[0]
  let destination
  let invocations = 0
  const access = createArtifactAccess({ profile: env.profile, chooseDestination: async () => destination,
    invoke: (...args) => { invocations++; return host.dispatch(...args) } })
  const context = { windowId: randomUUID(), signal: new globalThis.AbortController().signal, isCurrent: () => true }
  const reference = { artifact_id }
  assert.equal((await access('saveArtifactAs', reference, context)).data.status, 'cancelled')
  assert.equal(invocations, 0)
  destination = env.paths(task).file
  assert.equal((await access('saveArtifactAs', reference, context)).error.code, 'ARTIFACT_SAVE_FAILED')
  destination = join(env.root, 'missing-parent', 'result.md')
  assert.equal((await access('saveArtifactAs', reference, context)).error.code, 'ARTIFACT_SAVE_FAILED')
  assert.equal(host.list(task).task_result, 'delivered')
  destination = join(env.root, 'retry.md')
  assert.equal((await access('saveArtifactAs', reference, context)).data.status, 'saved')
  await writeFile(env.paths(task).file, '篡改文件')
  assert.equal((await access('previewArtifact', reference, context)).error.code, 'ARTIFACT_UNAVAILABLE')
  const after = host.list(task)
  assert.equal(after.task_result, 'delivered')
  assert.equal(after.items[0].artifacts[0].availability, 'unavailable')
  assert.deepEqual(after.items[0].allowed_actions, [])
  assert.equal((await access('saveArtifactAs', reference, context)).error.code, 'ARTIFACT_UNAVAILABLE')
  assert.equal(env.starts.length, 1)
})

test('timeline exposes awaiting_input clarification with the complete final assistant message', async t => {
  const env = await setup(t)
  const host = env.open()
  const text = '# 需要补充时间范围吗？'
  const task = await host.complete(text)
  env.sql(db => db.transaction(() => {
    db.prepare("UPDATE turns SET status = 'awaiting_input' WHERE id = ?").run(task.turn_id)
    db.prepare("UPDATE tasks SET result = 'awaiting_input' WHERE id = ?").run(task.task_id)
  })())
  const projection = host.tasks.taskTimeline(host.session, { task_id: task.task_id })
  assert.equal(projection.turns.length, 1)
  const [turnView] = projection.turns
  assert.equal(turnView.status, 'awaiting_input')
  const assistant = turnView.messages.find(message => message.role === 'assistant')
  assert.ok(assistant)
  assert.equal(assistant.text, text)
  assert.deepEqual(turnView.clarification,
    { awaiting_input: true, message_id: assistant.message_id, text })
  assert.deepEqual(turnView.messages.map(message => message.role), ['user', 'assistant'])
  assert.deepEqual(host.tasks.taskTimeline(host.session, { task_id: task.task_id, turn_id: turnView.turn_id }),
    projection)
  assert.throws(() => host.tasks.taskTimeline(host.session, { task_id: task.task_id, turn_id: randomUUID() }),
    { code: 'RESOURCE_NOT_FOUND' })
})
