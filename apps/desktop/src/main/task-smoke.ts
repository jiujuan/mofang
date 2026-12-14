import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { agentRunSummaryOperation, commandMetadataSchema, operationFailure } from '@mofang/contracts/public'
import type { ModelAccess, Operation } from '@mofang/contracts/public'
import type { startServices } from './processes.js'
import { smokeMarkdown } from './task-smoke-gateway.js'
import type { startTaskSmokeGateway } from './task-smoke-gateway.js'
import { capture, renderer } from './workbench-smoke.js'

const goals = {
  first: '默认空间首个任务', queued: '同空间排队任务', other: '自建空间任务', stop: '请求停止测试任务',
  denied: '模型权限拒绝测试', limited: '模型限流测试', disconnect: '网关断开测试',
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
  const restrictions = new Map<string, ModelAccess>()
  return {
    output,
    releaseSubmit,
    disconnectNextEventRead() { failEvents = true },
    denyTaskReads(denied: boolean) { denyTaskReads = denied },
    restrictModel(route: string, access: ModelAccess) { restrictions.set(route, access) },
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

async function selectModel(ui: Ui, provider: string, model: string) {
  const choose = async (label: string, value: string, textMatch = false) => {
    const selector = JSON.stringify('select[aria-label="' + label + '"]')
    await ui.waitFor(`[...document.querySelector(${selector}).options].some(option => ${textMatch ? 'option.textContent' : 'option.value'} === ${JSON.stringify(value)})`, value)
    await ui.evaluate(`(() => {
      const select = document.querySelector(${selector})
      const option = [...select.options].find(option => ${textMatch ? 'option.textContent' : 'option.value'} === ${JSON.stringify(value)})
      select.value = option.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
  }
  await choose('Provider', provider)
  await choose('模型', model, true)
}

async function openTask(ui: Ui, goal: string, stage?: string) {
  const selectors = '[data-task-id]'
  const row = `[...document.querySelectorAll('${selectors}')].find(button => button.title === ${JSON.stringify(goal)})`
  await ui.waitFor(stage ? `${row}?.textContent.includes(${JSON.stringify(stage)})` : row, goal + ' ' + (stage ?? ''))
  await ui.evaluate(`${row}.click()`)
  await ui.waitFor(`document.querySelector('[data-open-task]')?.textContent.includes(${JSON.stringify(goal)})`, 'opened ' + goal)
}

export async function checkTaskWorkbench(window: BrowserWindow, fixture: ReturnType<typeof taskSmokeFixture>, gateway: Awaited<ReturnType<typeof startTaskSmokeGateway>>) {
  const ui = renderer(window)
  await ui.waitFor(ui.ready, 'task workbench')
  const initialSpace = await ui.current()
  const draft = '#task-draft'
  const send = ".workbench-composer button[type=submit]"
  const evidence = process.env.MOFANG_TASK_EVIDENCE_DIR

  await selectModel(ui, 'agnes-cn', 'Agnes 2.5 Flash')
  await ui.type(draft, '   ')
  assert.equal(await ui.evaluate(`document.querySelector(${JSON.stringify(send)}).disabled`), true)
  await ui.type(draft, goals.first)
  await ui.evaluate(`document.querySelector('${draft}').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))`)
  assert.equal(await ui.evaluate(ui.text('提交中…')), false)
  gateway.next('hold')
  await ui.evaluate("(() => { const form = document.querySelector('.workbench-composer form'); form.requestSubmit(); form.requestSubmit() })()")
  await ui.waitFor(ui.text('提交中…'), 'submit in flight')

  await ui.click(ui.button('新建工作空间'))
  await ui.type(ui.field, '回环验收空间')
  await ui.key('Enter', 13)
  await ui.waitFor(ui.text('回环验收空间') + ' && !document.querySelector("dialog[open]")', 'new workspace')
  const customSpace = await ui.current()
  assert.notEqual(customSpace, initialSpace)
  await selectModel(ui, 'agnes', 'Agnes 3.0 Flash')
  await ui.type(draft, goals.other)
  fixture.releaseSubmit()
  assert.equal(await ui.evaluate(`document.querySelector('${draft}').value`), goals.other)
  assert.equal(await ui.evaluate("!document.querySelector('[data-open-task]')"), true)
  await ui.key('Enter', 13)
  await openTask(ui, goals.other, '排队中')

  await ui.click(`[data-workspace-id="${initialSpace}"]`)
  await ui.waitFor(ui.text('任务受理待确认'), 'first receipt recovery')
  await ui.clickText('核对并重试原请求')
  await openTask(ui, goals.first, '执行中')
  await ui.type(draft, goals.queued)
  await ui.key('Enter', 13)
  await openTask(ui, goals.queued, '排队中')
  await ui.clickText('取消排队')
  await ui.waitFor(ui.text('已取消排队'), 'queued cancellation')
  assert.deepEqual(gateway.requests, [routes[0]])

  await openTask(ui, goals.first)
  fixture.disconnectNextEventRead()
  await ui.waitFor(ui.text('进度连接中断'), 'event disconnect')
  gateway.finish()
  await ui.waitFor(ui.text('成果已通过核验'), 'event reconnect and first delivery')
  await ui.click(`[data-workspace-id="${customSpace}"]`)
  await openTask(ui, goals.other, '已交付')
  assert.equal(await ui.evaluate(`document.querySelector('[aria-label="当前空间的任务"]').textContent.includes('暂无任务')`), false)
  assert.deepEqual(gateway.requests, routes)
  await selectModel(ui, 'agnes-cn', 'Agnes 2.5 Flash')
  await ui.waitFor(ui.text('请求模型 agnes / Agnes 3.0 Flash'), 'immutable historical route')
  const sha = createHash('sha256').update(smokeMarkdown).digest('hex')
  await ui.waitFor(`document.querySelector('[data-artifact-sha]')?.textContent === ${JSON.stringify(sha)}`, 'delivery SHA-256')
  if (evidence) await capture(window, 't11-delivery', evidence)
  await ui.clickText('预览')
  await ui.waitFor("document.querySelector('dialog pre')", 'plain preview')
  assert.equal(await ui.evaluate("document.querySelector('dialog pre').textContent"), smokeMarkdown)
  assert.equal(await ui.evaluate("!!document.querySelector('dialog pre img, dialog pre script, dialog pre a') || !!window.smokeExecuted"), false)
  if (evidence) await capture(window, 't11-preview', evidence)
  await ui.key('Escape', 27)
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

  gateway.next('hold')
  await ui.type(draft, goals.stop)
  await ui.key('Enter', 13)
  await openTask(ui, goals.stop, '执行中')
  await ui.clickText('请求停止')
  await ui.waitFor(ui.text('已停止'), 'confirmed runtime interrupt')
  assert.deepEqual(gateway.requests, [...routes, routes[0]])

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
    await selectModel(ui, provider, model)
    gateway.next(response)
    await ui.type(draft, goals[response])
    await ui.key('Enter', 13)
    await openTask(ui, goals[response], '执行失败')
    await ui.waitFor(ui.text('模型请求失败，具体原因未确认'), 'unstructured Pi failure')
    fixture.restrictModel(route, access)
    await ui.click('button[aria-label="刷新模型目录"]')
    await ui.waitFor(`document.querySelector('#task-draft-hint')?.textContent.includes(${JSON.stringify(hint)})`, response + ' model restriction')
    await ui.type(draft, '受限模型上的新问题')
    assert.equal(await ui.evaluate(`document.querySelector(${JSON.stringify(send)}).disabled`), true)
  }
  assert.deepEqual(gateway.requests, [...routes, routes[0], routes[0], ...routes])
  await openTask(ui, goals.other, '已交付')
  await ui.waitFor(ui.text('成果已通过核验'), 'authorized timeline')
  fixture.denyTaskReads(true)
  await ui.waitFor(ui.text('无法访问此操作') + " && !document.querySelector('[data-open-task], [data-artifact-sha]')", 'revoked task hidden')
  await ui.clickText('重新读取')
  await ui.waitFor(ui.text('无法访问此操作') + " && !document.querySelector('[data-open-task], [data-artifact-sha]')", 'unauthorized retry')
  fixture.denyTaskReads(false)
  await ui.clickText('重新读取')
  await ui.waitFor(ui.text('成果已通过核验') + " && !!document.querySelector('[data-artifact-sha]')", 'authorized retry')
  console.log('Mofang task workbench submit, queue, reconnect, stop, provenance, copy and export checked')
  console.log('Mofang task workbench gateway failures, structured restrictions and task access revocation checked')
}

export async function checkTaskWorkbenchRestart(window: BrowserWindow) {
  const ui = renderer(window)
  await ui.waitFor(ui.ready, 'restarted task workbench')
  await openTask(ui, goals.other, '已交付')
  await ui.waitFor(ui.text('成果已通过核验'), 'reopened timeline')
  await ui.clickText('预览')
  await ui.waitFor("document.querySelector('dialog pre')", 'reopened artifact')
  assert.equal(await ui.evaluate("document.querySelector('dialog pre').textContent"), smokeMarkdown)
  await ui.clickText('关闭预览')
  const initial = await ui.defaultId()
  await ui.click(`[data-workspace-id="${initial}"]`)
  await openTask(ui, goals.first, '已交付')
  await ui.waitFor(ui.text('请求模型 agnes-cn / Agnes 2.5 Flash'), 'reopened first route')
  console.log('Mofang tasks, routes, timeline and artifact reopened after restart')
}
