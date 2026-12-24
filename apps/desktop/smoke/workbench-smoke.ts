import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { commandMetadataSchema, operationFailure, type Operation } from '@mofang/contracts/public'
import { screen } from 'electron'
import type { BrowserWindow } from 'electron'
import type { startServices } from '../src/main/processes.js'
import { checkAdminWorkflow, checkWorkspaceArchive } from './admin-smoke.js'

type HostInvoke = ReturnType<typeof startServices>['invoke']

export function workbenchSmokeFixture(hostInvoke: HostInvoke, profile: string) {
  let statuses = 0
  let lists = 0
  let loseCreateReply = true
  let loseBindReply = false
  let expireNextGrant = false
  let pickerCalls = 0
  let nextDirectory: string | undefined
  let pauseNextList: Promise<void> | undefined
  const selectedA = join(profile, 'selected-a')
  const selectedB = join(profile, 'selected-b')
  mkdirSync(selectedA, { recursive: true })
  mkdirSync(selectedB, { recursive: true })
  writeFileSync(join(selectedA, 'notes.txt'), 'selected directory A\n')
  writeFileSync(join(selectedB, 'notes.txt'), 'selected directory B\n')
  return {
    selectedA, selectedB,
    pauseListUntil(released: Promise<void>) { pauseNextList = released },
    pickDirectory(path: string | undefined) { nextDirectory = path },
    pickerCalls: () => pickerCalls,
    async chooseDirectory() {
      pickerCalls++
      const value = nextDirectory
      nextDirectory = undefined
      return value
    },
    loseBindReplyOnce() { loseBindReply = true },
    expireNextGrantOnce() { expireNextGrant = true },
    async invoke(operation: Operation, input: unknown, metadata: unknown, signal: AbortSignal) {
      const trace = randomUUID()
      if (operation.name === 'platform.getStatus') {
        statuses++
        if (statuses <= 2) return {
          ok: true as const, request_id: trace, trace_id: trace,
          data: { initialized: false, database: statuses === 1 ? 'unavailable' : 'ready', worker: 'starting' },
        }
      }
      if (operation.name === 'workspaces.list') {
        lists++
        if (lists === 1) return operationFailure(trace, trace, 'PLATFORM_UNAVAILABLE', 'transport')
        const pause = pauseNextList
        pauseNextList = undefined
        const result = await hostInvoke(operation, input, metadata, signal)
        await pause
        return result
      }
      const result = await hostInvoke(operation, input, metadata, signal)
      if (operation.name === 'directories.issueGrant' && result.ok && expireNextGrant) {
        expireNextGrant = false
        const data = typeof result.data === 'object' && result.data !== null ? result.data as Record<string, unknown> : {}
        return { ...result, data: { ...data, expires_at: new Date(Date.now() - 1000).toISOString() } }
      }
      if (operation.name === 'workspaces.create' && result.ok && loseCreateReply) {
        loseCreateReply = false
        const request = commandMetadataSchema.parse(metadata)
        return operationFailure(request.request_id, trace, 'PLATFORM_TIMEOUT', 'transport', true)
      }
      if (operation.name === 'workspaces.bindDirectory' && result.ok && loseBindReply) {
        loseBindReply = false
        const request = commandMetadataSchema.parse(metadata)
        return operationFailure(request.request_id, trace, 'PLATFORM_TIMEOUT', 'transport', true)
      }
      return result
    },
  }
}

export function renderer(window: BrowserWindow, describeFailure?: () => Promise<string> | string) {
  const { webContents } = window
  async function evaluate<T>(expression: string): Promise<T> {
    let reply: { value: T } | { error: string }
    try {
      reply = await webContents.executeJavaScript(`(async () => {
        try { return { value: await (${expression}) } }
        catch (error) { return { error: String(error) } }
      })()`)
    } catch (error) {
      throw new Error(`Workbench renderer script rejected: ${String(error)} [${expression.slice(0, 240)}]`, { cause: error })
    }
    if ('error' in reply) throw new Error(`Workbench renderer: ${reply.error} [${expression}]`)
    return reply.value
  }
  async function waitFor(expression: string, label: string, attempts = 100) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await evaluate(`Boolean(${expression})`)) return
      await delay(40)
    }
    const snapshot = await evaluate<string>("document.body.innerText.slice(0, 1500)")
    const diagnostics = describeFailure ? await describeFailure() : ''
    throw new Error(`Desktop workbench smoke timed out waiting for ${label}\n${snapshot}${diagnostics ? '\n[diagnostics] ' + diagnostics : ''}`)
  }
  const element = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`
  const button = (label: string) => `[aria-label="${label}"]`
  const click = async (selector: string) => {
    await evaluate(`(() => { const target = ${element(selector)}; target.focus(); target.click() })()`)
  }
  const clickText = async (label: string) => {
    await evaluate(`(() => {
      const buttons = [...document.querySelectorAll('button')]
      const target = buttons.find(item => item.textContent.trim() === ${JSON.stringify(label)})
      if (!target) throw new Error('Button not found: ' + ${JSON.stringify(label)} + ' — available: '
        + JSON.stringify(buttons.map(item => item.textContent.trim()).filter(Boolean)))
      target.focus()
      target.click()
    })()`)
  }
  const text = (value: string) => `document.body.innerText.includes(${JSON.stringify(value)})`
  const field = 'dialog[open] input'
  const active = (selector: string) => `document.activeElement === ${element(selector)}`
  const type = async (selector: string, value: string) => {
    await evaluate(`(() => { const field = ${element(selector)}; field.focus(); field.select() })()`)
    await webContents.debugger.sendCommand('Input.insertText', { text: value })
  }
  const key = async (key: 'Escape' | 'Enter' | 'Tab' | 'ArrowRight' | 'ArrowLeft' | 'Home' | 'End', code: number) => {
    await webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: key === 'Enter' ? 'keyDown' : 'rawKeyDown',
      key, code: key, windowsVirtualKeyCode: code, ...(key === 'Enter' ? { text: '\r' } : {}),
    })
    await webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code })
  }
  const drag = async (selector: string, dx: number) => {
    const center = await evaluate<{ x: number, y: number }>(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`)
    const mouse = (type: string, x: number, buttons: number) => webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type, x, y: center.y, button: 'left', buttons, clickCount: 1,
    })
    await mouse('mouseMoved', center.x, 0)
    await mouse('mousePressed', center.x, 1)
    await mouse('mouseMoved', center.x + dx, 1)
    await mouse('mouseReleased', center.x + dx, 0)
  }
  const current = () => evaluate<string>("document.querySelector('[data-current-workspace]').dataset.currentWorkspace")
  const defaultId = () => evaluate<string>("(async () => (await window.desktop.listWorkspaces({})).data.items.find(item => item.is_default).workspace_id)()")
  const ready = 'document.querySelector("[data-ready=true]")'
  return { evaluate, waitFor, button, click, clickText, text, field, active, type, key, drag, current, defaultId, ready }
}

export async function capture(window: BrowserWindow, name: string, directory = process.env.MOFANG_WORKBENCH_EVIDENCE_DIR) {
  if (!directory) return
  await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
  const image = await window.webContents.capturePage(undefined, { stayHidden: true })
  assert.ok(!image.isEmpty(), `Missing ${name} workbench screenshot`)
  await writeFile(join(directory, `workbench-${name}.png`), image.toPNG())
}

async function checkLayouts(window: BrowserWindow, ui: ReturnType<typeof renderer>) {
  const { evaluate, waitFor, button, click, active, key, drag } = ui
  const { webContents } = window
  const context = '[data-context-toggle]'
  const sidebarGrip = '[aria-label="调整工作空间栏宽度"]'
  const contextGrip = '[aria-label="调整任务详情栏宽度"]'
  const paneWidths = `({
    sidebar: document.querySelector('aside.workbench-sidebar')?.clientWidth,
    context: document.querySelector('aside.workbench-context')?.clientWidth,
    canvas: document.querySelector('.workbench-main').clientWidth
  })`
  const dimensions = await evaluate<{ width: number, height: number, sidebar: number, context: number, canvas: number }>(`({
    width: innerWidth, height: innerHeight, ...${paneWidths}
  })`)
  // 设计尺寸是 1152×760 的内容区，窗口外框按宽 16、高 40 预留。
  const { workAreaSize } = screen.getPrimaryDisplay()
  const designFits = workAreaSize.width >= 1168 && workAreaSize.height >= 800
  if (designFits) {
    assert.equal(Math.abs(dimensions.width - 1152) <= 4 && Math.abs(dimensions.height - 760) <= 4, true, JSON.stringify(dimensions))
  } else {
    // 屏幕放不下时系统会把窗口限制在屏幕内（1024×768 的构建机上只有 1008×681），设计尺寸无从核对。
    // 之后的断言都相对实际宽度，三栏仍须按默认布局排布。
    console.log(`Mofang workbench default window limited to ${dimensions.width}x${dimensions.height} by a ${workAreaSize.width}x${workAreaSize.height} work area`)
  }
  // CSS grid tracks: 58px rail, 220px sidebar, 8px grips and 292px context; no pane borders at this width.
  assert.deepEqual([dimensions.sidebar, dimensions.context, dimensions.canvas], [220, 292, dimensions.width - 586])
  const pinned = `(() => {
    const composer = document.querySelector('.workbench-composer').getBoundingClientRect()
    const history = document.querySelector('.workbench-history').getBoundingClientRect()
    return {
      composerTop: composer.top, historyBottom: history.bottom, composerBottom: composer.bottom,
      innerHeight, scrollWidth: document.documentElement.scrollWidth, innerWidth,
      ok: Math.abs(composer.top - history.bottom) < 0.5 && composer.bottom <= innerHeight + 0.5
        && document.documentElement.scrollWidth === innerWidth,
    }
  })()`
  const pinnedState = await evaluate<{ ok: boolean }>(pinned)
  assert.equal(pinnedState.ok, true, JSON.stringify(pinnedState))

  // 侧栏分组标题：字号 10px，hover 底色与任务行同宽（w-full 铺满滚动容器）。
  const headings = await evaluate<{
    row: number,
    workspaces: { size: string, width: number } | null,
    recent: { size: string, width: number } | null
  }>(`(() => {
    const scroller = document.querySelector('.workbench-sidebar-scroll')
    const style = getComputedStyle(scroller)
    const row = Math.round(scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
    const read = selector => {
      const button = document.querySelector(selector)
      return button ? { size: getComputedStyle(button).fontSize, width: Math.round(button.getBoundingClientRect().width) } : null
    }
    return { row, workspaces: read('button[aria-controls="workspace-list"]'), recent: read('button[aria-controls="recent-task-list"]') }
  })()`)
  for (const name of ['workspaces', 'recent'] as const) {
    const value = headings[name]
    if (!value) continue
    assert.equal(value.size, '10px', `${name} heading font size: ${JSON.stringify(value)}`)
    assert.equal(value.width, headings.row, `${name} heading hover track matches task row width: ${JSON.stringify(headings)}`)
  }
  await capture(window, 'default')

  // 分隔条：hover 高亮、拖动改宽、上下限钳制、键盘调整、双击复位与持久化。
  // 把手用 aria 值公开前端算出的上下限：主画布保留最小宽度后，小屏幕上的上限会低于设计值 360 和 480。
  const gripRange = (selector: string) => evaluate<{ now: number, min: number, max: number }>(`(() => {
    const grip = document.querySelector(${JSON.stringify(selector)})
    return {
      now: Number(grip.getAttribute('aria-valuenow')), min: Number(grip.getAttribute('aria-valuemin')),
      max: Number(grip.getAttribute('aria-valuemax')),
    }
  })()`)
  const sidebarWidth = `${paneWidths}.sidebar`
  const sidebarRange = await gripRange(sidebarGrip)
  assert.deepEqual([sidebarRange.now, sidebarRange.min], [220, 160], `sidebar grip range: ${JSON.stringify(sidebarRange)}`)
  if (designFits) assert.equal(sidebarRange.max, 360, `sidebar grip max at the design window size: ${JSON.stringify(sidebarRange)}`)
  const lineColor = async (selector: string) => evaluate<string>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)}), '::before').backgroundColor`)
  const resting = await lineColor(sidebarGrip)
  const center = await evaluate<{ x: number, y: number }>(`(() => {
    const rect = document.querySelector(${JSON.stringify(sidebarGrip)}).getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: center.x, y: center.y })
  assert.notEqual(await lineColor(sidebarGrip), resting, 'grip highlights on hover')

  await drag(sidebarGrip, 60)
  await waitFor(`Math.abs(${sidebarWidth} - ${Math.min(220 + 60, sidebarRange.max)}) <= 1`, 'sidebar widened by drag')
  const dragged = await evaluate<{ sidebar: number, context: number, canvas: number, stored: string }>(`({
    ...${paneWidths}, stored: localStorage.getItem('mofang:panel-widths')
  })`)
  assert.equal(dragged.context, 292, 'dragging sidebar keeps context width')
  assert.equal(dragged.canvas + dragged.sidebar, dimensions.width - 366, 'canvas shrinks as sidebar grows')
  assert.deepEqual(JSON.parse(dragged.stored ?? '{}').sidebar, dragged.sidebar, 'width persisted to localStorage')

  await drag(sidebarGrip, 1000)
  await waitFor(`${sidebarWidth} === ${sidebarRange.max}`, 'sidebar clamped to max')
  await drag(sidebarGrip, -1000)
  await waitFor(`${sidebarWidth} === 160`, 'sidebar clamped to min')

  await click(sidebarGrip)
  await key('End', 35)
  assert.equal((await evaluate<{ sidebar: number }>(paneWidths)).sidebar, sidebarRange.max, 'End moves grip to max')
  await key('Home', 36)
  assert.equal((await evaluate<{ sidebar: number }>(paneWidths)).sidebar, 160, 'Home moves grip to min')
  await key('ArrowRight', 39)
  assert.equal((await evaluate<{ sidebar: number }>(paneWidths)).sidebar, 176, 'ArrowRight nudges sidebar by 16px')

  await evaluate(`document.querySelector(${JSON.stringify(sidebarGrip)}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  await waitFor("document.querySelector('aside.workbench-sidebar').clientWidth === 220", 'double click resets widths')
  assert.equal((await evaluate<{ context: number }>(paneWidths)).context, 292, 'reset restores context width')

  // 侧栏折叠：标题行的折叠按钮收起整栏，rail 入口负责展开，宽度记忆不丢，状态持久化。
  const collapseButton = button('折叠工作空间栏')
  const railWorkspace = button('工作空间')
  await click(collapseButton)
  await waitFor("!document.querySelector('aside.workbench-sidebar') && document.querySelector('.workbench').dataset.sidebarCollapsed === 'true'", 'sidebar collapsed')
  const collapsed = await evaluate<{ canvas: number, expanded: string | null, stored: string | null, railFocused: boolean }>(`({
    canvas: document.querySelector('.workbench-main').clientWidth,
    expanded: document.querySelector(${JSON.stringify(railWorkspace)})?.getAttribute('aria-expanded') ?? null,
    stored: localStorage.getItem('mofang:sidebar-collapsed'),
    railFocused: document.activeElement === document.querySelector(${JSON.stringify(railWorkspace)}),
  })`)
  assert.equal(collapsed.canvas, dimensions.canvas + 220 + 8, 'collapsed sidebar hands its track to main')
  assert.equal(collapsed.expanded, 'false', 'rail entry reports collapsed state')
  assert.equal(collapsed.stored, 'true', 'collapsed state persisted')
  assert.equal(collapsed.railFocused, true, 'focus moves to rail entry on collapse')
  await click(railWorkspace)
  await waitFor("document.querySelector('aside.workbench-sidebar')?.clientWidth === 220", 'sidebar restored from rail')
  // The rail entry stays rendered as a toggle in both states and reports the expanded sidebar.
  assert.equal(await evaluate<string>(`document.querySelector(${JSON.stringify(railWorkspace)})?.getAttribute('aria-expanded') ?? 'missing'`), 'true', 'rail entry reports expanded state')
  assert.equal(await evaluate<boolean>(`document.activeElement === document.querySelector(${JSON.stringify(collapseButton)})`), true, 'focus returns to collapse button on expand')

  const contextRange = await gripRange(contextGrip)
  assert.equal(contextRange.now, 292, `context grip range: ${JSON.stringify(contextRange)}`)
  await drag(contextGrip, -50)
  await waitFor(`Math.abs(${paneWidths}.context - ${Math.min(292 + 50, contextRange.max)}) <= 1`, 'context widened by left drag')
  await evaluate(`document.querySelector(${JSON.stringify(contextGrip)}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  await waitFor("document.querySelector('aside.workbench-context').clientWidth === 292", 'context reset')

  await click('[data-context-close]')
  await waitFor(active(context), 'focus after collapsing detail panel')
  await click(context)
  await waitFor(active('[data-context-close]'), 'focus in reopened detail panel')

  window.setContentSize(956, 620)
  await waitFor("innerWidth >= 952 && innerWidth <= 960 && document.querySelector('[data-context-toggle]')", 'compact window')
  await click(context)
  await waitFor("document.querySelector('dialog.workbench-context[open]')", 'detail drawer')
  await waitFor(active('[data-context-close]'), 'drawer close focus')
  await capture(window, 'compact')
  await key('Escape', 27)
  await waitFor(active(context), 'detail drawer focus restoration')

  window.setSize(760, 540)
  const spaces = button('打开工作空间')
  await waitFor("innerWidth <= 768 && document.querySelector('[aria-label=打开工作空间]')", 'minimum Electron window')
  await click(spaces)
  await waitFor("document.querySelector('dialog.workbench-sidebar[open]')", 'workspace drawer')
  // 抽屉内的焦点顺序：关闭按钮、任务搜索框、筛选入口，然后才是第一个工作空间。
  await waitFor(active(button('关闭工作空间')), 'workspace drawer initial focus')
  await key('Tab', 9)
  await waitFor(active('[data-task-search]'), 'Tab to the task search field')
  await key('Tab', 9)
  await waitFor(active(button('筛选任务')), 'Tab to the task filter trigger')
  await key('Tab', 9)
  await waitFor("document.activeElement.matches('[data-workspace-id]')", 'Tab through the workspace drawer')
  await capture(window, 'minimum')
  await key('Escape', 27)
  await waitFor(active(spaces), 'workspace drawer focus restoration')
  assert.equal((await evaluate<{ ok: boolean }>(pinned)).ok, true)
  console.log('Mofang workbench default, compact and minimum Electron layouts checked')
}

async function checkDirectoryWorkflow(
  ui: ReturnType<typeof renderer>,
  fixture: ReturnType<typeof workbenchSmokeFixture>,
  firstId: string,
) {
  const { evaluate, waitFor, button, click, clickText, text, field, active, type, key, current } = ui
  const create = button('新建工作空间')
  const openSettings = async (id: string) => {
    await click(`[data-workspace-id="${id}"] ~ button[aria-label$="更多操作"]`)
    await waitFor("document.querySelectorAll('[role=menuitem]').length > 0", 'workspace menu')
    // Closed menus may linger briefly during exit; pick the last rendered popup item (the open menu).
    await evaluate("[...document.querySelectorAll('[role=menuitem]')].filter(item => item.textContent.includes('修改工作空间')).at(-1).click()")
    await waitFor("document.querySelector('dialog[open] [data-directory-settings]')", 'workspace directory settings')
  }
  const dialogHas = (condition: string) => `(() => { const dialog = document.querySelector('dialog[open]'); return !!dialog && (${condition}) })()`

  await click(create)
  await waitFor(active(field), 'directory create name focus')
  await key('Tab', 9)
  await waitFor(active('[data-directory-mode="default"]'), 'Tab to default directory choice')
  await key('Tab', 9)
  await waitFor(active('[data-directory-mode="selected"]'), 'Tab to native directory choice')

  // Cancelling the native picker keeps the previous default selection and creates no grant.
  fixture.pickDirectory(undefined)
  await click('[data-directory-mode="selected"]')
  await waitFor("!document.querySelector('[data-directory-mode=\"selected\"]').textContent.includes('正在打开')", 'cancelled directory picker')
  assert.equal(await evaluate("document.querySelector('[data-directory-mode=\"default\"]').getAttribute('aria-pressed')"), 'true')
  assert.equal(await evaluate("document.querySelector('dialog[open] input').value"), '')
  assert.equal(fixture.pickerCalls(), 1)

  // An expired grant is rejected before binding and requires selecting again.
  fixture.expireNextGrantOnce()
  fixture.pickDirectory(fixture.selectedA)
  await click('[data-directory-mode="selected"]')
  await waitFor(text('目录授权已过期，请重新选择目录'), 'expired directory grant')
  assert.equal(await evaluate("document.querySelector('[data-directory-mode=\"default\"]').getAttribute('aria-pressed')"), 'true')
  assert.equal(await evaluate("document.querySelector('dialog[open] input').value"), '')

  // A successful selection fills an empty name from the directory display name.
  fixture.pickDirectory(fixture.selectedA)
  await click('[data-directory-mode="selected"]')
  await waitFor("document.querySelector('[data-directory-grant]')?.textContent.includes('selected-a')", 'selected directory grant')
  await waitFor("document.querySelector('dialog[open] input').value === 'selected-a'", 'directory name autofill')
  await waitFor(text('回写时可能新增、覆盖或删除'), 'directory overwrite warning')
  await type(field, '选定目录空间')
  await clickText('新建')
  await waitFor(dialogHas("dialog.textContent.includes('确认目录信任') && dialog.querySelector('[data-directory-trust=\"untrusted\"]')"), 'trust confirmation step')
  assert.equal(await evaluate("document.querySelector('dialog[open]').textContent.includes('修订 1')"), true)
  assert.equal(await evaluate("document.activeElement === document.querySelector('dialog[open] [data-initial-focus]')"), true, 'confirm trust initial focus')
  await click('[data-directory-trust-action="trusted"]')
  await waitFor("!document.querySelector('dialog[open]')", 'trust confirmed closes editor')
  await waitFor("document.querySelector('[data-directory-hint]')?.textContent.includes('selected-a') && document.querySelector('[data-directory-hint]')?.textContent.includes('已信任')", 'trusted directory composer hint')
  const selectedId = await current()
  assert.notEqual(selectedId, firstId)

  // Revocation blocks new submissions while keeping the workspace readable.
  await openSettings(selectedId)
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"trusted\"]') && dialog.textContent.includes('修订 2')"), 'trusted settings revision')
  await click('[data-directory-trust-action="revoked"]')
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"untrusted\"]') && dialog.textContent.includes('修订 3')"), 'revoked directory trust')
  await waitFor(text('已撤销信任'), 'revoke notice')
  await key('Escape', 27)
  await waitFor("!document.querySelector('dialog[open]')", 'closed revoked settings')
  await waitFor("document.querySelector('[data-directory-hint]')?.textContent.includes('待确认信任')", 'untrusted composer hint')
  await type('#task-draft', '未信任目录不能提交')
  assert.equal(await evaluate("document.querySelector('.workbench-composer button[type=submit]').disabled"), true, 'untrusted directory blocks submission')
  await openSettings(selectedId)
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"untrusted\"]')"), 'reopened untrusted settings')
  await click('[data-directory-trust-action="trusted"]')
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"trusted\"]') && dialog.textContent.includes('修订 4')"), 're-trusted directory')

  // A temporarily missing directory downgrades trust and recovers after the host sees it again.
  const movedA = fixture.selectedA + '-moved'
  renameSync(fixture.selectedA, movedA)
  await clickText('重新检测')
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"missing\"]') && dialog.textContent.includes('目录缺失')"), 'missing directory state')
  renameSync(movedA, fixture.selectedA)
  await clickText('重新检测')
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"trusted\"]')"), 'restored directory state')

  // Replacing the directory object at the same path invalidates trust; rebinding uses the shared flow.
  rmSync(fixture.selectedA, { recursive: true, force: true })
  mkdirSync(fixture.selectedA)
  await clickText('重新检测')
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"unavailable\"]') && dialog.textContent.includes('目录不可用')"), 'replaced directory state')
  fixture.pickDirectory(fixture.selectedB)
  await click('[data-directory-choose]')
  await waitFor("document.querySelector('dialog[open] [data-directory-grant]')?.textContent.includes('selected-b')", 'rebind grant selected')
  await waitFor(text('绑定后将撤销当前目录的写入授权'), 'rebind warning')
  fixture.loseBindReplyOnce()
  await click('[data-directory-bind]')
  await waitFor(dialogHas("dialog.textContent.includes('核对并重试')"), 'lost bind reply reconciliation')
  await clickText('核对并重试')
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"untrusted\"]') && dialog.textContent.includes('selected-b') && dialog.textContent.includes('修订 5')"), 'reconciled bind receipt')
  await click('[data-directory-trust-action="trusted"]')
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"trusted\"]') && dialog.textContent.includes('修订 6')"), 'rebound directory trusted')
  await key('Escape', 27)
  await waitFor("!document.querySelector('dialog[open]')", 'closed rebound settings')

  // Binding the same directory to another workspace exposes visible occupancy in both settings views.
  await openSettings(firstId)
  await waitFor("document.querySelector('dialog[open] [data-directory-choose]')", 'first workspace directory actions')
  fixture.pickDirectory(fixture.selectedB)
  await click('[data-directory-choose]')
  await waitFor("document.querySelector('dialog[open] [data-directory-grant]')?.textContent.includes('selected-b')", 'second workspace grant selected')
  await click('[data-directory-bind]')
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"untrusted\"]')"), 'second workspace bound')
  await click('[data-directory-trust-action="trusted"]')
  await waitFor(dialogHas("dialog.querySelector('[data-directory-trust=\"trusted\"]') && dialog.querySelector('[data-directory-occupancy]')?.textContent.includes('选定目录空间')"), 'occupancy visible for shared directory')
  await key('Escape', 27)
  await waitFor("!document.querySelector('dialog[open]')", 'closed shared directory settings')
  await openSettings(selectedId)
  await waitFor("document.querySelector('dialog[open] [data-directory-occupancy]')?.textContent.includes('验收用样例')", 'shared directory occupancy list')
  await key('Escape', 27)
  await waitFor("!document.querySelector('dialog[open]')", 'closed final directory settings')

  // Restore the renamed workspace selection expected by the restart smoke.
  const renamedId = await evaluate<string>("[...document.querySelectorAll('[data-workspace-id]')].find(item => item.textContent.trim() === '重启后保留的名称').dataset.workspaceId")
  await click(`[data-workspace-id="${renamedId}"]`)
  console.log('Mofang workbench directory selection, trust, revoke, missing, replacement, rebind and occupancy checked')
}

export async function checkWorkbench(window: BrowserWindow, fixture: ReturnType<typeof workbenchSmokeFixture>) {
  const ui = renderer(window)
  const { evaluate, waitFor, button, click, clickText, text, field, active, type, key, current, defaultId, ready } = ui
  const create = button('新建工作空间')

  await waitFor(text('本地数据库不可用'), 'database diagnostic')
  assert.equal(await evaluate(`!!${ready} || !!document.querySelector(${JSON.stringify(create)})`), false)
  await clickText('重试')
  await waitFor(text('正在初始化本机平台'), 'initialization status')
  await waitFor(text('工作空间加载失败'), 'workspace list diagnostic')
  assert.equal(await evaluate(text('这个空间还没有任务')), false)
  await clickText('重试')
  await waitFor(ready, 'workspace recovery')
  // Default landing is the project overview; enter the workspace view for space/task operations.
  await waitFor("document.querySelector('[data-workbench-overview]')", 'default project overview')
  await click(button('工作空间'))
  await waitFor("document.querySelector('[data-current-workspace]')", 'workspace view')
  const initialId = await defaultId()
  assert.equal(await current(), initialId)
  await waitFor(text('未检测到 Pi，未检测到 Magpie 网关'), 'offline Pi and Magpie status')

  await click(create)
  await waitFor(active(field), 'create name focus')
  await type(field, '   ')
  await key('Enter', 13)
  assert.equal(await evaluate("document.querySelector('dialog button[type=submit]').disabled"), true)
  await key('Escape', 27)
  await waitFor(active(create), 'create focus restoration')

  await click(create)
  await type(field, '资料整理与项目交付核对'.repeat(5) + '验收用样例')
  await evaluate(`(() => { const form = document.querySelector('dialog form'); form.requestSubmit(); form.requestSubmit() })()`)
  await waitFor(text('保存结果待确认'), 'lost reply recovery')
  assert.equal(await evaluate("document.querySelector('dialog input').value.length"), 60)
  await clickText('核对并重试')
  await waitFor(`${ready} && !document.querySelector('dialog[open]') && document.querySelectorAll('[data-workspace-id]').length === 2`, 'recovered create receipt')
  const firstId = await current()
  const first = `[data-workspace-id="${firstId}"]`
  assert.notEqual(firstId, initialId)
  await type('#task-draft', '第一个空间的草稿')

  await click(create)
  await type(field, '第二个空间')
  let releaseList = () => {}
  fixture.pauseListUntil(new Promise<void>(resolve => { releaseList = resolve }))
  await key('Enter', 13)
  await waitFor("document.querySelector('dialog[open]') === null && document.querySelectorAll('[data-workspace-id]').length === 3", 'second workspace')
  const secondId = await current()
  const second = `[data-workspace-id="${secondId}"]`
  await waitFor("document.querySelector('ul[aria-busy=true]')", 'pending workspace list')
  await click(first)
  await click(second)
  await click(first)
  assert.equal(await current(), firstId)
  releaseList()
  await waitFor("document.querySelector('ul[aria-busy=false]')", 'late workspace list')
  assert.equal(await current(), firstId)
  assert.equal(await evaluate("document.querySelector('#task-draft').value"), '第一个空间的草稿')

  await click(`${second} ~ button[aria-label$="更多操作"]`)
  await waitFor("document.querySelector('[role=menuitem]')", 'workspace menu')
  await evaluate("document.querySelector('[role=menuitem]').click()")
  await waitFor(active(field), 'rename name focus')
  await type(field, '重启后保留的名称')
  assert.equal(await evaluate(`(async () => (await window.desktop.renameWorkspace(
    { workspace_id: ${JSON.stringify(secondId)}, name: '另一次改名', expected_revision: 1 },
    { request_id: 'workbench-concurrent-rename', idempotency_key: 'workbench-concurrent-rename' }
  )).ok)()`), true)
  await key('Enter', 13)
  await waitFor(text('工作空间名称已更新'), 'revision conflict')
  await clickText('刷新空间')
  await waitFor(text('当前名称 另一次改名'), 'latest revision')
  assert.equal(await evaluate("document.querySelector('dialog input').value"), '重启后保留的名称')
  await clickText('保存')
  await waitFor(`!document.querySelector('dialog[open]') && document.querySelector('${second}').textContent.trim() === '重启后保留的名称'`, 'saved rename')
  assert.equal(await current(), firstId)
  await click(second)
  assert.equal(await evaluate("document.querySelector('#task-draft').value"), '')
  await checkDirectoryWorkflow(ui, fixture, firstId)
  await checkLayouts(window, ui)
  await checkWorkspaceArchive(window, ui)
  await checkAdminWorkflow(ui)
  // Role switches land on the overview; return to the workspace the restart smoke expects.
  await click(button('工作空间'))
  await waitFor("document.querySelector('[data-current-workspace]')", 'workspace view after admin checks')
  await click(`[data-workspace-id="${secondId}"]`)
  await waitFor(`document.querySelector('[data-current-workspace]')?.dataset.currentWorkspace === ${JSON.stringify(secondId)}`, 'restored selected workspace')
  console.log('Mofang workbench workspace recovery, drafts, revision conflict and keyboard checked')
}

export async function checkWorkbenchRestart(window: BrowserWindow, selectedId: string) {
  const { evaluate, waitFor, click, button, text, key, current, defaultId, ready } = renderer(window)
  await waitFor(ready, 'restarted workbench')
  // 默认落地项目总览；总导航的「工作台」与「工作空间」分别切换两个独立视图。
  await waitFor("document.querySelector('[data-workbench-overview]') && document.querySelector('[aria-label=\"工作台\"][aria-current=\"page\"]')", 'default overview landing')
  await click(button('工作空间'))
  await waitFor("document.querySelector('[data-current-workspace]')", 'workspace view')
  assert.equal(await current(), selectedId)
  assert.equal(await evaluate("document.querySelector('[data-current-workspace]').textContent"), '重启后保留的名称')
  await evaluate("localStorage.setItem('mofang:last-workspace', 'inaccessible-workspace')")
  const { webContents } = window
  const reloaded = new Promise<void>(resolve => webContents.once('did-finish-load', () => resolve()))
  webContents.reload()
  await reloaded
  await waitFor(ready, 'workbench after stale workspace selection')
  await click(button('工作空间'))
  await waitFor("document.querySelector('[data-current-workspace]')", 'workspace view after stale selection')
  assert.equal(await current(), await defaultId())
  assert.equal(await evaluate("localStorage.getItem('mofang:last-workspace')"), await current())
  const task = '[data-task-id][title="合成交付冒烟"]'
  await waitFor(text('未检测到 Pi，未检测到 Magpie 网关'), 'missing Pi and Magpie')

  // 回到项目总览：KPI、标签页、模块卡与右栏项目概况就位；筛选条件在打开任务和返回后保留。
  await click(button('工作台'))
  await waitFor("document.querySelector('[data-workbench-overview]') && document.querySelectorAll('[data-kpi]').length === 4", 'project overview and KPI row')
  await waitFor("document.querySelector('[data-project-summary]') && document.querySelector('[data-task-filter-trigger]')", 'project summary panel and filter trigger')
  await click('[data-overview-tab="delivered"]')
  await waitFor("document.querySelector('[data-overview-tab=\"delivered\"]')?.getAttribute('aria-selected') === 'true'", 'delivered overview tab')
  await click('[data-overview-tab="all"]')
  await click('[data-task-filter-trigger]')
  await waitFor("document.querySelector('[data-filter-status]')", 'filter popover')
  await evaluate(`(() => {
    const select = document.querySelector('[data-filter-status]')
    select.value = 'delivered'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await waitFor("document.querySelector('[data-filter-chip=\"status\"]')", 'status filter chip')
  await key('Escape', 27)
  await waitFor("!document.querySelector('[data-filter-status]')", 'filter popover closed')
  await click(task)
  await waitFor(`document.querySelector('[data-open-task]') && !!document.querySelector('[data-filter-chip="status"]')`, 'task opened with filter chip preserved')
  await click(button('工作台'))
  await waitFor(`document.querySelector('[data-workbench-overview]') && !!document.querySelector('[data-filter-chip="status"]')`, 'return to overview keeps filter chip')
  await click('[data-filter-chip="status"]')
  await waitFor("!document.querySelector('[data-filter-chip=\"status\"]')", 'clearing chip restores unfiltered list')

  await click(task)
  await waitFor(`!!document.querySelector('[data-open-task] [data-turn-status="delivered"]')`, 'stored delivery without Pi')
  // 离线时的交付证据有两处：对话里的 Markdown 文档卡片，以及右侧详情里的产物摘要（位于折叠的交付物内，仍在 DOM 中）。
  await waitFor(`!!document.querySelector('${button('在右侧查看 result.md 全文')}') && !!document.querySelector('[data-artifact-sha]')`, 'offline history and delivery evidence')
  // 回答以核验后的 Markdown 文档卡片呈现，点击后在右栏打开全文。
  await click(button('在右侧查看 result.md 全文'))
  await waitFor(`(() => {
    const viewer = document.querySelector('[aria-labelledby="document-title"]')
    if (!viewer) return false
    const content = viewer.textContent ?? ''
    return content.includes('Mofang 成果 🧪') && content.includes('Markdown 文档') && content.includes('已核验') &&
      !!viewer.querySelector('[data-preview-kind="markdown"]')
  })()`, 'offline result preview')
  console.log('Mofang workbench restored workspace, default fallback and verified offline preview after restart')
}
