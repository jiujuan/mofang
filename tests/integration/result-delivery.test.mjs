import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'
import { createArtifactTickets } from '../../apps/platform-host/src/artifact-tickets.ts'
import { createDesktopDispatch } from '../../apps/platform-host/dist/desktop-dispatch.mjs'
import { stageCandidate } from '../../apps/platform-host/src/stage-candidate.ts'
import {
  createExecutionControl, createLocalIdentity, createPiCatalog, createPlatform, createResultDelivery,
  createTaskOperations, createTaskQueue, initializePiPreset,
} from '../../packages/platform-core/dist/index.js'
import { openStorage } from '../../packages/storage/dist/sqlite/index.js'
import { artifactProvenanceOperation, publishAgentOperation, retryDeliveryOperation } from '../../packages/contracts/dist/public/index.js'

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
  let publishFailures = 0
  const flakyFiles = { ...files, publish(source) {
    if (publishFailures > 0) {
      publishFailures -= 1
      throw new Error('Fixture disk full')
    }
    return files.publish(source)
  } }
  t.after(async () => {
    for (const close of closes) close()
    await rm(root, { force: true, recursive: true })
  })
  function open(fileStore = flakyFiles) {
    const storage = openStorage(filename, migrations)
    closes.push(storage.close)
    const clock = () => time
    const deps = { transaction: storage.transaction, clock, newId: randomUUID, hash }
    const identity = createLocalIdentity({ ...deps, read: storage.identity, verify: () => true })
    proof ??= { instanceId: identity.prepare().instanceId, credentialRef: randomUUID(),
      publicKey: 'P'.repeat(60), signature: '', pending: true }
    const session = identity.authenticate(randomUUID(), proof)
    assert.ok(session)
    // Agent publication needs the Builder active role; Builder keeps workbench capabilities for delivery checks.
    const account = storage.identity.account()
    if (account?.activeRole !== 'Builder') {
      storage.transaction(tx => tx.identity.switchActiveRole({
        actorId: session.actorId, role: 'Builder', expectedRevision: account.revision,
      }))
    }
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
    const dispatch = createDesktopDispatch({
      platform, authorize: identity.authorize, newId: randomUUID, catalog, tasks, artifacts: { delivery, tickets },
    })
    const generation = randomUUID()
    function reportFor(command, text, key = 'worker-finish') {
      return { kind: 'worker.report', version: 1, generation: command.generation, command_id: command.command_id,
        execution_id: command.execution_id, revision: command.revision, source_key: key,
        occurred_at: new Date(time).toISOString(), run: { state: 'finished', evidence: text.trim() ? {
          outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: text,
        } : { outcome: 'failed', evidence: 'settled_with_failure', code: 'invalid_answer' } } }
    }
    async function completeWith(agentId, goal, text, { staged = true } = {}) {
      const summary = await catalog.getAgentRunSummary(session, { agent_id: agentId })
      const receipt = await tasks.submitTask(session, {
        workspace_id: storage.workspaces.findDefault(session.actorId).id, agent_id: agentId,
        expected_agent_version_id: summary.agent_version_id, model_binding_id: summary.model_candidates[0].model_binding_id,
        goal, input_refs: [],
      }, metadata())
      await execution.tick(session)
      const command = starts.at(-1)
      assert.equal(command.execution_id, receipt.execution_id)
      const report = reportFor(command, text)
      execution.receive(report)
      execution.receive(report)
      const result = tasks.getTask(session, { task_id: receipt.task_id })
      assert.equal(result.execution_state, staged ? 'Finalizing' : 'Failed')
      return result
    }
    return {
      session, storage, delivery, tickets, tasks, execution, catalog,
      async dispatch(operation, input, extra = {}) {
        return (await dispatch({ kind: 'desktop.request', version: 1, id: randomUUID(), generation,
          request_id: randomUUID(), operation: operation.name, input, ...extra }, session, generation)).response
      },
      list(task, execution_id) { return delivery.listDeliveries(session, { task_id: task.task_id, ...(execution_id ? { execution_id } : {}) }) },
      complete(text, options) { return completeWith('pi', '写一段用于测试的回答', text, options) },
      async continueComplete(previous, text, { staged = true } = {}) {
        const current = tasks.getTask(session, { task_id: previous.task_id })
        const receipt = await tasks.continueTask(session, {
          task_id: current.task_id, session_id: current.session_id, expected_turn_id: current.turn_id,
          message: '继续写一段回答', input_refs: [],
        }, metadata())
        await execution.tick(session)
        const command = starts.at(-1)
        assert.equal(command.execution_id, receipt.execution_id)
        execution.receive(reportFor(command, text))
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
  return { open, sql, paths, root, profile, objectRoot, starts, files, now: () => time,
    advance: delta => { time += delta }, failNextPublish: count => { publishFailures = count } }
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
    assert.deepEqual(preview.data, {
      name: 'result.md', size_bytes: artifact.size_bytes, kind: 'markdown', text: texts[i],
      limits: { max_bytes: 262144, max_lines: 2000 },
    })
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
      if (scenario === 'oversized') {
        assert.equal(listed.items[0].status, 'invalid')
        assert.equal(listed.items[0].reason_code, 'candidate_persistence_failed')
        assert.deepEqual(listed.items[0].allowed_actions, [])
      }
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

async function publishManifest(host, env, deliverySpec) {
  const ids = env.sql(db => db.prepare(`SELECT c.entry_id, c.id FROM catalog_versions c
    WHERE c.entry_id IN ('pi-rpc', 'pi-model-selection') ORDER BY c.version_no DESC`).all())
  const byEntry = Object.fromEntries(ids.map(row => [row.entry_id, row.id]))
  const agentId = 'manifest-' + randomUUID()
  const response = await host.dispatch(publishAgentOperation, {
    agent_id: agentId, name: '清单助手', profile_version_id: byEntry['pi-rpc'],
    model_policy_version_id: byEntry['pi-model-selection'], delivery_spec: deliverySpec,
  }, { idempotency_key: randomUUID() })
  assert.equal(response.ok, true, JSON.stringify(response.error))
  return agentId
}

async function deliverManifest(host, env, manifest, text) {
  const agentId = await publishManifest(host, env, manifest)
  const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: agentId })
  const workspaceId = env.sql(db => db.prepare('SELECT id FROM workspaces LIMIT 1').get().id)
  const receipt = await host.tasks.submitTask(host.session, {
    workspace_id: workspaceId, agent_id: agentId, expected_agent_version_id: summary.agent_version_id,
    model_binding_id: summary.model_candidates[0].model_binding_id, goal: '预览测试', input_refs: [],
  }, metadata())
  await host.execution.tick(host.session)
  const command = env.starts.at(-1)
  host.execution.receive({ kind: 'worker.report', version: 1, generation: command.generation,
    command_id: command.command_id, execution_id: command.execution_id, revision: command.revision,
    source_key: 'preview-finish', occurred_at: new Date(env.now()).toISOString(), run: { state: 'finished', evidence: {
      outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: text,
    } } })
  host.delivery.finishPending()
  const task = host.tasks.getTask(host.session, { task_id: receipt.task_id })
  assert.equal(task.task_result, 'delivered')
  const listed = host.list(task)
  assert.equal(listed.items[0].status, 'verified')
  return { task, artifact: listed.items[0].artifacts[0] }
}

const fileContext = () => ({ windowId: randomUUID(), signal: new globalThis.AbortController().signal, isCurrent: () => true })

test('two turns deliver same-named files with independent artifacts, per-turn downloads and provenance', async t => {
  const env = await setup(t)
  const host = env.open()
  const firstText = '# 第一版结果\n'
  const secondText = '# 第二版结果\n'
  const first = await host.complete(firstText)
  host.delivery.finishPending()
  await host.continueComplete(first, secondText)
  host.delivery.finishPending()
  const final = host.tasks.getTask(host.session, { task_id: first.task_id })
  assert.equal(final.task_result, 'delivered')
  assert.equal(final.turn_no, 2)

  const listing = host.list(first)
  assert.equal(listing.turns.length, 2)
  assert.deepEqual(listing.turns.map(turn => [turn.turn_no, turn.task_result, turn.execution_state]), [
    [1, 'delivered', 'Succeeded'], [2, 'delivered', 'Succeeded'],
  ])
  const [turn1, turn2] = listing.turns
  for (const turn of listing.turns) {
    assert.equal(turn.items.length, 1)
    assert.equal(turn.items[0].status, 'verified')
    assert.equal(turn.items[0].artifacts.length, 1)
    assert.equal(turn.items[0].artifacts[0].name, 'result.md')
    assert.ok(turn.items[0].artifacts[0].context_snapshot_id)
    assert.ok(turn.items[0].artifacts[0].source_message_id)
  }
  assert.notEqual(turn1.items[0].item_id, turn2.items[0].item_id)
  const [artifact1] = turn1.items[0].artifacts
  const [artifact2] = turn2.items[0].artifacts
  assert.equal(artifact1.name, artifact2.name)
  for (const [label, leftValue, rightValue] of [
    ['artifact_id', artifact1.artifact_id, artifact2.artifact_id],
    ['sha256', artifact1.sha256, artifact2.sha256],
    ['execution_id', artifact1.execution_id, artifact2.execution_id],
    ['turn_id', artifact1.turn_id, artifact2.turn_id],
    ['source_event_id', artifact1.source_event_id, artifact2.source_event_id],
    ['source_message_id', artifact1.source_message_id, artifact2.source_message_id],
    ['context_snapshot_id', artifact1.context_snapshot_id, artifact2.context_snapshot_id],
  ]) assert.notEqual(leftValue, rightValue, String(label))
  assert.equal(artifact1.sha256, hash(firstText))
  assert.equal(artifact2.sha256, hash(secondText))
  assert.equal(artifact1.turn_id, turn1.turn_id)
  assert.equal(artifact2.turn_id, turn2.turn_id)
  const filtered = host.list(first, first.execution_id)
  assert.equal(filtered.turn_id, first.turn_id)
  assert.equal(filtered.items[0].artifacts[0].artifact_id, artifact1.artifact_id)
  assert.equal(filtered.turns.length, 2)

  assert.equal(host.delivery.readArtifact(host.session, artifact1.artifact_id).text, firstText)
  assert.equal(host.delivery.readArtifact(host.session, artifact2.artifact_id).text, secondText)
  for (const [artifact, turnNo, text] of [[artifact1, 1, firstText], [artifact2, 2, secondText]]) {
    const windowId = randomUUID()
    const issued = host.tickets.issue(host.session, {
      artifact_id: artifact.artifact_id, action: 'preview', window_id: windowId,
    })
    assert.equal(host.tickets.consume(host.session, {
      artifact_id: artifact.artifact_id, action: 'preview', window_id: windowId, ticket: issued.ticket,
    }).text, text)
    const provenance = await host.dispatch(artifactProvenanceOperation, { artifact_id: artifact.artifact_id })
    assert.equal(provenance.ok, true, JSON.stringify(provenance.error))
    assert.deepEqual({
      task_id: provenance.data.task_id, session_id: provenance.data.session_id, turn_no: provenance.data.turn_no,
      execution_id: provenance.data.execution_id, agent_version_id: provenance.data.agent_version_id,
      context_snapshot_id: provenance.data.context_snapshot_id, source_event_id: provenance.data.source_event_id,
      source_event_type: provenance.data.source_event_type, source_message_id: provenance.data.source_message_id,
      attempt_id: provenance.data.attempt_id, sha256: provenance.data.sha256, input_ref_ids: provenance.data.input_ref_ids,
    }, {
      task_id: final.task_id, session_id: final.session_id, turn_no: turnNo,
      execution_id: artifact.execution_id, agent_version_id: final.agent_version_id,
      context_snapshot_id: artifact.context_snapshot_id, source_event_id: artifact.source_event_id,
      source_event_type: 'runtime.finished', source_message_id: artifact.source_message_id,
      attempt_id: provenance.data.attempt_id, sha256: hash(text), input_ref_ids: [],
    })
    assert.match(provenance.data.attempt_id, /^[a-f0-9-]{36}$/)
    assert.match(provenance.data.context_snapshot_digest, /^[a-f0-9]{64}$/)
  }
  assert.throws(() => host.delivery.provenance(
    { ...host.session, actorId: randomUUID() }, { artifact_id: artifact1.artifact_id }), { code: 'SESSION_EXPIRED' })
  assert.equal(env.starts.length, 2)
})

test('third-turn transfer failure keeps old downloads and retry reuses the sealed file without model calls', async t => {
  const env = await setup(t)
  const host = env.open()
  const texts = ['# 旧版一\n', '# 旧版二\n', '# 第三版\n']
  const first = await host.complete(texts[0])
  host.delivery.finishPending()
  const second = await host.continueComplete(first, texts[1])
  host.delivery.finishPending()
  const third = await host.continueComplete(second, texts[2])

  env.failNextPublish(1)
  host.delivery.finishPending()
  const failedView = host.tasks.getTask(host.session, { task_id: first.task_id })
  assert.equal(failedView.task_result, 'delivery_failed')
  assert.equal(failedView.execution_state, 'Failed')
  assert.equal(failedView.failure_phase, 'delivery')
  const failedListing = host.list(third)
  assert.equal(failedListing.turn_id, third.turn_id)
  assert.equal(failedListing.execution_id, third.execution_id)
  const failedTurn = failedListing.turns[2]
  const failedItem = failedTurn.items[0]
  assert.equal(failedItem.status, 'transfer_failed')
  assert.equal(failedItem.reason_code, 'publish_failed')
  assert.deepEqual(failedItem.artifacts, [])
  assert.deepEqual(failedItem.allowed_actions, ['retry_delivery'])
  assert.ok(failedItem.last_attempt_id)

  const oldArtifacts = failedListing.turns.slice(0, 2).map(turn => turn.items[0].artifacts[0])
  assert.equal(host.delivery.readArtifact(host.session, oldArtifacts[0].artifact_id).text, texts[0])
  assert.equal(host.delivery.readArtifact(host.session, oldArtifacts[1].artifact_id).text, texts[1])
  const windowId = randomUUID()
  const issued = host.tickets.issue(host.session, {
    artifact_id: oldArtifacts[0].artifact_id, action: 'preview', window_id: windowId,
  })
  assert.equal(host.tickets.consume(host.session, {
    artifact_id: oldArtifacts[0].artifact_id, action: 'preview', window_id: windowId, ticket: issued.ticket,
  }).text, texts[0])

  const candidate = env.paths(third).candidate(hash(texts[2]))
  const original = await readFile(candidate)
  await writeFile(candidate, '篡改候选文件')
  const attemptsOf = executionId => env.sql(db => db.prepare(
    'SELECT count(*) AS n FROM delivery_attempts WHERE execution_id = ?').get(executionId).n)
  const startsBefore = env.starts.length
  const retryInput = {
    execution_id: third.execution_id, item_id: failedItem.item_id, failed_attempt_id: failedItem.last_attempt_id,
  }
  const tampered = await host.dispatch(retryDeliveryOperation, retryInput, { idempotency_key: randomUUID() })
  assert.equal(tampered.error.code, 'SOURCE_UNAVAILABLE')
  assert.equal(attemptsOf(third.execution_id), 1)
  assert.equal(env.starts.length, startsBefore)
  await writeFile(candidate, original)

  const key = randomUUID()
  const retried = await host.dispatch(retryDeliveryOperation, retryInput, { idempotency_key: key })
  assert.equal(retried.ok, true, JSON.stringify(retried.error))
  assert.deepEqual({
    execution_id: retried.data.execution_id, item_id: retried.data.item_id,
    retry_of: retried.data.retry_of, status: retried.data.status,
  }, {
    execution_id: third.execution_id, item_id: failedItem.item_id,
    retry_of: failedItem.last_attempt_id, status: 'verified',
  })
  assert.notEqual(retried.data.attempt_id, failedItem.last_attempt_id)
  assert.equal(env.starts.length, startsBefore)
  assert.deepEqual((await host.dispatch(retryDeliveryOperation, retryInput, { idempotency_key: key })).data, retried.data)
  const attempts = env.sql(db => db.prepare(`SELECT id, attempt_no, retry_of, trigger_kind, status, error_code, sha256,
    source_file_id, source_event_id FROM delivery_attempts WHERE execution_id = ? ORDER BY attempt_no`).all(third.execution_id))
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].status, 'failed')
  assert.equal(attempts[0].error_code, 'publish_failed')
  assert.deepEqual({
    id: attempts[1].id, attempt_no: attempts[1].attempt_no, retry_of: attempts[1].retry_of,
    trigger_kind: attempts[1].trigger_kind, status: attempts[1].status, error_code: attempts[1].error_code,
    sha256: attempts[1].sha256, source_file_id: attempts[1].source_file_id, source_event_id: attempts[1].source_event_id,
  }, {
    id: retried.data.attempt_id, attempt_no: 2, retry_of: failedItem.last_attempt_id,
    trigger_kind: 'manual', status: 'verified', error_code: null, sha256: hash(texts[2]),
    source_file_id: attempts[0].source_file_id, source_event_id: attempts[0].source_event_id,
  })
  assert.equal(attemptsOf(third.execution_id), 2)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM artifacts WHERE execution_id = ?')
    .get(third.execution_id).n), 1)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM artifacts').get().n), 3)

  const deliveredListing = host.list(third)
  assert.equal(deliveredListing.task_result, 'delivered')
  assert.equal(deliveredListing.execution_state, 'Failed')
  assert.equal(deliveredListing.failure_phase, 'delivery')
  assert.equal(deliveredListing.turns[2].task_result, 'delivered')
  const deliveredItem = deliveredListing.turns[2].items[0]
  assert.equal(deliveredItem.status, 'verified')
  assert.equal(deliveredItem.reason_code, null)
  const [retriedArtifact] = deliveredItem.artifacts
  assert.equal(retriedArtifact.name, 'result.md')
  assert.equal(retriedArtifact.sha256, hash(texts[2]))
  assert.equal(retriedArtifact.turn_id, third.turn_id)
  assert.equal(host.delivery.readArtifact(host.session, retriedArtifact.artifact_id).text, texts[2])
  const view = host.tasks.getTask(host.session, { task_id: first.task_id })
  assert.equal(view.task_result, 'delivered')
  assert.equal(view.execution_state, 'Failed')
  assert.equal(view.failure_phase, 'delivery')
  const provenance = await host.dispatch(artifactProvenanceOperation, { artifact_id: retriedArtifact.artifact_id })
  assert.equal(provenance.ok, true, JSON.stringify(provenance.error))
  assert.equal(provenance.data.attempt_id, retried.data.attempt_id)
  assert.equal(provenance.data.execution_id, third.execution_id)
  assert.equal(provenance.data.source_event_id, attempts[0].source_event_id)
  assert.equal(provenance.data.turn_no, 3)
  assert.equal(env.starts.length, startsBefore)

  const rejected = await host.dispatch(retryDeliveryOperation, retryInput, { idempotency_key: randomUUID() })
  assert.equal(rejected.error.code, 'RETRY_NOT_ALLOWED')
})

test('delivery manifests report optional items, missing required items and format errors per item', async t => {
  const env = await setup(t)
  const host = env.open()

  const optionalAgent = await publishManifest(host, env, [
    { key: 'result', name: 'result.md', required: true },
    { key: 'summary', name: 'summary.csv', required: false },
  ])
  const optionalTask = await (async () => {
    const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: optionalAgent })
    const receipt = await host.tasks.submitTask(host.session, {
      workspace_id: env.sql(db => db.prepare('SELECT id FROM workspaces LIMIT 1').get().id),
      agent_id: optionalAgent, expected_agent_version_id: summary.agent_version_id,
      model_binding_id: summary.model_candidates[0].model_binding_id, goal: '可选清单', input_refs: [],
    }, metadata())
    await host.execution.tick(host.session)
    const command = env.starts.at(-1)
    assert.equal(command.execution_id, receipt.execution_id)
    host.execution.receive({ kind: 'worker.report', version: 1, generation: command.generation,
      command_id: command.command_id, execution_id: command.execution_id, revision: command.revision,
      source_key: 'optional-finish', occurred_at: new Date(env.now()).toISOString(), run: { state: 'finished', evidence: {
        outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: '# 主报告\n',
      } } })
    return host.tasks.getTask(host.session, { task_id: receipt.task_id })
  })()
  host.delivery.finishPending()
  const optionalList = host.list(optionalTask)
  assert.equal(optionalList.task_result, 'delivered')
  assert.equal(optionalList.execution_state, 'Succeeded')
  assert.deepEqual(optionalList.items.map(item => [item.key, item.required, item.status, item.reason_code]), [
    ['result', true, 'verified', null],
    ['summary', false, 'missing', 'not_produced'],
  ])
  assert.equal(optionalList.items[0].artifacts.length, 1)
  assert.deepEqual(optionalList.items[1].artifacts, [])

  const requiredAgent = await publishManifest(host, env, [
    { key: 'result', name: 'result.md', required: true },
    { key: 'summary', name: 'summary.csv', required: true },
  ])
  const requiredTask = await (async () => {
    const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: requiredAgent })
    const receipt = await host.tasks.submitTask(host.session, {
      workspace_id: env.sql(db => db.prepare('SELECT id FROM workspaces LIMIT 1').get().id),
      agent_id: requiredAgent, expected_agent_version_id: summary.agent_version_id,
      model_binding_id: summary.model_candidates[0].model_binding_id, goal: '必交缺项', input_refs: [],
    }, metadata())
    await host.execution.tick(host.session)
    const command = env.starts.at(-1)
    host.execution.receive({ kind: 'worker.report', version: 1, generation: command.generation,
      command_id: command.command_id, execution_id: command.execution_id, revision: command.revision,
      source_key: 'required-finish', occurred_at: new Date(env.now()).toISOString(), run: { state: 'finished', evidence: {
        outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: '# 只有主报告\n',
      } } })
    return host.tasks.getTask(host.session, { task_id: receipt.task_id })
  })()
  host.delivery.finishPending()
  const requiredList = host.list(requiredTask)
  assert.equal(requiredList.task_result, 'delivery_failed')
  assert.equal(requiredList.execution_state, 'Failed')
  assert.equal(requiredList.failure_phase, 'delivery')
  assert.deepEqual(requiredList.items.map(item => [item.key, item.required, item.status, item.reason_code]), [
    ['result', true, 'missing', 'required_delivery_missing'],
    ['summary', true, 'missing', 'not_produced'],
  ])
  assert.ok(requiredList.items.every(item => item.artifacts.length === 0))
  assert.ok(requiredList.items.every(item => item.allowed_actions.length === 0))

  const jsonAgent = await publishManifest(host, env, [{ key: 'data', name: 'result.json', required: true }])
  const jsonTask = await (async () => {
    const summary = await host.catalog.getAgentRunSummary(host.session, { agent_id: jsonAgent })
    const receipt = await host.tasks.submitTask(host.session, {
      workspace_id: env.sql(db => db.prepare('SELECT id FROM workspaces LIMIT 1').get().id),
      agent_id: jsonAgent, expected_agent_version_id: summary.agent_version_id,
      model_binding_id: summary.model_candidates[0].model_binding_id, goal: '格式错误', input_refs: [],
    }, metadata())
    await host.execution.tick(host.session)
    const command = env.starts.at(-1)
    host.execution.receive({ kind: 'worker.report', version: 1, generation: command.generation,
      command_id: command.command_id, execution_id: command.execution_id, revision: command.revision,
      source_key: 'json-finish', occurred_at: new Date(env.now()).toISOString(), run: { state: 'finished', evidence: {
        outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: '{not json',
      } } })
    return host.tasks.getTask(host.session, { task_id: receipt.task_id })
  })()
  host.delivery.finishPending()
  const jsonList = host.list(jsonTask)
  assert.equal(jsonList.task_result, 'delivery_failed')
  assert.equal(jsonList.items[0].status, 'invalid')
  assert.equal(jsonList.items[0].reason_code, 'invalid_json')
  assert.deepEqual(jsonList.items[0].artifacts, [])
})

test('preview probes text, JSON, CSV and TSV while unsupported artifacts stay download-only', async t => {
  const env = await setup(t)
  const host = env.open()
  const textBody = '<script>window.previewExecuted = true</script>\n<img src="https://example.test/x.png">\n[链接](file:///private.md)'
  const text = await deliverManifest(host, env, [{ key: 'notes', name: 'notes.txt', required: true }], textBody)
  const textAccess = createArtifactAccess({ profile: env.profile, invoke: host.dispatch,
    chooseDestination: async () => join(env.root, 'notes-copy.txt'), writeClipboard: () => {} })
  const textPreview = await textAccess('previewArtifact', { artifact_id: text.artifact.artifact_id }, fileContext())
  assert.deepEqual(textPreview.data, {
    name: 'notes.txt', size_bytes: Buffer.byteLength(textBody), kind: 'text', text: textBody,
    limits: { max_bytes: 262144, max_lines: 2000 },
  })

  const jsonBody = String.raw`{"big":12345678901234567890,"html":"<script>alert(1)</script>","escape":"a\nb","dup":1,"dup":2}`
  const json = await deliverManifest(host, env, [{ key: 'data', name: 'data.json', required: true }], jsonBody)
  const jsonAccess = createArtifactAccess({ profile: env.profile, invoke: host.dispatch, chooseDestination: async () => undefined })
  const jsonPreview = await jsonAccess('previewArtifact', { artifact_id: json.artifact.artifact_id }, fileContext())
  assert.equal(jsonPreview.data.kind, 'json')
  assert.ok(jsonPreview.data.text.startsWith('{\n  "big": 12345678901234567890,'))
  assert.ok(jsonPreview.data.text.includes('"html": "<script>alert(1)</script>"'))
  assert.ok(jsonPreview.data.text.includes(String.raw`"escape": "a\nb"`))
  assert.ok(jsonPreview.data.text.includes('"dup": 1,\n  "dup": 2'))

  const csvBody = 'name,note\n"a,b",<script>alert(1)</script>\n'
  const csv = await deliverManifest(host, env, [{ key: 'table', name: 'table.csv', required: true }], csvBody)
  const csvPreview = await jsonAccess('previewArtifact', { artifact_id: csv.artifact.artifact_id }, fileContext())
  assert.deepEqual([csvPreview.data.kind, csvPreview.data.text], ['csv', csvBody])

  const tsvBody = 'a\tb\n1\t2'
  const tsv = await deliverManifest(host, env, [{ key: 'table', name: 'table.tsv', required: true }], tsvBody)
  const tsvPreview = await jsonAccess('previewArtifact', { artifact_id: tsv.artifact.artifact_id }, fileContext())
  assert.deepEqual([tsvPreview.data.kind, tsvPreview.data.text], ['tsv', tsvBody])

  const pdfBody = '%PDF-1.4 synthetic text'
  const pdf = await deliverManifest(host, env, [{ key: 'doc', name: 'report.pdf', required: true }], pdfBody)
  const pdfTarget = join(env.root, 'report-copy.pdf')
  const copied = []
  const pdfAccess = createArtifactAccess({ profile: env.profile, invoke: host.dispatch,
    chooseDestination: async () => pdfTarget, writeClipboard: value => copied.push(value) })
  const pdfReference = { artifact_id: pdf.artifact.artifact_id }
  const denied = await pdfAccess('previewArtifact', pdfReference, fileContext())
  assert.equal(denied.error.code, 'ARTIFACT_PREVIEW_UNSUPPORTED')
  assert.equal(JSON.stringify(denied).includes('synthetic text'), false)
  assert.equal((await pdfAccess('saveArtifactAs', pdfReference, fileContext())).data.status, 'saved')
  assert.equal(hash(await readFile(pdfTarget)), pdf.artifact.sha256)
  assert.equal((await pdfAccess('copyArtifact', pdfReference, fileContext())).data.name, 'report.pdf')
  assert.equal(copied.at(-1), pdfBody)
  assert.equal(host.list(pdf.task).items[0].artifacts[0].availability, 'available')

  // A media-type mismatch is rejected even when the extension looks previewable.
  const mismatch = await deliverManifest(host, env, [{ key: 'notes', name: 'notes.txt', required: true }], 'plain text')
  env.sql(db => db.prepare('UPDATE artifacts SET media_type = ? WHERE id = ?')
    .run('application/json', mismatch.artifact.artifact_id))
  assert.equal((await pdfAccess('previewArtifact', { artifact_id: mismatch.artifact.artifact_id }, fileContext())).error.code,
    'ARTIFACT_PREVIEW_UNSUPPORTED')

  // The JSON content probe fails for a renamed file without exposing its body or marking it unusable.
  const invalidBody = '{"secret":"ConfidentialBody123"'
  const invalid = await deliverManifest(host, env, [{ key: 'notes', name: 'notes.txt', required: true }], invalidBody)
  await rename(join(env.objectRoot, invalid.artifact.execution_id, 'notes.txt'),
    join(env.objectRoot, invalid.artifact.execution_id, 'data.json'))
  env.sql(db => db.prepare('UPDATE artifacts SET name = ?, media_type = ?, object_ref = ? WHERE id = ?').run(
    'data.json', 'application/json', invalid.artifact.execution_id + '/data.json', invalid.artifact.artifact_id))
  const invalidAccess = createArtifactAccess({ profile: env.profile, invoke: host.dispatch,
    chooseDestination: async () => join(env.root, 'invalid-copy.json') })
  const invalidReference = { artifact_id: invalid.artifact.artifact_id }
  const invalidPreview = await invalidAccess('previewArtifact', invalidReference, fileContext())
  assert.equal(invalidPreview.error.code, 'ARTIFACT_PREVIEW_UNSUPPORTED')
  assert.equal(JSON.stringify(invalidPreview).includes('ConfidentialBody123'), false)
  assert.equal((await invalidAccess('saveArtifactAs', invalidReference, fileContext())).data.status, 'saved')
  assert.equal(host.list(invalid.task).items[0].artifacts[0].availability, 'available')
})

test('preview caps bytes and rendered lines while oversized artifacts remain downloadable', async t => {
  const env = await setup(t)
  const host = env.open()
  const previewWith = (artifactId, target) => {
    const access = createArtifactAccess({ profile: env.profile, invoke: host.dispatch, chooseDestination: async () => target })
    return { access, reference: { artifact_id: artifactId } }
  }

  const hugeBody = 'a'.repeat(300_000)
  const huge = await deliverManifest(host, env, [{ key: 'notes', name: 'notes.txt', required: true }], hugeBody)
  const hugeTarget = join(env.root, 'huge-copy.txt')
  const hugeAccess = previewWith(huge.artifact.artifact_id, hugeTarget)
  const hugeDenied = await hugeAccess.access('previewArtifact', hugeAccess.reference, fileContext())
  assert.equal(hugeDenied.error.code, 'ARTIFACT_PREVIEW_TOO_LARGE')
  assert.equal(JSON.stringify(hugeDenied).includes('aaaaaaaaaa'), false)
  assert.equal((await hugeAccess.access('saveArtifactAs', hugeAccess.reference, fileContext())).data.status, 'saved')
  assert.equal(hash(await readFile(hugeTarget)), huge.artifact.sha256)
  assert.equal(host.list(huge.task).items[0].artifacts[0].availability, 'available')

  const linesBody = 'line\n'.repeat(2000)
  const lines = await deliverManifest(host, env, [{ key: 'notes', name: 'notes.txt', required: true }], linesBody)
  const linesAccess = previewWith(lines.artifact.artifact_id, join(env.root, 'lines-copy.txt'))
  assert.equal((await linesAccess.access('previewArtifact', linesAccess.reference, fileContext())).error.code,
    'ARTIFACT_PREVIEW_TOO_LARGE')

  const boundaryBody = Array.from({ length: 2000 }, () => 'x').join('\n')
  const boundary = await deliverManifest(host, env, [{ key: 'notes', name: 'notes.txt', required: true }], boundaryBody)
  const boundaryAccess = previewWith(boundary.artifact.artifact_id, join(env.root, 'boundary-copy.txt'))
  const boundaryPreview = await boundaryAccess.access('previewArtifact', boundaryAccess.reference, fileContext())
  assert.equal(boundaryPreview.data.kind, 'text')
  assert.equal(boundaryPreview.data.text, boundaryBody)

  // Minified JSON stays on one source line but its readable layout exceeds the rendered line cap.
  const wideJson = JSON.stringify(Object.fromEntries(Array.from({ length: 2000 }, (_, index) => ['k' + index, index])))
  assert.equal(wideJson.includes('\n'), false)
  const wide = await deliverManifest(host, env, [{ key: 'data', name: 'data.json', required: true }], wideJson)
  const wideTarget = join(env.root, 'wide-copy.json')
  const wideAccess = previewWith(wide.artifact.artifact_id, wideTarget)
  assert.equal((await wideAccess.access('previewArtifact', wideAccess.reference, fileContext())).error.code,
    'ARTIFACT_PREVIEW_TOO_LARGE')
  assert.equal((await wideAccess.access('saveArtifactAs', wideAccess.reference, fileContext())).data.status, 'saved')
  assert.equal(hash(await readFile(wideTarget)), wide.artifact.sha256)
})

test('preview tickets stay single-use and independent from download and copy tickets', async t => {
  const env = await setup(t)
  const host = env.open()
  const text = '预览与下载独立'
  const task = await host.complete(text)
  host.delivery.finishPending()
  const [artifact] = host.list(task).items[0].artifacts
  const input = { artifact_id: artifact.artifact_id, action: 'preview', window_id: randomUUID() }
  const previewTicket = host.tickets.issue(host.session, input)
  for (const action of ['copy', 'save_as']) {
    assert.throws(() => host.tickets.consume(host.session, { ...input, action, ticket: previewTicket.ticket }),
      { code: 'ARTIFACT_TICKET_INVALID' })
  }
  assert.equal(host.tickets.consume(host.session, { ...input, ticket: previewTicket.ticket }).kind, 'markdown')
  assert.throws(() => host.tickets.consume(host.session, { ...input, ticket: previewTicket.ticket }),
    { code: 'ARTIFACT_TICKET_INVALID' })

  const saveInput = { ...input, action: 'save_as' }
  const saveTicket = host.tickets.issue(host.session, saveInput)
  assert.throws(() => host.tickets.consume(host.session, { ...saveInput, action: 'preview', ticket: saveTicket.ticket }),
    { code: 'ARTIFACT_TICKET_INVALID' })
  assert.equal(host.tickets.consume(host.session, { ...saveInput, ticket: saveTicket.ticket }).text, text)

  const copyInput = { ...input, action: 'copy' }
  const copyTicket = host.tickets.issue(host.session, copyInput)
  assert.equal(host.tickets.consume(host.session, { ...copyInput, ticket: copyTicket.ticket }).text, text)

  const nextPreview = host.tickets.issue(host.session, input)
  assert.throws(() => host.tickets.consume({ ...host.session, actorId: randomUUID() },
    { ...input, ticket: nextPreview.ticket }), { code: 'ARTIFACT_TICKET_INVALID' })
  assert.equal(host.tickets.consume(host.session, { ...input, ticket: nextPreview.ticket }).kind, 'markdown')
  assert.deepEqual(host.list(task).items[0].artifacts[0].availability, 'available')
})

test('path-escaping object references are rejected and never expose stored bytes', async t => {  const env = await setup(t)
  const host = env.open()
  const task = await host.complete('# 安全内容\n')
  host.delivery.finishPending()
  const [artifact] = host.list(task).items[0].artifacts
  env.sql(db => db.prepare('UPDATE artifacts SET object_ref = ? WHERE id = ?')
    .run(task.execution_id + '/../escape.md', artifact.artifact_id))
  const windowId = randomUUID()
  const ticket = host.tickets.issue(host.session, {
    artifact_id: artifact.artifact_id, action: 'preview', window_id: windowId,
  })
  assert.throws(() => host.tickets.consume(host.session, {
    artifact_id: artifact.artifact_id, action: 'preview', window_id: windowId, ticket: ticket.ticket,
  }), { code: 'ARTIFACT_UNAVAILABLE' })
  const listed = host.list(task)
  assert.equal(listed.items[0].artifacts[0].availability, 'unavailable')
  assert.equal(listed.task_result, 'delivered')
  assert.throws(() => host.delivery.readArtifact(host.session, artifact.artifact_id), { code: 'ARTIFACT_UNAVAILABLE' })
})

test('retransferring a previous attempt preserves the current attempt and turn result', async t => {
  const env = await setup(t)
  const host = env.open()
  const text = '# 上一次尝试的文件\n'
  env.failNextPublish(1)
  const first = await host.complete(text)
  host.delivery.finishPending()
  const failed = host.tasks.getTask(host.session, { task_id: first.task_id })
  const second = await host.tasks.retryTask(host.session, {
    task_id: failed.task_id, turn_id: failed.turn_id, execution_id: failed.execution_id,
    expected_revision: failed.revision,
  }, metadata())
  const [item] = host.list(second, first.execution_id).items
  assert.deepEqual(item.allowed_actions, ['retry_delivery'])

  const input = { execution_id: first.execution_id, item_id: item.item_id, failed_attempt_id: item.last_attempt_id }
  const key = randomUUID()
  const retried = await host.dispatch(retryDeliveryOperation, input, { idempotency_key: key })
  assert.equal(retried.data.status, 'verified')
  assert.equal(retried.data.execution_id, first.execution_id)
  assert.deepEqual((await host.dispatch(retryDeliveryOperation, input, { idempotency_key: key })).data, retried.data)
  assert.equal(env.starts.length, 1)

  const current = host.tasks.getTask(host.session, { task_id: first.task_id })
  assert.equal(current.execution_id, second.execution_id)
  assert.equal(current.execution_state, 'Queued')
  assert.equal(current.task_result, 'pending')
  assert.equal(current.delivery_items[0].status, 'pending')
  assert.equal(current.revision, second.revision + 1)
  const timeline = host.tasks.taskTimeline(host.session, { task_id: first.task_id })
  assert.equal(timeline.turns[0].status, 'pending')
  const event = timeline.turns[0].progress.at(-1)
  assert.equal(event.event_type, 'delivery.updated')
  assert.equal(event.event_id, current.event_cursor.event_id)
  assert.equal(event.execution_id, first.execution_id)
  assert.equal(event.attempt_no, 1)

  const currentDelivery = host.list(current)
  assert.equal(currentDelivery.task_result, 'pending')
  assert.equal(currentDelivery.turns[0].attempts[1].items[0].status, 'pending')
  const historical = host.list(current, first.execution_id)
  assert.equal(historical.task_result, 'delivered')
  assert.equal(historical.turns[0].attempts[0].task_result, 'delivered')
  assert.equal(historical.execution_state, 'Failed')
  assert.equal(historical.failure_phase, 'delivery')
  const [artifact] = historical.items[0].artifacts
  assert.equal(historical.items[0].last_attempt_id, retried.data.attempt_id)
  assert.equal(artifact.execution_id, first.execution_id)
  assert.equal(artifact.source_event_id, first.event_cursor.event_id)
  assert.equal(host.delivery.readArtifact(host.session, artifact.artifact_id).text, text)
})

test('retransferring a previous turn preserves the current turn and its pending delivery source', async t => {
  const env = await setup(t)
  const host = env.open()
  const firstText = '# 第一轮文件\n'
  const secondText = '# 第二轮文件\n'
  env.failNextPublish(1)
  const first = await host.complete(firstText)
  host.delivery.finishPending()
  const second = await host.continueComplete(first, secondText)
  const [item] = host.list(second, first.execution_id).items

  const retried = await host.dispatch(retryDeliveryOperation, {
    execution_id: first.execution_id, item_id: item.item_id, failed_attempt_id: item.last_attempt_id,
  }, { idempotency_key: randomUUID() })
  assert.equal(retried.data.status, 'verified')

  const current = host.tasks.getTask(host.session, { task_id: first.task_id })
  assert.equal(current.execution_id, second.execution_id)
  assert.equal(current.execution_state, 'Finalizing')
  assert.equal(current.task_result, 'pending')
  const listing = host.list(current)
  assert.deepEqual(listing.turns.map(turn => turn.task_result), ['delivered', 'pending'])
  assert.equal(listing.turns[0].execution_state, 'Failed')
  const [oldArtifact] = listing.turns[0].items[0].artifacts
  assert.equal(oldArtifact.execution_id, first.execution_id)
  assert.equal(host.delivery.readArtifact(host.session, oldArtifact.artifact_id).text, firstText)

  host.delivery.finishPending()
  const delivered = host.tasks.getTask(host.session, { task_id: first.task_id })
  assert.equal(delivered.task_result, 'delivered')
  const [artifact] = host.list(delivered).items[0].artifacts
  assert.equal(artifact.execution_id, second.execution_id)
  assert.equal(artifact.source_event_id, second.event_cursor.event_id)
  assert.equal(host.delivery.readArtifact(host.session, artifact.artifact_id).text, secondText)
  assert.equal(env.starts.length, 2)
})

test('same-turn retry delivers under the new execution without touching the failed attempt files or provenance', async t => {
  const env = await setup(t)
  const host = env.open()
  const oldText = '# 旧尝试候选\n'
  const newText = '# 新尝试结果\n'
  env.failNextPublish(1)
  const failed = await host.complete(oldText)
  host.delivery.finishPending()
  const oldView = host.tasks.getTask(host.session, { task_id: failed.task_id })
  assert.equal(oldView.execution_state, 'Failed')
  assert.equal(oldView.failure_phase, 'delivery')
  assert.equal(oldView.task_result, 'delivery_failed')
  assert.deepEqual(oldView.allowed_actions, ['retry'])
  assert.equal(oldView.attempt_no, 1)

  // The failed attempt keeps its sealed candidate and failed delivery attempt for inspection and retry.
  const oldCandidate = env.paths(failed).candidate(hash(oldText))
  assert.equal(await readFile(oldCandidate, 'utf8'), oldText)
  const oldRecords = env.sql(db => ({
    items: db.prepare('SELECT * FROM delivery_items WHERE execution_id = ? ORDER BY item_key').all(failed.execution_id),
    attempts: db.prepare('SELECT * FROM delivery_attempts WHERE execution_id = ? ORDER BY id').all(failed.execution_id),
    events: db.prepare('SELECT * FROM events WHERE execution_id = ? ORDER BY sequence').all(failed.execution_id),
    snapshots: db.prepare('SELECT * FROM snapshots WHERE execution_id = ? ORDER BY kind').all(failed.execution_id),
    artifacts: db.prepare('SELECT * FROM artifacts WHERE execution_id = ?').all(failed.execution_id),
  }))
  assert.equal(oldRecords.attempts.length, 1)
  assert.equal(oldRecords.attempts[0].status, 'failed')
  assert.equal(oldRecords.attempts[0].error_code, 'publish_failed')
  assert.equal(oldRecords.artifacts.length, 0)

  env.advance(10)
  const retried = await host.tasks.retryTask(host.session, {
    task_id: oldView.task_id, turn_id: oldView.turn_id, execution_id: failed.execution_id,
    expected_revision: oldView.revision, reason: '交付失败后同轮重跑',
  }, metadata())
  assert.equal(retried.attempt_no, 2)
  assert.notEqual(retried.execution_id, failed.execution_id)
  assert.equal(retried.turn_id, failed.turn_id)
  assert.equal(retried.turn_no, 1)
  assert.equal(retried.diagnostic_id, oldView.diagnostic_id)

  await host.execution.tick(host.session)
  const start = env.starts.at(-1)
  assert.equal(start.execution_id, retried.execution_id)
  host.execution.receive({ kind: 'worker.report', version: 1, generation: start.generation,
    command_id: start.command_id, execution_id: start.execution_id, revision: start.revision,
    source_key: 'retry-finish', occurred_at: new Date(env.now()).toISOString(), run: { state: 'finished', evidence: {
      outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: newText,
    } } })
  host.delivery.finishPending()
  const delivered = host.tasks.getTask(host.session, { task_id: failed.task_id })
  assert.equal(delivered.task_result, 'delivered')
  assert.equal(delivered.execution_state, 'Succeeded')
  assert.equal(delivered.execution_id, retried.execution_id)
  assert.equal(delivered.attempt_no, 2)
  assert.equal(delivered.turn_no, 1)
  assert.equal(delivered.diagnostic_id, oldView.diagnostic_id)

  // Old attempt rows, events, manifest and candidate bytes are unchanged; no artifact was added there.
  assert.deepEqual(env.sql(db => ({
    items: db.prepare('SELECT * FROM delivery_items WHERE execution_id = ? ORDER BY item_key').all(failed.execution_id),
    attempts: db.prepare('SELECT * FROM delivery_attempts WHERE execution_id = ? ORDER BY id').all(failed.execution_id),
    events: db.prepare('SELECT * FROM events WHERE execution_id = ? ORDER BY sequence').all(failed.execution_id),
    snapshots: db.prepare('SELECT * FROM snapshots WHERE execution_id = ? ORDER BY kind').all(failed.execution_id),
    artifacts: db.prepare('SELECT * FROM artifacts WHERE execution_id = ?').all(failed.execution_id),
  })), oldRecords)
  assert.equal(await readFile(oldCandidate, 'utf8'), oldText)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM artifacts WHERE execution_id = ?').get(retried.execution_id)).n, 1)

  // The new delivery is bound to the new execution and the same turn, and its bytes do not overwrite the old attempt.
  const listing = host.list(delivered)
  assert.equal(listing.turns.length, 1)
  assert.equal(listing.turns[0].turn_id, failed.turn_id)
  assert.equal(listing.turns[0].turn_no, 1)
  assert.equal(listing.turns[0].execution_id, retried.execution_id)
  assert.equal(listing.turns[0].attempt_no, 2)
  assert.deepEqual(listing.turns[0].attempts.map(attempt => [attempt.attempt_no, attempt.execution_id, attempt.execution_state]), [
    [1, failed.execution_id, 'Failed'],
    [2, retried.execution_id, 'Succeeded'],
  ])
  assert.equal(listing.turns[0].attempts[0].items[0].status, 'transfer_failed')
  assert.equal(listing.turns[0].attempts[0].items[0].artifacts.length, 0)
  assert.equal(listing.turns[0].attempts[1].items[0].status, 'verified')
  assert.equal(listing.turns[0].attempts[1].items[0].artifacts[0].execution_id, retried.execution_id)
  // Selecting the failed attempt returns its own manifest while the turn list keeps both attempts.
  const oldListing = host.list(delivered, failed.execution_id)
  assert.equal(oldListing.execution_id, failed.execution_id)
  assert.equal(oldListing.task_result, 'delivery_failed')
  assert.equal(oldListing.items[0].status, 'transfer_failed')
  assert.equal(oldListing.turns.length, 1)
  assert.equal(oldListing.turns[0].attempts.length, 2)
  const [artifact] = listing.items[0].artifacts
  assert.equal(artifact.execution_id, retried.execution_id)
  assert.equal(artifact.turn_id, failed.turn_id)
  assert.equal(artifact.sha256, hash(newText))
  assert.equal(host.delivery.readArtifact(host.session, artifact.artifact_id).text, newText)
  assert.equal(await readFile(join(env.objectRoot, retried.execution_id, 'result.md'), 'utf8'), newText)
  assert.equal(env.sql(db => db.prepare('SELECT count(*) AS n FROM artifacts').get().n), 1)
  const provenance = await host.dispatch(artifactProvenanceOperation, { artifact_id: artifact.artifact_id })
  assert.equal(provenance.ok, true, JSON.stringify(provenance.error))
  assert.equal(provenance.data.execution_id, retried.execution_id)
  assert.equal(provenance.data.turn_no, 1)
  assert.equal(provenance.data.sha256, hash(newText))
  const freshSnapshot = env.sql(db => db.prepare(
    "SELECT id FROM snapshots WHERE execution_id = ? AND kind = 'context'").get(retried.execution_id))
  assert.equal(provenance.data.context_snapshot_id, freshSnapshot.id)
  assert.notEqual(freshSnapshot.id, oldRecords.snapshots.find(row => row.kind === 'context').id)
})

test('retried turn keeps earlier turn artifacts downloadable and lists old and new attempts separately', async t => {
  const env = await setup(t)
  const host = env.open()
  const first = await host.complete('# 第一轮交付\n')
  host.delivery.finishPending()
  const deliveredFirst = host.tasks.getTask(host.session, { task_id: first.task_id })
  assert.equal(deliveredFirst.task_result, 'delivered')
  const oldArtifact = host.list(deliveredFirst).items[0].artifacts[0]
  assert.equal(oldArtifact.execution_id, first.execution_id)

  env.failNextPublish(1)
  const failed = await host.continueComplete(deliveredFirst, '# 第二轮旧尝试\n')
  host.delivery.finishPending()
  const failedView = host.tasks.getTask(host.session, { task_id: failed.task_id })
  assert.equal(failedView.execution_state, 'Failed')
  assert.equal(failedView.turn_no, 2)
  assert.deepEqual(failedView.allowed_actions, ['retry'])

  env.advance(10)
  const retried = await host.tasks.retryTask(host.session, {
    task_id: failedView.task_id, turn_id: failedView.turn_id, execution_id: failedView.execution_id,
    expected_revision: failedView.revision,
  }, metadata())
  assert.equal(retried.attempt_no, 2)
  assert.equal(retried.turn_no, 2)
  await host.execution.tick(host.session)
  const start = env.starts.at(-1)
  assert.equal(start.execution_id, retried.execution_id)
  host.execution.receive({ kind: 'worker.report', version: 1, generation: start.generation,
    command_id: start.command_id, execution_id: start.execution_id, revision: start.revision,
    source_key: 'retry-second-turn', occurred_at: new Date(env.now()).toISOString(), run: { state: 'finished', evidence: {
      outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: '# 第二轮新尝试\n',
    } } })
  host.delivery.finishPending()
  const delivered = host.tasks.getTask(host.session, { task_id: failed.task_id })
  assert.equal(delivered.task_result, 'delivered')
  assert.equal(delivered.execution_id, retried.execution_id)
  assert.equal(delivered.attempt_no, 2)

  const listing = host.list(delivered)
  assert.equal(listing.turns.length, 2)
  const [firstTurn, secondTurn] = listing.turns
  assert.equal(firstTurn.attempts.length, 1)
  assert.equal(firstTurn.attempts[0].execution_id, first.execution_id)
  assert.equal(firstTurn.attempts[0].items[0].artifacts[0].artifact_id, oldArtifact.artifact_id)
  assert.equal(secondTurn.attempt_no, 2)
  assert.deepEqual(secondTurn.attempts.map(attempt => [attempt.attempt_no, attempt.execution_id]), [
    [1, failed.execution_id],
    [2, retried.execution_id],
  ])
  assert.equal(secondTurn.attempts[0].items[0].status, 'transfer_failed')
  const newArtifact = secondTurn.attempts[1].items[0].artifacts[0]
  assert.equal(newArtifact.execution_id, retried.execution_id)
  assert.notEqual(newArtifact.sha256, oldArtifact.sha256)

  // Earlier turn artifacts stay readable and keep their original execution binding.
  assert.equal(host.delivery.readArtifact(host.session, oldArtifact.artifact_id).text, '# 第一轮交付\n')
  const provenance = await host.dispatch(artifactProvenanceOperation, { artifact_id: oldArtifact.artifact_id })
  assert.equal(provenance.ok, true, JSON.stringify(provenance.error))
  assert.equal(provenance.data.execution_id, first.execution_id)
  assert.equal(provenance.data.turn_no, 1)
  assert.equal(provenance.data.sha256, oldArtifact.sha256)
  // Selecting the failed attempt still resolves while the turn list keeps both attempts.
  const oldAttempt = host.list(delivered, failed.execution_id)
  assert.equal(oldAttempt.execution_id, failed.execution_id)
  assert.equal(oldAttempt.turn_no, 2)
  assert.equal(oldAttempt.task_result, 'delivery_failed')
  assert.equal(oldAttempt.turns[1].attempts.length, 2)
})
