// Real Chromium acceptance for the local Web entry: directory picker cancel, select, create, bind and trust.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { once } from 'node:events'
import { startWebServer } from './dist/server/index.js'

const requireElectron = createRequire(new URL('../desktop/package.json', import.meta.url))
const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const electron = requireElectron('electron')
const rendererRoot = fileURLToPath(new URL('./dist/renderer/', import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'mofang-web-smoke-'))
const approved = join(root, 'approved')
const customer = join(approved, 'projects', 'customer')
await mkdir(customer, { recursive: true })

const electronMain = join(root, 'main.cjs')
await writeFile(electronMain, `
const { app, BrowserWindow } = require('electron')
const wait = async (probe, label) => {
  for (let i = 0; i < 100; i += 1) {
    const value = await window.webContents.executeJavaScript(probe)
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out waiting for ' + label)
}
const click = selector => window.webContents.executeJavaScript(
  "(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); if (!el) throw new Error('Missing ' + " + JSON.stringify(selector) + "); el.click(); return true })()")
let window
app.whenReady().then(async () => {
  try {
    window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } })
    await window.loadURL(process.env.MOFANG_WEB_SMOKE_URL)
    await wait("Boolean(document.querySelector('[aria-label=\\"新建工作空间\\"]'))", 'workbench')
    await click('[aria-label="新建工作空间"]')
    await wait("Boolean(document.querySelector('[data-directory-mode=\\"selected\\"]'))", 'workspace editor')
    await window.webContents.executeJavaScript("(() => { const input = document.querySelector('form input'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(input, 'Web 验收空间'); input.dispatchEvent(new Event('input', { bubbles: true })); return true })()")
    await click('[data-directory-mode="selected"]')
    await wait("Boolean(document.querySelector('[data-web-directory-dialog]'))", 'directory dialog')
    const rootLocation = await wait("document.querySelector('[data-directory-location]')?.textContent", 'root location')
    if (!rootLocation.includes('已批准的根目录')) throw new Error('Unexpected root location: ' + rootLocation)
    await click('[data-directory-cancel]')
    await wait("!document.querySelector('[data-web-directory-dialog]')", 'cancel dialog')
    const beforeGrant = await window.webContents.executeJavaScript("Boolean(document.querySelector('[data-directory-grant]'))")
    if (beforeGrant) throw new Error('Cancel unexpectedly issued a directory grant')
    await click('[data-directory-mode="selected"]')
    await wait("Boolean(document.querySelector('[data-web-directory-dialog]'))", 'directory dialog reopen')
    await wait("Boolean(document.querySelector('[data-directory-entry]'))", 'approved root entry')
    for (const expected of ['approved', 'projects', 'customer']) {
      await click('[data-directory-entry]')
      await wait("document.querySelector('[data-directory-location]')?.textContent === " + JSON.stringify(expected), expected + ' location')
      if (expected !== 'customer') await wait("Boolean(document.querySelector('[data-directory-entry]'))", expected + ' entry')
    }
    await click('[data-directory-select]')
    await wait("!document.querySelector('[data-web-directory-dialog]')", 'dialog close')
    const grant = await wait("document.querySelector('[data-directory-grant]')?.textContent", 'directory grant')
    if (!grant.includes('customer')) throw new Error('Grant did not name customer: ' + grant)
    await click('dialog.workspace-editor form button[type="submit"]')
    await wait("document.body.textContent.includes('确认目录信任')", 'trust confirmation')
    await click('[data-directory-trust-action="trusted"]')
    await wait("document.querySelector('#workspace-list')?.textContent.includes('Web 验收空间')", 'created workspace')
    const html = await window.webContents.executeJavaScript('document.body.innerHTML')
    if (html.includes('mofang-web-smoke-')) throw new Error('Host path leaked into rendered page')
    console.log('WEB_SMOKE_OK')
    app.exit(0)
  } catch (error) {
    const body = await window?.webContents.executeJavaScript('document.body.innerText').catch(() => '')
    console.error('BODY:', body)
    console.error(error && error.stack ? error.stack : String(error))
    app.exit(1)
  }
})
`)

const server = await startWebServer({ dataRoot: join(root, 'data'), staticRoot: rendererRoot, browseRoots: [approved], port: 0 })
try {
  const env = { ...process.env, MOFANG_WEB_SMOKE_URL: server.url }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, [electronMain], { stdio: ['ignore', 'pipe', 'pipe'], env, timeout: 45000 })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const [code] = await once(child, 'exit')
  process.stdout.write(output)
  assert.equal(code, 0, 'Chromium Web smoke failed')
  assert.match(output, /WEB_SMOKE_OK/)
  const db = new Database(join(root, 'data', 'mofang.sqlite'), { readonly: true })
  try {
    const selected = db.prepare(`SELECT w.name, v.display_name, a.trust_state
      FROM workspaces w
      JOIN workspace_directories d ON d.workspace_id = w.id
      JOIN workspace_directory_versions v ON v.id = d.current_directory_version_id
      JOIN workspace_directory_authorizations a ON a.directory_version_id = v.id
      WHERE w.name = 'Web 验收空间'`).get()
    assert.deepEqual(selected, { name: 'Web 验收空间', display_name: 'customer', trust_state: 'trusted' })
  } finally {
    db.close()
  }
  process.stdout.write('Local Web smoke passed: picker cancel, approved-root walk, select, create, bind and trust\n')
} finally {
  await server.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
