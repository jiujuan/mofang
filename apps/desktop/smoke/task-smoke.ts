import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserWindow } from 'electron'
import {
  agentRunSummaryOperation, commandMetadataSchema, getTaskOperation, operationFailure, recentTasksOperation,
  sessionEventsOperation,
} from '@mofang/contracts/public'
import type { ModelAccess, Operation } from '@mofang/contracts/public'
import type { startServices } from '../src/main/processes.js'
import { smokeMarkdown, truncatedPreviewEnd, truncatedPreviewStart } from './task-smoke-gateway.js'
import type { startTaskSmokeGateway } from './task-smoke-gateway.js'
import { capture, renderer } from './workbench-smoke.js'

const goals = {
  first: '默认空间首个任务', concurrent: '同空间并发任务', queued: '同空间排队任务',
  other: '自建空间任务', stop: '请求停止测试任务',
  denied: '模型权限拒绝测试', limited: '模型限流测试', disconnect: '网关断开测试',
  lengthAnswer: '长回答流式验收任务', tool: '受控工具确认验收任务', truncate: '截断预览验收任务',
}
const followUps = {
  attached: '结合附件继续核对', gated: '等待本轮结束后继续',
}
const routes = ['agnes-cn/agnes-2.5-flash', 'agnes/agnes-3.0-flash'] as const

export function taskSmokeFixture(hostInvoke: ReturnType<typeof startServices>['invoke'], profile: string) {
  const exportDirectory = process.env.MOFANG_TASK_SMOKE_EXPORT_DIR
  if (!exportDirectory || !isAbsolute(exportDirectory)) throw new Error('Smoke export directory missing')
  const output = join(exportDirectory, 'result.md')
  let releaseSubmit = () => {}
  const pendingSubmit = new Promise<void>(resolve => { releaseSubmit = resolve })
  let firstSubmit = true
  let failEvents = false
  let denyTaskReads = false
  let fileDialogs = 0
  let copied = ''
  const uploadQueue: string[][] = []
  const restrictions = new Map<string, ModelAccess>()
  return {
    output,
    releaseSubmit,
    queueUpload(paths: string[]) { uploadQueue.push(paths) },
    chooseUploadFiles() { return uploadQueue.shift() ?? [] },
    disconnectNextEventRead() { failEvents = true },
    denyTaskReads(denied: boolean) { denyTaskReads = denied },
    restrictModel(route: string, access: ModelAccess) { restrictions.set(route, access) },
    clearRestrictions() { restrictions.clear() },
    copied: () => copied,
    writeClipboard: (text: string) => { copied = text },
    async chooseDestination() {
      fileDialogs++
      return fileDialogs === 1 ? undefined : fileDialogs === 2 ? join(profile, 'forbidden.md') : output
    },
    async invoke(operation: Operation, input: unknown, metadata: unknown, signal: AbortSignal) {
      if (denyTaskReads && ['sessions.events', 'tasks.get'].includes(operation.name)) {
        const trace = randomUUID()
        return operationFailure(trace, trace, 'ACCESS_DENIED', 'platform')
      }
      if (operation.name === 'sessions.events' && failEvents) {
        failEvents = false
        const trace = randomUUID()
        return operationFailure(trace, trace, 'PLATFORM_UNAVAILABLE', 'transport')
      }
      const result = await hostInvoke(operation, input, metadata, signal)
      if (operation.name === agentRunSummaryOperation.name && result.ok && restrictions.size) {
        const summary = agentRunSummaryOperation.output.parse(result.data)
        return { ...result, data: { ...summary, model_candidates: summary.model_candidates.map(candidate => ({
          ...candidate, access: restrictions.get(candidate.selection.route) ?? candidate.access,
        })) } }
      }
      if (operation.name !== 'tasks.submit' || !firstSubmit || !result.ok) return result
      firstSubmit = false
      await pendingSubmit
      const request = commandMetadataSchema.parse(metadata)
      return operationFailure(request.request_id, randomUUID(), 'PLATFORM_TIMEOUT', 'transport', true)
    },
  }
}

type Ui = ReturnType<typeof renderer>

async function selectModel(ui: Ui, model: string, provider: string) {
  const trigger = '[data-model-picker-trigger]'
  const matching = `[...document.querySelectorAll('[role="option"]')].find(option => option.textContent.includes(${JSON.stringify(model)}) && option.closest('[role="group"]')?.getAttribute('aria-label') === ${JSON.stringify(provider)} && option.getAttribute('aria-disabled') !== 'true')`
  await ui.waitFor(`document.querySelector(${JSON.stringify(trigger)}) && !document.querySelector(${JSON.stringify(trigger)}).disabled`, model + ' picker ready')
  await ui.click(trigger)
  await ui.waitFor(matching, model + ' option')
  await ui.evaluate(`${matching}.click()`)
  await ui.waitFor(`document.querySelector(${JSON.stringify(trigger)})?.textContent.includes(${JSON.stringify(model)})`, model + ' selected')
}

async function openTask(ui: Ui, goal: string, stage?: string, attempts = 100) {
  const selectors = '[data-task-id]'
  const row = `[...document.querySelectorAll('${selectors}')].find(button => button.title === ${JSON.stringify(goal)})`
  await ui.waitFor(row, goal)
  await ui.evaluate(`${row}.click()`)
  await ui.waitFor(`document.querySelector('[data-open-task]')?.textContent.includes(${JSON.stringify(goal)})`, 'opened ' + goal)
  if (stage) {
    // 交付成功不再显示状态行，改用轮次交付状态属性判断；其它状态仍读中栏底部的状态行。
    const delivered = stage === '已交付'
    await ui.waitFor(`(() => {
      if (${delivered}) {
        const turns = document.querySelectorAll('[data-open-task] [data-turn-status]')
        return turns.length > 0 && turns[turns.length - 1].getAttribute('data-turn-status') === 'delivered'
      }
      const lines = document.querySelectorAll('[data-open-task] [data-turn-status-line]')
      return lines.length > 0 && lines[lines.length - 1].textContent.includes(${JSON.stringify(stage)})
    })()`, goal + ' ' + stage, attempts)
  }
}

// Creating another task in the current workspace swaps the shared bottom composer back from continuation to new-task mode.
async function newTask(ui: Ui) {
  const space = await ui.current()
  await ui.evaluate(`document.querySelector('[data-workspace-id="${space}"]').closest('li').querySelector('button[aria-label$=" 新建任务"]').click()`)
  await ui.waitFor("document.querySelector('#task-draft') && !document.querySelector('[data-open-task]')", 'new task composer')
}

// Timeline and delivery turns start collapsed; open the requested turn before checking its rendered content.
async function openTurn(ui: Ui, attribute: string, turnNo: number) {
  await ui.waitFor(`(() => {
    const turn = document.querySelector('[${attribute}="${turnNo}"]')
    if (!turn) return false
    if (!turn.open) turn.querySelector('summary').click()
    return turn.open
  })()`, 'expanded ' + attribute + ' ' + turnNo)
}

async function describeTaskSmokeFailure(fixture: ReturnType<typeof taskSmokeFixture>, gateway: Awaited<ReturnType<typeof startTaskSmokeGateway>>) {
  const reply = await fixture.invoke(recentTasksOperation, {}, undefined, new AbortController().signal)
  const tasks = reply.ok
    ? recentTasksOperation.output.parse(reply.data).items.map(item => ({
      goal: item.goal, execution_state: item.execution_state, task_result: item.task_result,
      queue_wait: item.queue_wait,
    }))
    : { error: reply.error }
  const firstAt = gateway.trace[0]?.at
  return JSON.stringify({
    gateway: gateway.trace.map(entry => ({ ...entry, ms: firstAt === undefined ? 0 : entry.at - firstAt })),
    holding: gateway.holding(),
    tasks,
  })
}

export async function checkTaskWorkbench(window: BrowserWindow, fixture: ReturnType<typeof taskSmokeFixture>, gateway: Awaited<ReturnType<typeof startTaskSmokeGateway>>) {
  const ui = renderer(window, () => describeTaskSmokeFailure(fixture, gateway))
  await ui.waitFor(ui.ready, 'task workbench')
  // Default landing is the project overview; enter the workspace view for task operations.
  await ui.click(ui.button('工作空间'))
  await ui.waitFor("document.querySelector('[data-current-workspace]')", 'workspace view')
  const initialSpace = await ui.current()
  const draft = '#task-draft'
  const send = ".workbench-composer button[type=submit]"
  const evidence = process.env.MOFANG_TASK_EVIDENCE_DIR

  await selectModel(ui, 'Agnes 2.5 Flash', 'agnes-cn')
  await ui.type(draft, '   ')
  assert.equal(await ui.evaluate(`document.querySelector(${JSON.stringify(send)}).disabled`), true)
  await ui.type(draft, goals.first)
  await ui.evaluate(`document.querySelector('${draft}').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))`)
  assert.equal(await ui.evaluate(`document.querySelector(${JSON.stringify(send)}).getAttribute('aria-label') === '提交中…'`), false)
  gateway.next('hold')
  await ui.evaluate("(() => { const form = document.querySelector('.workbench-composer form'); form.requestSubmit(); form.requestSubmit() })()")
  await ui.waitFor(`document.querySelector(${JSON.stringify(send)}).getAttribute('aria-label') === '提交中…'`, 'submit in flight')

  await ui.click(ui.button('新建工作空间'))
  await ui.type(ui.field, '回环验收空间')
  await ui.key('Enter', 13)
  await ui.waitFor(ui.text('回环验收空间') + ' && !document.querySelector("dialog[open]")', 'new workspace')
  const customSpace = await ui.current()
  assert.notEqual(customSpace, initialSpace)
  await selectModel(ui, 'Agnes 3.0 Flash', 'agnes')
  await ui.type(draft, goals.other)
  fixture.releaseSubmit()
  assert.equal(await ui.evaluate(`document.querySelector('${draft}').value`), goals.other)
  assert.equal(await ui.evaluate("!document.querySelector('[data-open-task]')"), true)
  await ui.key('Enter', 13)
  await openTask(ui, goals.other, '已交付')

  await ui.click(`[data-workspace-id="${initialSpace}"]`)
  await ui.waitFor(ui.text('任务受理待确认'), 'first receipt recovery')
  await ui.clickText('核对并重试原请求')
  await openTask(ui, goals.first, '执行中')
  await newTask(ui)
  gateway.next('hold')
  await ui.type(draft, goals.concurrent)
  await ui.key('Enter', 13)
  await openTask(ui, goals.concurrent, '执行中')
  await newTask(ui)
  await ui.type(draft, goals.queued)
  await ui.key('Enter', 13)
  await openTask(ui, goals.queued, '排队中')
  await ui.waitFor("document.querySelector('[data-queued-count]')?.textContent.includes('同空间 1 个任务排队中')", 'same-workspace queue notice')
  await ui.clickText('取消排队')
  await ui.waitFor(ui.text('已取消排队'), 'queued cancellation')
  await ui.waitFor("!document.querySelector('[data-queued-count]')", 'queue notice cleared')
  assert.deepEqual(gateway.requests, [routes[0], routes[1], routes[0]])

  await openTask(ui, goals.first)
  fixture.disconnectNextEventRead()
  await ui.waitFor(ui.text('进度连接中断'), 'event disconnect')
  gateway.finish()
  await openTurn(ui, 'data-turn-timeline', 1)
  await ui.waitFor(ui.text('成果已通过核验'), 'event reconnect and first delivery')
  await ui.click(`[data-workspace-id="${customSpace}"]`)
  await openTask(ui, goals.other, '已交付')
  assert.equal(await ui.evaluate(`document.querySelector('[aria-label="回环验收空间 的任务"]').textContent.includes('自建空间任务')`), true)
  assert.deepEqual(gateway.requests, [routes[0], routes[1], routes[0]])
  await ui.waitFor(ui.text('请求模型 agnes / Agnes 3.0 Flash'), 'immutable historical route')
  const sha = createHash('sha256').update(smokeMarkdown).digest('hex')
  await ui.waitFor(`document.querySelector('[data-artifact-sha]')?.textContent === ${JSON.stringify(sha)}`, 'delivery SHA-256')
  if (evidence) await capture(window, 't11-delivery', evidence)
  await ui.clickText('预览')
  await ui.waitFor(`(() => {
    const dialog = document.querySelector('dialog[open]')
    if (!dialog) return false
    const content = dialog.textContent ?? ''
    return content.includes('回环交付') && content.includes('Markdown 文档') && content.includes('已核验') &&
      content.includes('[图片：本地]') && content.includes('链接') &&
      !!dialog.querySelector('[data-preview-kind="markdown"]')
  })()`, 'markdown preview')
  assert.equal(await ui.evaluate("!!document.querySelector('dialog[open] img, dialog[open] script, dialog[open] a, dialog[open] iframe') || !!window.smokeExecuted"), false)
  if (evidence) await capture(window, 't11-preview', evidence)
  await ui.key('Escape', 27)
  await ui.waitFor("!document.querySelector('dialog[open]')", 'closed first turn preview')
  await ui.clickText('复制')
  await ui.waitFor(ui.text('已复制成果'), 'copied preview bytes')
  assert.equal(fixture.copied(), smokeMarkdown)
  await ui.clickText('另存')
  await ui.waitFor(ui.text('已取消另存'), 'cancelled save dialog')
  await ui.clickText('另存')
  await ui.waitFor(ui.text('另存失败'), 'failed export')
  await ui.clickText('另存')
  await ui.waitFor(ui.text('成果已另存'), 'successful export')
  assert.equal(createHash('sha256').update(await readFile(fixture.output)).digest('hex'), sha)

  await newTask(ui)
  await selectModel(ui, 'Agnes 2.5 Flash', 'agnes-cn')
  gateway.next('hold')
  await ui.type(draft, goals.stop)
  await ui.key('Enter', 13)
  await openTask(ui, goals.stop, '执行中')
  await ui.clickText('请求停止')
  await ui.waitFor(ui.text('已停止'), 'confirmed runtime interrupt')
  assert.deepEqual(gateway.requests, [routes[0], routes[1], routes[0], routes[0]])

  await newTask(ui)
  gateway.next('disconnect')
  await ui.type(draft, goals.disconnect)
  await ui.key('Enter', 13)
  await openTask(ui, goals.disconnect, '执行失败')
  await ui.waitFor(ui.text('模型请求失败，具体原因未确认'), 'gateway disconnected without delivery')
  assert.equal(await ui.evaluate("!!document.querySelector('[data-artifact-sha]')"), false)

  const modelFailures = [
    { response: 'denied', provider: 'agnes-cn', model: 'Agnes 2.5 Flash', route: routes[0], hint: '请在 Magpie 中检查账号的模型权限',
      access: { state: 'unavailable', reason: 'permission_denied', scope: 'route', cooldown_until: null } },
    { response: 'limited', provider: 'agnes', model: 'Agnes 3.0 Flash', route: routes[1], hint: '预计恢复于',
      access: { state: 'cooldown', reason: 'rate_limited', scope: 'gateway', cooldown_until: new Date(Date.now() + 90_000).toISOString() } },
  ] as const
  for (const { response, provider, model, route, hint, access } of modelFailures) {
    await newTask(ui)
    await selectModel(ui, model, provider)
    gateway.next(response)
    await ui.type(draft, goals[response])
    await ui.key('Enter', 13)
    await openTask(ui, goals[response], '执行失败')
    await ui.waitFor(ui.text('模型请求失败，具体原因未确认'), 'unstructured Pi failure')
    fixture.restrictModel(route, access)
    await newTask(ui)
    await ui.click('button[aria-label="刷新模型目录"]')
    await ui.waitFor(`document.querySelector('#task-draft-hint')?.textContent.includes(${JSON.stringify(hint)})`, response + ' model restriction')
    await ui.type(draft, '受限模型上的新问题')
    assert.equal(await ui.evaluate(`document.querySelector(${JSON.stringify(send)}).disabled`), true)
  }
  assert.deepEqual(gateway.requests, [routes[0], routes[1], routes[0], routes[0], routes[0], routes[0], routes[1]])
  await openTask(ui, goals.other, '已交付')
  assert.equal(await ui.evaluate(`!document.querySelector('[aria-labelledby="task-timeline"] > p[role="status"] > span.text-emerald-600')`), true)
  assert.equal(await ui.evaluate(`document.querySelector('[data-turn-timeline="1"]')?.open`), false)
  await openTurn(ui, 'data-turn-timeline', 1)
  await ui.waitFor(ui.text('成果已通过核验'), 'authorized timeline')
  fixture.denyTaskReads(true)
  await ui.waitFor(ui.text('无法访问此操作') + " && !document.querySelector('[data-open-task], [data-artifact-sha]')", 'revoked task hidden')
  await ui.clickText('重新读取')
  await ui.waitFor(ui.text('无法访问此操作') + " && !document.querySelector('[data-open-task], [data-artifact-sha]')", 'unauthorized retry')
  fixture.denyTaskReads(false)
  await ui.clickText('重新读取')
  await openTurn(ui, 'data-turn-timeline', 1)
  await ui.waitFor(ui.text('成果已通过核验') + " && !!document.querySelector('[data-artifact-sha]')", 'authorized retry')

  const continueInput = '#task-continue'
  const continueRoot = '[data-continue-composer]'
  const continueSection = "document.querySelector('[data-continue-composer]')"
  // Opens the "+" popup first, then picks the only enabled entry that starts the native upload flow.
  const pickFiles = async () => {
    await ui.click('[aria-label="添加续聊附件"]')
    await ui.waitFor("document.querySelector('[data-composer-add-menu]')", 'composer add menu open')
    await ui.click('[data-menu-item="add-file"]')
  }
  const uploadDirectory = process.env.MOFANG_TASK_SMOKE_UPLOAD_DIR ?? ''
  const deliveredTurns = (count: number, turnNo: number, expected: 'delivered' | 'pending') =>
    `document.querySelectorAll('[data-turn-no]').length === ${count} && document.querySelector('[data-turn-no="${turnNo}"]')?.getAttribute('data-turn-status') === '${expected}'`
  await ui.waitFor("document.querySelector('[data-turn-no=\"1\"]') && document.querySelector('[data-delivery-turn=\"1\"]') && document.querySelector('[data-delivery-item=\"result\"]')", 'per-turn conversation and delivery')
  assert.equal(await ui.evaluate(`document.querySelector('[data-delivery-turn="1"]')?.open`), false)
  await openTurn(ui, 'data-delivery-turn', 1)
  assert.equal(await ui.evaluate(`(() => {
    const status = [...document.querySelectorAll('[data-delivery-turn="1"] summary span')]
      .find(item => item.textContent.trim() === '已交付')
    return !!status?.querySelector('svg') && status.classList.contains('text-emerald-600')
  })()`), true)
  await ui.clickText('核验来源')
  await ui.waitFor("document.querySelector('#artifact-provenance-title')?.textContent.includes('result.md')", 'first turn provenance modal')
  const firstProvenance = await ui.evaluate<{ turn: boolean; inputRefs: string }>(`(() => {
    const dialog = document.querySelector('dialog[open]')
    const label = [...dialog.querySelectorAll('dt')].find(item => item.textContent.trim() === '输入引用')
    return { turn: dialog.textContent.includes('第 1 轮'), inputRefs: label?.nextElementSibling?.textContent?.trim() ?? '' }
  })()`)
  assert.equal(firstProvenance.turn, true)
  assert.equal(firstProvenance.inputRefs, '无')
  await ui.clickText('关闭来源')
  await ui.waitFor("!document.querySelector('#artifact-provenance-title')", 'closed first provenance modal')

  fixture.queueUpload([join(uploadDirectory, 'unsupported.exe')])
  await ui.click('[aria-label="添加续聊附件"]')
  await ui.waitFor("document.querySelector('[data-composer-add-menu]')", 'composer add menu open')
  const addMenuState = await ui.evaluate<{ labels: string[]; disabled: string[] }>(`(() => {
    const items = [...document.querySelectorAll('[data-composer-add-menu] [role="menuitem"]')]
    return {
      labels: items.map(item => item.textContent.trim()),
      disabled: items.filter(item => item.getAttribute('aria-disabled') === 'true').map(item => item.getAttribute('data-menu-item') ?? ''),
    }
  })()`)
  assert.deepEqual(addMenuState.labels, ['添加文件', '从资料空间添加文件', '技能', '插件', '压缩', '环境变量'])
  assert.deepEqual(addMenuState.disabled, ['add-space-file', 'skills', 'plugins', 'compress', 'env'])
  await ui.click('[data-menu-item="add-file"]')
  await ui.waitFor("!document.querySelector('[data-composer-add-menu]')", 'composer add menu closed after picking file')
  await ui.waitFor(`${continueSection}.textContent.includes('附件类型不支持')`, 'unsupported attachment error')
  fixture.queueUpload([join(uploadDirectory, 'dup-a', 'same.txt'), join(uploadDirectory, 'dup-b', 'same.txt')])
  await pickFiles()
  await ui.waitFor(`${continueSection}.textContent.includes('附件存在重名')`, 'duplicate attachment error')
  fixture.queueUpload([join(uploadDirectory, 'large.txt')])
  await pickFiles()
  await ui.waitFor(`${continueSection}.textContent.includes('附件大小超过上限')`, 'oversized attachment error')
  assert.equal(await ui.evaluate(`document.querySelectorAll('${continueRoot} ul[aria-label="已添加附件"] li').length`), 0)

  fixture.queueUpload([join(uploadDirectory, 'notes.md')])
  await pickFiles()
  await ui.waitFor(`${continueSection}.textContent.includes('notes.md') && ${continueSection}.textContent.includes('text/markdown')`, 'accepted continuation attachment')
  await ui.waitFor("!document.querySelector('[aria-label=\"添加续聊附件\"]').disabled", 'attachment upload finished')
  assert.equal(await ui.evaluate(`document.querySelectorAll('${continueRoot} ul[aria-label="已添加附件"] li').length`), 1)

  await ui.type(continueInput, followUps.attached)
  await ui.key('Enter', 13)
  await ui.waitFor(deliveredTurns(2, 2, 'delivered'), 'attached continuation delivered')
  assert.equal(await ui.evaluate(`document.querySelector(${JSON.stringify(continueInput)}).value`), '')
  await ui.waitFor(`document.querySelector('[data-turn-no="2"]')?.textContent.includes(${JSON.stringify(followUps.attached)})`, 'second turn user message')
  await ui.waitFor("document.querySelectorAll('[data-delivery-turn]').length === 2 && document.querySelectorAll('[data-artifact-sha]').length === 2", 'per-turn deliveries after continuation')
  await openTurn(ui, 'data-delivery-turn', 2)
  await ui.evaluate(`(() => {
    const turn = document.querySelector('[data-delivery-turn="2"]')
    const button = [...turn.querySelectorAll('button')].find(item => item.textContent.trim() === '预览')
    button.focus(); button.click()
  })()`)
  await ui.waitFor(`(() => {
    const dialog = document.querySelector('dialog[open]')
    if (!dialog) return false
    const content = dialog.textContent ?? ''
    return content.includes('回环交付') && content.includes('Markdown 文档') && content.includes('已核验') &&
      content.includes('[图片：本地]') && content.includes('链接') &&
      !!dialog.querySelector('[data-preview-kind="markdown"]')
  })()`, 'second turn artifact preview')
  assert.equal(await ui.evaluate("!!document.querySelector('dialog[open] img, dialog[open] script, dialog[open] a, dialog[open] iframe') || !!window.smokeExecuted"), false)
  await ui.key('Escape', 27)
  await ui.waitFor("!document.querySelector('dialog[open]')", 'closed second turn preview')
  await ui.evaluate(`(() => {
    const turn = document.querySelector('[data-delivery-turn="2"]')
    const button = [...turn.querySelectorAll('button')].find(item => item.textContent.trim() === '核验来源')
    button.focus(); button.click()
  })()`)
  await ui.waitFor("document.querySelector('#artifact-provenance-title')?.textContent.includes('result.md')", 'second turn provenance modal')
  const secondProvenance = await ui.evaluate<{ turn: boolean; inputRefs: string }>(`(() => {
    const dialog = document.querySelector('dialog[open]')
    const label = [...dialog.querySelectorAll('dt')].find(item => item.textContent.trim() === '输入引用')
    return { turn: dialog.textContent.includes('第 2 轮'), inputRefs: label?.nextElementSibling?.textContent?.trim() ?? '' }
  })()`)
  assert.equal(secondProvenance.turn, true)
  assert.notEqual(secondProvenance.inputRefs, '')
  assert.notEqual(secondProvenance.inputRefs, '无')
  await ui.clickText('关闭来源')
  await ui.waitFor("!document.querySelector('#artifact-provenance-title')", 'closed second provenance modal')

  fixture.queueUpload([join(uploadDirectory, 'followup.txt')])
  await pickFiles()
  await ui.waitFor(`${continueSection}.textContent.includes('followup.txt')`, 'removable continuation attachment')
  await ui.click('button[aria-label="移除附件 followup.txt"]')
  await ui.waitFor(`${continueSection}.querySelectorAll('ul[aria-label="已添加附件"] li').length === 0`, 'removed continuation attachment')

  const heldBefore = gateway.holding()
  gateway.next('hold')
  await ui.type(continueInput, followUps.gated)
  await ui.key('Enter', 13)
  await ui.waitFor(deliveredTurns(3, 3, 'pending'), 'third turn pending')
  await ui.waitFor(`${continueSection}.textContent.includes('AI 正在回答')`, 'running continuation gate')
  // While the turn is running the composer swaps send for a stop button, so no submit control may remain.
  assert.equal(await ui.evaluate(`(() => {
    const form = document.querySelector(${JSON.stringify(continueInput)}).closest('form')
    return !form.querySelector('button[type=submit]') && !!form.querySelector('button[aria-label="停止生成"]')
  })()`), true)
  assert.equal(await ui.evaluate("document.querySelector('[aria-label=\"添加续聊附件\"]').disabled"), true)
  for (let attempt = 0; attempt < 100 && gateway.holding() <= heldBefore; attempt++) await delay(40)
  assert.ok(gateway.holding() > heldBefore, 'Third turn never requested the held gateway response')
  gateway.finish()
  await ui.waitFor(deliveredTurns(3, 3, 'delivered'), 'third turn delivered')
  await ui.waitFor(`!${continueSection}.textContent.includes('AI 正在回答')`, 'continuation gate cleared')
  await ui.waitFor("document.querySelector('[data-task-id][title=\"自建空间任务\"]')?.getAttribute('data-turn-count') === '3'", 'task list turn count')

  // A length-capped answer must be delivered without an execution failure, grow incrementally,
  // and keep the middle column pinned to the bottom until the user scrolls away.
  // The model-failure cases above leave both routes restricted in the catalog; restore it first.
  fixture.clearRestrictions()
  gateway.next('length')
  await newTask(ui)
  await ui.click('button[aria-label="刷新模型目录"]')
  await selectModel(ui, 'Agnes 2.5 Flash', 'agnes-cn')
  await ui.type(draft, goals.lengthAnswer)
  await ui.key('Enter', 13)
  await ui.waitFor("document.querySelector('[data-open-task]')?.textContent.includes('长回答第 1 段')", 'first streamed chunk')
  await ui.waitFor(`(() => {
    const history = document.querySelector('.workbench-history')
    const text = document.querySelector('[data-open-task]')?.textContent ?? ''
    return history && history.scrollHeight - history.clientHeight > 120 &&
      history.scrollHeight - history.clientHeight - history.scrollTop <= 48 &&
      document.querySelector('[data-open-task] [data-answer-state="streaming"]') &&
      !!document.querySelector('[data-open-task] [data-typing-cursor]') &&
      text.includes('长回答第 2 段')
  })()`, 'streamed growth with follow-to-bottom')
  await ui.waitFor(`(() => {
    const turns = document.querySelectorAll('[data-open-task] [data-turn-status]')
    return turns.length > 0 && turns[turns.length - 1].getAttribute('data-turn-status') === 'delivered'
  })()`, 'length-capped answer delivered')
  assert.equal(await ui.evaluate("!!document.querySelector('[data-open-task] [data-answer-state=\"settled\"]')"), true)
  const lengthText = String(await ui.evaluate("document.querySelector('[data-open-task]').textContent"))
  assert.equal(lengthText.includes('本轮执行失败'), false)
  assert.equal(lengthText.includes('续写收尾。'), true)
  // The delivery card inside the answer section repeats a truncated excerpt, so count only rendered answer text.
  const answerText = String(await ui.evaluate(`(() => {
    const section = document.querySelector('[data-open-task] [data-answer-state]')
    if (!section) return ''
    const clone = section.cloneNode(true)
    for (const node of clone.querySelectorAll('button, details')) node.remove()
    return clone.textContent ?? ''
  })()`))
  assert.equal(answerText.split('长回答第 1 段').length - 1, 1, answerText.slice(0, 3000))
  assert.equal(await ui.evaluate("!!document.querySelector('[data-open-task] [data-typing-cursor]')"), false)
  const taskId = String(await ui.evaluate("document.querySelector('[data-open-task]').getAttribute('data-open-task')"))
  const signal = new AbortController().signal
  const taskReply = await fixture.invoke(getTaskOperation, { task_id: taskId }, undefined, signal)
  assert.equal(taskReply.ok, true)
  const sessionId = getTaskOperation.output.parse(taskReply.data).session_id
  const eventsReply = await fixture.invoke(sessionEventsOperation, { session_id: sessionId, limit: 100 }, undefined, signal)
  assert.equal(eventsReply.ok, true)
  const frames = sessionEventsOperation.output.parse(eventsReply.data).frames
  const answerEvents = frames.flatMap(frame => frame.kind !== 'event' ? [] : [frame.event])
    .filter(event => event.event_type === 'assistant.message.start' || event.event_type === 'assistant.message.end' ||
      event.event_type === 'assistant.answer')
    .filter(event => event.event_type === 'assistant.answer' ? true : event.payload.channel === 'answer')
  const byMessage = new Map<string, string[]>()
  for (const event of answerEvents) {
    const messageId = event.payload.message_id
    if (!messageId) continue
    const phases = byMessage.get(messageId) ?? []
    phases.push(event.event_type)
    byMessage.set(messageId, phases)
  }
  assert.ok(byMessage.size >= 1)
  for (const phases of byMessage.values()) {
    assert.equal(phases[0], 'assistant.message.start')
    assert.equal(phases[phases.length - 1], 'assistant.message.end')
    assert.ok(phases.slice(1, -1).length >= 1 && phases.slice(1, -1).every(phase => phase === 'assistant.answer'))
  }
  await ui.evaluate("document.querySelector('.workbench-history').scrollTop = 0")
  await ui.waitFor("document.querySelector('.workbench-history').scrollTop === 0", 'history pauses on user scroll-up')
  await ui.evaluate("(() => { const history = document.querySelector('.workbench-history'); history.scrollTop = history.scrollHeight })()")
  await ui.waitFor(`(() => {
    const history = document.querySelector('.workbench-history')
    return history && history.scrollHeight - history.clientHeight - history.scrollTop <= 48
  })()`, 'history returns to bottom')
  // Restore the multi-turn task expected by the compact-drawer checks below.
  await openTask(ui, goals.other, '已交付')

  // Hover actions on the user question card: copy writes the host clipboard and flashes a green check,
  // then releases focus so the action bar does not stay pinned after the pointer leaves.
  await ui.evaluate(`document.querySelector('[data-open-task] [data-user-message-card] [data-copy-question]').click()`)
  await ui.waitFor(`!!document.querySelector('[data-open-task] [data-user-message-card] [data-copy-question] svg.text-emerald-600')`, 'question copy green check', 200)
  assert.equal(fixture.copied(), goals.other)
  assert.equal(await ui.evaluate("document.activeElement?.getAttribute('data-copy-question') === null"), true)
  // Right-click in the composer shows the paste menu for the text copied above and inserts at the caret.
  await ui.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(continueInput)})
    input.focus()
    input.setSelectionRange(0, 0)
    input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 }))
  })()`)
  await ui.waitFor(`!!document.querySelector('[data-context-menu="composer-paste"] [data-context-menu-item="paste"]')`, 'composer paste menu', 200)
  await ui.evaluate(`document.querySelector('[data-context-menu="composer-paste"] [data-context-menu-item="paste"]').click()`)
  await ui.waitFor(`document.querySelector(${JSON.stringify(continueInput)}).value === ${JSON.stringify(goals.other)}`, 'paste into composer', 200)
  await ui.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(continueInput)})
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await ui.type(continueInput, '前缀')
  await ui.evaluate(`document.querySelector('[data-open-task] [data-user-message-card] [data-fill-composer]').click()`)
  await ui.waitFor(`document.querySelector(${JSON.stringify(continueInput)}).value === ${JSON.stringify('前缀\n' + goals.other)}`, 'question appended to composer', 200)
  await ui.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(continueInput)})
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)

  // Selecting text inside an AI answer and right-clicking shows the copy menu; clicking it writes the
  // selection to the clipboard and appends it to the composer on a new line.
  const selected = await ui.evaluate<string>(`(() => {
    const region = document.querySelector('[data-open-task] [data-answer-selection]')
    const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      if (node.nodeValue.trim().length >= 4) break
    }
    const text = node.nodeValue.trim().slice(0, 4)
    const start = node.nodeValue.indexOf(text)
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, start + text.length)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    region.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 140 }))
    return text
  })()`)
  assert.ok(selected.length >= 4)
  await ui.waitFor(`!!document.querySelector('[data-context-menu="answer-copy"] [data-context-menu-item="copy"]')`, 'answer copy menu', 200)
  await ui.evaluate(`document.querySelector('[data-context-menu="answer-copy"] [data-context-menu-item="copy"]').click()`)
  await ui.waitFor(`document.querySelector(${JSON.stringify(continueInput)}).value === ${JSON.stringify(selected)}`, 'selection appended to composer', 200)
  assert.equal(fixture.copied(), selected)
  await ui.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(continueInput)})
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)

  // A controlled tool request pauses the turn until the one-shot approval is confirmed in the task detail.
  await newTask(ui)
  await selectModel(ui, 'Agnes 2.5 Flash', 'agnes-cn')
  gateway.next('tool')
  await ui.type(draft, goals.tool)
  await ui.key('Enter', 13)
  await openTask(ui, goals.tool, '执行中')
  await ui.waitFor(
    "document.querySelector('[data-approval-card]')?.getAttribute('data-approval-status') === 'Pending'",
    'pending tool approval card', 400,
  )
  const approvalCardText = String(await ui.evaluate("document.querySelector('[data-approval-card]').textContent"))
  assert.ok(approvalCardText.includes('等待确认 · 写入文件'), approvalCardText)
  assert.ok(approvalCardText.includes('fs.write'))
  assert.ok(approvalCardText.includes('审批级别 自动'))
  assert.ok(approvalCardText.includes('approved-note.md'))
  await ui.waitFor("!!document.querySelector('[data-tool-call][data-tool-name=\"fs.write\"][data-tool-status=\"pending\"]')", 'pending tool call card', 200)
  await ui.click('[data-approval-card] [data-approval-action="approve"]')
  await ui.waitFor("document.querySelector('dialog[open]')?.textContent.includes('确认允许一次？')", 'approval decision dialog')
  assert.equal(await ui.evaluate("document.querySelector('dialog[open]').textContent.includes('写入或覆盖工作区内的文件')"), true)
  await ui.clickText('确认允许一次')
  await ui.waitFor("!document.querySelector('dialog[open]')", 'approval decision dialog closed')
  await ui.waitFor("document.querySelector('[data-approval-card]')?.getAttribute('data-approval-status') === 'Approved'", 'approval recorded', 400)
  await ui.waitFor(`(() => {
    const turns = document.querySelectorAll('[data-open-task] [data-turn-status]')
    return turns.length > 0 && turns[turns.length - 1].getAttribute('data-turn-status') === 'delivered'
  })()`, 'tool task delivered', 400)
  await ui.waitFor("document.querySelector('[data-tool-call][data-tool-name=\"fs.write\"]')?.getAttribute('data-tool-status') === 'succeeded'", 'tool call succeeded', 400)

  // An oversized answer stays previewable: the delivery viewer truncates it and shows the explicit notice.
  await newTask(ui)
  await selectModel(ui, 'Agnes 2.5 Flash', 'agnes-cn')
  gateway.next('truncate')
  await ui.type(draft, goals.truncate)
  await ui.key('Enter', 13)
  await openTask(ui, goals.truncate, '已交付', 400)
  await ui.waitFor("!!document.querySelector('[data-delivery-turn=\"1\"] [data-delivery-item=\"result\"]')", 'truncated task delivery item', 300)
  await openTurn(ui, 'data-delivery-turn', 1)
  const previewClick = await ui.evaluate<{ ok: boolean; detail?: string }>(`(async () => {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const turn = document.querySelector('[data-delivery-turn="1"]')
      const button = turn ? [...turn.querySelectorAll('button')].find(item => item.textContent.trim() === '预览') : undefined
      if (button) { button.focus(); button.click(); return { ok: true } }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    const panel = document.querySelector('[aria-labelledby="deliveries-title"]')
    return { ok: false, detail: JSON.stringify({
      hasPanel: !!panel,
      panelText: panel?.textContent?.slice(0, 1500),
      open: document.querySelector('[data-open-task]')?.textContent?.slice(0, 120),
    }) }
  })()`)
  assert.equal(previewClick.ok, true, previewClick.detail)
  await ui.waitFor("!!document.querySelector('dialog[open] [data-preview-truncated]')", 'truncated preview dialog', 400)
  const truncated = await ui.evaluate<{ notice: string; meta: string; kind: string | null; start: boolean; end: boolean }>(`(() => {
    const dialog = document.querySelector('dialog[open]')
    const content = dialog.querySelector('[data-preview-kind]')
    const text = content?.textContent ?? ''
    return {
      notice: dialog.querySelector('[data-preview-truncated]')?.textContent ?? '',
      meta: dialog.querySelector('[data-preview-meta]')?.textContent ?? '',
      kind: content?.getAttribute('data-preview-kind') ?? null,
      start: text.includes(${JSON.stringify(truncatedPreviewStart)}),
      end: text.includes(${JSON.stringify(truncatedPreviewEnd)}),
    }
  })()`)
  assert.match(truncated.notice, /仅显示前 256 KB 或 2,000 行/)
  assert.ok(
    truncated.meta.includes('Markdown 文档') && truncated.meta.includes('已核验') && truncated.meta.includes('字节'),
    truncated.meta,
  )
  assert.equal(truncated.kind, 'markdown')
  assert.equal(truncated.start, true)
  assert.equal(truncated.end, false)
  assert.equal(await ui.evaluate("!!document.querySelector('dialog[open] img, dialog[open] script, dialog[open] a, dialog[open] iframe')"), false)
  await ui.clickText('关闭预览')
  await ui.waitFor("!document.querySelector('dialog[open]')", 'closed truncated preview')

  // Restore the multi-turn task for the compact-drawer checks below.
  await openTask(ui, goals.other, '已交付')

  window.setContentSize(956, 620)
  await ui.waitFor("innerWidth >= 952 && innerWidth <= 960 && document.querySelector('[aria-label=\"打开任务详情\"]')", 'compact task window')
  await ui.click(ui.button('打开任务详情'))
  await ui.waitFor("document.querySelector('dialog.workbench-context[open]') && document.querySelector('dialog.workbench-context [data-delivery-turn=\"3\"]')", 'compact task drawer')
  await ui.key('Escape', 27)
  await ui.waitFor(ui.active(ui.button('打开任务详情')), 'compact task drawer focus restoration')
  window.setContentSize(1152, 760)
  console.log('Mofang task workbench submit, queue, reconnect, stop, provenance, copy and export checked')
  console.log('Mofang task workbench gateway failures, structured restrictions and task access revocation checked')
  console.log('Mofang task workbench continuation, attachments, per-turn delivery and compact drawer checked')
}

export async function checkTaskWorkbenchRestart(window: BrowserWindow) {
  const ui = renderer(window)
  await ui.waitFor(ui.ready, 'restarted task workbench')
  await ui.click(ui.button('工作空间'))
  await ui.waitFor("document.querySelector('[data-current-workspace]')", 'workspace view')
  await openTask(ui, goals.other, '已交付')
  await openTurn(ui, 'data-turn-timeline', 1)
  await ui.waitFor(ui.text('成果已通过核验'), 'reopened timeline')
  await ui.waitFor("document.querySelectorAll('[data-turn-no]').length === 3 && document.querySelector('[data-turn-no=\"2\"]')?.textContent.includes(" + JSON.stringify(followUps.attached) + ") && document.querySelector('[data-turn-no=\"3\"]')?.textContent.includes(" + JSON.stringify(followUps.gated) + ")", 'restored multi-turn conversation')
  await ui.waitFor("document.querySelectorAll('[data-delivery-turn]').length === 3 && document.querySelectorAll('[data-artifact-sha]').length === 3", 'restored per-turn deliveries')
  await ui.waitFor("document.querySelector('[data-task-id][title=\"自建空间任务\"]')?.getAttribute('data-turn-count') === '3'", 'restored turn count')
  await openTurn(ui, 'data-delivery-turn', 3)
  await ui.evaluate(`(() => {
    const turn = document.querySelector('[data-delivery-turn="3"]')
    const button = [...turn.querySelectorAll('button')].find(item => item.textContent.trim() === '预览')
    button.focus(); button.click()
  })()`)
  await ui.waitFor(`(() => {
    const dialog = document.querySelector('dialog[open]')
    if (!dialog) return false
    const content = dialog.textContent ?? ''
    return content.includes('回环交付') && content.includes('Markdown 文档') && content.includes('已核验') &&
      content.includes('[图片：本地]') && content.includes('链接') &&
      !!dialog.querySelector('[data-preview-kind="markdown"]')
  })()`, 'reopened last turn artifact')
  assert.equal(await ui.evaluate("!!document.querySelector('dialog[open] img, dialog[open] script, dialog[open] a, dialog[open] iframe') || !!window.smokeExecuted"), false)
  await ui.clickText('关闭预览')
  const initial = await ui.defaultId()
  await ui.click(`[data-workspace-id="${initial}"]`)
  await openTask(ui, goals.first, '已交付')
  await ui.waitFor(ui.text('请求模型 agnes-cn / Agnes 2.5 Flash'), 'reopened first route')
  console.log('Mofang tasks, routes, timeline and artifact reopened after restart')
}
