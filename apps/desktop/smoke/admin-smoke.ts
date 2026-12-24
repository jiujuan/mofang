// Admin and archive desktop smoke: role switching, admin section navigation, agent draft/publish, and the
// workspace archive / restore lifecycle driven through the real Electron window.
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import type { renderer } from './workbench-smoke.js'

type Ui = ReturnType<typeof renderer>

const roleTrigger = 'button[aria-label^="切换角色"]'
const adminEntry = '[aria-label="管理"]'
const publishName = '验收发布 Agent'

async function switchRole(ui: Ui, from: string, to: string) {
  const { evaluate, waitFor, click, clickText } = ui
  assert.equal(
    await evaluate(`document.querySelector(${JSON.stringify(roleTrigger)})?.getAttribute('aria-label') === ${JSON.stringify(`切换角色（当前：${from}）`)}`),
    true, `expected active role ${from}`,
  )
  await click(roleTrigger)
  await waitFor(`!!document.querySelector('[data-role-option="${to}"]')`, 'role menu option ' + to)
  await evaluate(`document.querySelector('[data-role-option="${to}"]').click()`)
  await waitFor(`(() => {
    const dialog = document.querySelector('dialog[open]')
    return !!dialog && dialog.textContent.includes('切换角色') && dialog.textContent.includes(${JSON.stringify(to)})
  })()`, 'role switch confirmation dialog')
  await clickText(`切换到 ${to}`)
  await waitFor(
    `document.querySelector(${JSON.stringify(roleTrigger)})?.getAttribute('aria-label') === ${JSON.stringify(`切换角色（当前：${to}）`)} && !document.querySelector('dialog[open]')`,
    'switched role to ' + to, 300,
  )
}

async function checkAgentPublish(ui: Ui) {
  const { evaluate, waitFor, click } = ui
  const field = (name: string) => `[data-agent-field="${name}"]`
  await waitFor("document.querySelectorAll('[data-agent-row]').length === 2", 'built-in agent list')
  await click('[data-agent-new]')
  await waitFor("!!document.querySelector('[data-agent-editor]') && !!document.querySelector('[data-agent-publish-checklist]')", 'new agent editor')

  // An empty draft cannot publish: the checklist reports missing fields and keeps focus on the first one.
  await click('[data-agent-publish]')
  await waitFor("document.querySelector('[data-agent-error]')?.textContent.includes('请填写 Agent 名称')", 'empty agent validation')
  assert.equal(await evaluate("!!document.querySelector('[data-publish-dialog]')"), false, 'invalid agent must not open the publish dialog')
  assert.equal(await evaluate(`document.activeElement === document.querySelector('${field('name')}')`), true, 'validation focuses the name field')

  await ui.type(field('name'), publishName)
  await ui.type(field('responsibility'), '整理试点任务交付并核对结果')
  await ui.type(field('instructions'), '你是验收用 Agent，按交付清单输出结果并说明依据。')
  await waitFor(`(() => {
    const select = document.querySelector('${field('model-policy')}')
    return !!select && [...select.options].some(option => option.value !== '' && !option.disabled)
  })()`, 'model policy options', 300)
  const policy = await evaluate<string>(`(() => {
    const select = document.querySelector('${field('model-policy')}')
    const option = [...select.options].find(item => item.value !== '' && !item.disabled)
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
    setter.call(select, option.value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
    return option.value
  })()`)
  assert.ok(policy.length > 0, 'model policy selection')
  await waitFor("document.querySelector('[data-agent-publish-checklist]')?.textContent.includes('可发布')", 'publish checklist ready')

  await click('[data-agent-save-draft]')
  await waitFor("document.querySelector('[data-agent-draft-saved]')?.textContent.includes('草稿已保存')", 'agent draft saved', 300)
  await click('[data-agent-publish]')
  await waitFor(`(() => {
    const dialog = document.querySelector('[data-publish-dialog]')
    return !!dialog && dialog.textContent.includes(${JSON.stringify(publishName)}) && dialog.textContent.includes('v1')
  })()`, 'publish dialog')
  await click('[data-publish-confirm]')
  await waitFor(`document.querySelector('[data-agent-publish-success]')?.textContent.includes('v1')`, 'agent published', 400)
  await click('[data-agent-back-to-list]')
  await waitFor("!!document.querySelector('[data-agents-page]') && document.querySelectorAll('[data-agent-row]').length === 3", 'agent list after publish', 300)
  const publishedRow = await evaluate<string>(`(() => {
    const row = [...document.querySelectorAll('[data-agent-row]')].find(item => item.textContent.includes(${JSON.stringify(publishName)}))
    return row?.textContent ?? ''
  })()`)
  assert.ok(publishedRow.includes('v1'), 'published agent row shows its version: ' + publishedRow)
}

export async function checkAdminWorkflow(ui: Ui) {
  const { evaluate, waitFor, click, clickText } = ui
  await waitFor("!!document.querySelector('[data-current-workspace]')", 'workspace view before admin checks')
  assert.equal(await evaluate(`!!document.querySelector(${JSON.stringify(adminEntry)})`), false, 'Member hides the admin entry')

  await switchRole(ui, 'Member', 'Admin')
  await waitFor("!!document.querySelector('[data-workbench-unavailable]') && document.querySelector('[data-active-role-chip]')?.textContent.includes('Admin')", 'Admin lands on the workbench guard')
  assert.equal(await evaluate(`!!document.querySelector(${JSON.stringify(adminEntry)})`), true, 'Admin shows the admin entry')

  await click(adminEntry)
  await waitFor("document.querySelector('[data-admin-current]')?.textContent === 'Agent 中心' && !!document.querySelector('[data-agents-page]')", 'admin shell landing')
  assert.equal(await evaluate("document.querySelector('[data-sidebar-active-role]')?.textContent"), 'Admin')
  assert.deepEqual(
    await evaluate(`[...document.querySelectorAll('[data-admin-section]')].map(item => item.textContent.trim())`),
    ['Agent 中心', '能力与运行环境', '授权与审批', '诊断与审计', '角色与权限'],
  )

  await click('[data-admin-section="runtime"]')
  await waitFor("document.querySelector('[data-admin-current]')?.textContent === '能力与运行环境' && !!document.querySelector('[data-runtime-page]')", 'runtime section')
  await waitFor("!document.querySelector('[data-runtime-loading]')", 'runtime overview settled', 300)
  assert.equal(await evaluate("!document.querySelector('[data-runtime-error]') && !document.querySelector('[data-runtime-forbidden]')"), true, 'runtime overview readable for Admin')

  await click('[data-admin-section="approvals"]')
  await waitFor("document.querySelector('[data-admin-current]')?.textContent === '授权与审批' && !!document.querySelector('[data-approvals-page]')", 'approvals section')
  await waitFor("!!document.querySelector('[data-approval-empty]') || !!document.querySelector('[data-approval-row]')", 'approvals loaded', 300)

  await click('[data-admin-section="audit"]')
  await waitFor("document.querySelector('[data-admin-current]')?.textContent === '诊断与审计' && !!document.querySelector('[data-audit-page]')", 'audit section')
  await waitFor("!!document.querySelector('[data-audit-empty]') || !!document.querySelector('[data-audit-row]')", 'audit loaded', 300)

  await click('[data-admin-section="roles"]')
  await waitFor("document.querySelector('[data-admin-current]')?.textContent === '角色与权限' && !!document.querySelector('[data-roles-permissions]')", 'roles section')
  assert.deepEqual(
    await evaluate(`[...document.querySelectorAll('[data-held-role]')].map(item => item.getAttribute('data-held-role'))`),
    ['Admin', 'Builder', 'Member', 'Approver'],
  )
  assert.equal(await evaluate("!!document.querySelector('[data-capability=\"agents.manage\"]')"), true, 'Admin capability list includes agents.manage')

  await click('[data-admin-section="agents"]')
  await waitFor("document.querySelector('[data-admin-current]')?.textContent === 'Agent 中心' && !!document.querySelector('[data-agents-page]')", 'agents section')
  await checkAgentPublish(ui)

  // Admin on the agents page switching to Approver loses agents.manage and lands on the workbench guard with a notice.
  await switchRole(ui, 'Admin', 'Approver')
  await waitFor(`!!document.querySelector('[data-workbench-unavailable]') &&
    document.querySelector('[data-shell-notice]')?.textContent.includes('当前角色无权访问该管理页')`, 'Approver loses admin page with notice', 300)
  assert.equal(await evaluate("document.querySelectorAll('[data-admin-section]').length"), 0, 'Approver left the admin shell')

  await click(adminEntry)
  await waitFor("document.querySelector('[data-admin-current]')?.textContent === '授权与审批' && !!document.querySelector('[data-approvals-page]')", 'Approver admin landing')
  assert.deepEqual(
    await evaluate(`[...document.querySelectorAll('[data-admin-section]')].map(item => item.textContent.trim())`),
    ['授权与审批'],
  )

  await switchRole(ui, 'Approver', 'Member')
  await waitFor(`!!document.querySelector('[data-workbench-overview]') &&
    !document.querySelector(${JSON.stringify(adminEntry)}) &&
    document.querySelector('[data-shell-notice]')?.textContent.includes('当前角色无权访问该管理页')`, 'Member returns to the overview with notice', 300)
  await clickText('关闭')
  await waitFor("!document.querySelector('[data-shell-notice]')", 'dismissed shell notice')
  console.log('Mofang admin navigation, role switching and agent draft publish checked')
}

export async function checkWorkspaceArchive(window: BrowserWindow, ui: Ui) {
  const { evaluate, waitFor, button, click, clickText, text, key } = ui
  const archiveName = '待归档验收空间'
  // Layout checks leave the window at the minimum size; the archive flow runs at the regular workbench size again.
  window.setContentSize(1152, 760)
  await waitFor("innerWidth > 800 && !!document.querySelector('[aria-label=\"新建工作空间\"]')", 'regular workbench width', 300)
  await click(button('新建工作空间'))
  await waitFor(ui.active(ui.field), 'archive workspace name focus')
  await ui.type(ui.field, archiveName)
  await key('Enter', 13)
  await waitFor(
    `!document.querySelector('dialog[open]') && document.querySelector('[data-current-workspace]')?.textContent === ${JSON.stringify(archiveName)}`,
    'archive workspace selected',
  )
  const id = await ui.current()

  await click(`[data-workspace-id="${id}"] ~ button[aria-label$="更多操作"]`)
  await waitFor("document.querySelectorAll('[role=menuitem]').length > 0", 'archive workspace menu')
  await evaluate("[...document.querySelectorAll('[role=menuitem]')].filter(item => item.textContent.includes('归档')).at(-1).click()")
  await waitFor(`(() => {
    const dialog = document.querySelector('dialog[open]')
    return !!dialog && dialog.textContent.includes('归档工作空间') && dialog.textContent.includes(${JSON.stringify(`归档「${archiveName}」`)})
  })()`, 'archive confirmation dialog')
  await clickText('确认归档')
  await waitFor("!document.querySelector('dialog[open]')", 'archive dialog closed')
  await waitFor(
    `!!document.querySelector('section[aria-label="已归档工作空间"]') && document.querySelector('[data-archived-count]')?.textContent === '1'`,
    'archived workspace group', 300,
  )
  const collapsed = await evaluate(`({
    expanded: document.querySelector('section[aria-label="已归档工作空间"] button[aria-controls="archived-workspace-list"]')?.getAttribute('aria-expanded'),
    listed: !!document.querySelector('#archived-workspace-list'),
    inActive: !!document.querySelector('ul#workspace-list [data-workspace-id="${id}"]'),
  })`)
  assert.deepEqual(collapsed, { expanded: 'false', listed: false, inActive: false })

  await evaluate(`document.querySelector('section[aria-label="已归档工作空间"] button[aria-controls="archived-workspace-list"]').click()`)
  await waitFor(`!!document.querySelector('#archived-workspace-list [data-workspace-id="${id}"][data-workspace-archived="true"]')`, 'archived workspace row')
  assert.equal(await evaluate(`!!document.querySelector('button[aria-label="在 ${archiveName} 新建任务"]')`), false, 'archived workspace hides the new-task entry')

  await click(`#archived-workspace-list [data-workspace-id="${id}"]`)
  await waitFor(`document.querySelector('[data-current-workspace]')?.dataset.currentWorkspace === ${JSON.stringify(id)}`, 'archived workspace selected')
  await waitFor("!!document.querySelector('[data-archived-hint]') && document.querySelector('[data-archived-hint]').textContent.includes('归档后不能新建任务')", 'archived workspace hint')
  await ui.type('#task-draft', '归档空间不能提交任务')
  assert.equal(await evaluate("document.querySelector('.workbench-composer button[type=submit]').disabled"), true, 'archived workspace blocks submission')
  assert.equal(await evaluate("document.querySelector('#task-draft-hint')?.textContent.includes('工作空间已归档，不能新建任务')"), true, 'archived composer hint')
  assert.equal(await evaluate(`!!document.querySelector('button[aria-label="在 ${archiveName} 新建任务"]')`), false, 'archived workspace selection hides the new-task entry')

  await click(`#archived-workspace-list [data-workspace-id="${id}"] ~ button[aria-label$="更多操作"]`)
  await waitFor("document.querySelectorAll('[role=menuitem]').length > 0", 'restore workspace menu')
  await evaluate("[...document.querySelectorAll('[role=menuitem]')].filter(item => item.textContent.includes('恢复')).at(-1).click()")
  await waitFor(`(() => {
    const dialog = document.querySelector('dialog[open]')
    return !!dialog && dialog.textContent.includes('恢复工作空间') && dialog.textContent.includes(${JSON.stringify(`恢复「${archiveName}」`)})
  })()`, 'restore confirmation dialog')
  await clickText('确认恢复')
  await waitFor(
    `!document.querySelector('dialog[open]') && !document.querySelector('section[aria-label="已归档工作空间"]') &&
      !!document.querySelector('ul#workspace-list [data-workspace-id="${id}"]')`,
    'workspace restored to the active list', 300,
  )
  await waitFor("!document.querySelector('[data-archived-hint]')", 'archived hint cleared')
  assert.equal(await evaluate("document.querySelector('#task-draft-hint')?.textContent.includes('工作空间已归档') ?? false"), false, 'composer unblocked after restore')
  // The restore dialog's confirmation text proves the archived entry is usable again.
  await waitFor(text('能为你提供什么帮助？'), 'restored workspace canvas')
  console.log('Mofang workspace archive, archived group and restore checked')
}
