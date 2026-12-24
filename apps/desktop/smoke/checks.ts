// Smoke checks for the trusted desktop bridge, catalog, task lifecycle, Host reconnect and untrusted windows.
import { BrowserWindow } from 'electron'
import { join } from 'node:path'
import { desktopFileOperations, desktopOperations } from '../src/bridge/public-api.js'

async function checkCatalogBridge(window: BrowserWindow) {
  const evidence = await window.webContents.executeJavaScript(`(async () => {
    const api = window.desktop
    const listed = await api.listAgents({})
    const pi = listed.ok ? listed.data.items.find(item => item.agent_id === 'pi') : undefined
    const codex = listed.ok ? listed.data.items.find(item => item.agent_id === 'codex') : undefined
    if (!listed.ok || listed.data.items.length !== 2 || pi?.label !== 'Pi' || codex?.label !== 'Codex') return null
    const input = { agent_id: pi.agent_id, refresh: true }
    const [first, second, forged] = await Promise.all([
      api.getAgentRunSummary(input), api.getAgentRunSummary(input), api.getAgentRunSummary({ ...input, route: 'auto/flash' }),
    ])
    if (!first.ok || !second.ok || forged.ok || forged.error.code !== 'MALFORMED_REQUEST' ||
        JSON.stringify(first.data) !== JSON.stringify(second.data)) return null
    const summary = first.data
    if (summary.agent_version_id !== pi.agent_version_id || summary.runtime !== 'pi' ||
        summary.required_deliveries[0]?.name !== 'result.md' ||
        JSON.stringify(summary.capabilities.allowed_tools) !== JSON.stringify(['fs.read', 'fs.write']) ||
        summary.capabilities.approval_mode !== 'required' || !summary.environment || !summary.providers) return null
    const allowed = ['deepseek/deepseek-flash', 'deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4-pro',
      'deepseek/deepseek-v4-pro[1M]', 'agnes-cn/agnes-2.5-flash', 'agnes-cn/agnes-3.0-flash', 'agnes/agnes-3.0-flash']
    if (summary.model_candidates.some(entry => !allowed.includes(entry.selection.route))) return null
    return JSON.stringify({
      environment: summary.environment,
      models: summary.model_candidates.map(entry => ({ route: entry.selection.route, access: entry.access })),
    })
  })()`)
  if (typeof evidence !== 'string') throw new Error('Desktop Pi catalog IPC smoke failed')
  console.log('Mofang Pi catalog ' + evidence)
}

async function checkHostReconnect(window: BrowserWindow) {
  const restored = await window.webContents.executeJavaScript(`(async () => {
    const lookup = await window.desktop.lookupRequest({ operation: 'workspaces.create', idempotency_key: 'smoke-workspace' })
    const list = await window.desktop.listWorkspaces({})
    return lookup.ok && list.ok && list.data.items.length === 2 &&
      lookup.data.resource?.workspace_id === list.data.items[1].workspace_id && list.data.items[1].revision === 2
  })()`)
  if (!restored) throw new Error('Desktop smoke Host reconnect failed')
}

async function checkWorkerReconnect(window: BrowserWindow) {
  const restored = await window.webContents.executeJavaScript(`(async () => {
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      const status = await window.desktop.getStatus()
      if (status.ok && status.data.initialized && status.data.worker === 'ready') {
        const lookup = await window.desktop.lookupRequest({ operation: 'workspaces.create', idempotency_key: 'smoke-workspace' })
        const list = await window.desktop.listWorkspaces({})
        if (lookup.ok && list.ok && list.data.items.length === 2 &&
            lookup.data.resource?.workspace_id === list.data.items[1].workspace_id &&
            list.data.items[1].revision === 2) return true
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return false
  })()`)
  if (!restored) throw new Error('Desktop smoke Worker reconnect failed')
}

async function checkTaskBridge(window: BrowserWindow, acceptNew: boolean): Promise<string> {
  const result: unknown = await window.webContents.executeJavaScript(`(async () => {
    const api = window.desktop
    const spaces = await api.listWorkspaces({})
    const agents = await api.listAgents({})
    if (!spaces.ok || !agents.ok) return null
    const workspace = spaces.data.items[1]?.workspace_id
    const agent = agents.data.items.find(item => item.agent_id === 'pi') ?? agents.data.items[0]
    if (!workspace || !agent) return null
    const goal = '验证任务受理和排队取消'
    const lookup = () => api.lookupRequest({ operation: 'tasks.submit', idempotency_key: 'smoke-task' })
    const submit = (version, binding, attempt) => api.submitTask({ workspace_id: workspace, agent_id: agent.agent_id,
      expected_agent_version_id: version, model_binding_id: binding, goal, input_refs: [] },
    { request_id: attempt, idempotency_key: 'smoke-task' })
    const prior = await lookup()
    if (!prior.ok) return null

    let taskId = prior.data.resource?.task_id
    if (!taskId && ${acceptNew}) {
      const summary = await api.getAgentRunSummary({ agent_id: agent.agent_id })
      if (!summary.ok) return null
      const model = summary.data.model_candidates.find(model => model.access.state === 'available')
      if (model) {
        const accepted = await submit(summary.data.agent_version_id, model.model_binding_id, 'smoke-task-submit')
        if (accepted.ok) {
          const receipt = accepted.data
          taskId = receipt.task_id
          if (receipt.execution_state !== 'Queued' || receipt.event_cursor.sequence !== 1 || !receipt.diagnostic_id ||
              receipt.delivery_items[0]?.key !== 'result' || !receipt.delivery_items[0].required) return null
          const cancelled = await api.cancelTask({ task_id: taskId, execution_id: receipt.execution_id,
            expected_revision: receipt.revision },
            { request_id: 'smoke-task-cancel', idempotency_key: 'smoke-task-cancel' })
          if (!cancelled.ok || cancelled.data.execution_id !== receipt.execution_id || !cancelled.data.confirmed_stopped) return null
        } else if (accepted.error.code !== 'MODEL_ACCESS_RESTRICTED') return null
      }
    }

    const listed = await api.listTasks({ workspace_id: workspace })
    if (!listed.ok) return null
    if (!taskId) {
      const rejected = await submit(agent.agent_version_id, 'missing-binding', 'smoke-task-rejected')
      const missing = await api.getTask({ task_id: 'missing-task' })
      const cannotCancel = await api.cancelTask({ task_id: 'missing-task', execution_id: 'missing-execution',
        expected_revision: 1 },
        { request_id: 'smoke-task-missing', idempotency_key: 'smoke-task-missing' })
      const absent = await lookup()
      return !listed.data.items.length && !rejected.ok && rejected.error.code === 'INVALID_MODEL_BINDING' &&
        !missing.ok && missing.error.code === 'RESOURCE_NOT_FOUND' && !cannotCancel.ok &&
        cannotCancel.error.code === 'RESOURCE_NOT_FOUND' && absent.ok && absent.data.status === 'not_found' ? '' : null
    }

    const stored = await api.getTask({ task_id: taskId })
    if (!stored.ok || listed.data.items.length !== 1 || stored.data.task_id !== taskId ||
        stored.data.workspace_id !== workspace || stored.data.execution_state !== 'Cancelled' ||
        stored.data.revision !== 2 || stored.data.event_cursor.sequence !== 2 || stored.data.selected_model?.actual_route !== null) return null
    const receipt = await lookup()
    const cancelReceipt = await api.lookupRequest({ operation: 'tasks.cancel', idempotency_key: 'smoke-task-cancel' })
    const replay = await submit(stored.data.agent_version_id, stored.data.selected_model.model_binding_id, 'smoke-task-replay')
    const eventPage = await api.listSessionEvents({ session_id: stored.data.session_id })
    const missingCursor = await api.listSessionEvents({ session_id: stored.data.session_id, after_event_id: 'expired-cursor' })
    const inspected = await api.inspectTask({ task_id: taskId })
    const deliveries = await api.listDeliveries({ task_id: taskId })
    const unavailable = await api.previewArtifact({ artifact_id: 'missing-artifact' })
    const row = listed.data.items[0]
    return receipt.ok && receipt.data.resource?.task_id === taskId && cancelReceipt.ok &&
      cancelReceipt.data.resource?.task_id === taskId && replay.ok && replay.request_id === 'smoke-task-replay' &&
      replay.data.task_id === taskId && replay.data.session_id === stored.data.session_id &&
      replay.data.execution_id === stored.data.execution_id && replay.data.revision === row.revision &&
      eventPage.ok && eventPage.data.frames.length === 2 &&
      eventPage.data.high_watermark.event_id === stored.data.event_cursor.event_id &&
      missingCursor.ok && missingCursor.data.frames[0]?.kind === 'gap' &&
      inspected.ok && inspected.data.execution_state === 'Cancelled' &&
      deliveries.ok && deliveries.data.execution_id === stored.data.execution_id &&
      deliveries.data.items[0]?.artifacts.length === 0 && !unavailable.ok && unavailable.error.code === 'RESOURCE_NOT_FOUND' &&
      row.task_id === taskId && row.execution_state === 'Cancelled' ? taskId : null
  })()`)
  if (typeof result !== 'string') throw new Error('Desktop task IPC smoke failed')
  return result
}

// Minimal schema-valid inputs let each exposed method reach the main-process frame check.
const untrustedInputs: Record<string, unknown> = {
  switchRole: { role: 'Member', expected_revision: 1 },
  getApproval: { approval_id: 'other' },
  decideApproval: { approval_id: 'other', decision: 'reject', expected_revision: 1, arguments_hash: '0'.repeat(64) },
  getAgentRunSummary: { agent_id: 'pi' },
  submitTask: { workspace_id: 'other', agent_id: 'pi', expected_agent_version_id: 'other', goal: '越权任务', input_refs: [] },
  continueTask: { task_id: 'other', session_id: 'other', expected_turn_id: 'other', message: '越权续聊', input_refs: [] },
  retryTask: { task_id: 'other', turn_id: 'other', execution_id: 'other', expected_revision: 1 },
  listTasks: { workspace_id: 'other' },
  getTask: { task_id: 'other' },
  cancelTask: { task_id: 'other', execution_id: 'other', expected_revision: 1 },
  inspectTask: { task_id: 'other' },
  listSessionEvents: { session_id: 'other' },
  listSessionMessages: { session_id: 'other' },
  taskTimeline: { task_id: 'other' },
  taskContext: { task_id: 'other' },
  runtimeDiagnostics: { diagnostic_id: 'other' },
  listDeliveries: { task_id: 'other' },
  retryDelivery: { execution_id: 'other', item_id: 'other', failed_attempt_id: 'other' },
  artifactProvenance: { artifact_id: 'other' },
  createWorkspace: { name: '越权空间' },
  renameWorkspace: { workspace_id: 'other', expected_revision: 1, name: '越权改名' },
  archiveWorkspace: { workspace_id: 'other', expected_revision: 1 },
  restoreWorkspace: { workspace_id: 'other', expected_revision: 1 },
  bindDirectory: { workspace_id: 'other', expected_revision: 0, grant_id: 'other' },
  trustDirectory: { workspace_id: 'other', expected_revision: 1, decision: 'trusted' },
  setIsolationPolicy: { workspace_id: 'other', expected_revision: 1, isolation_policy: 'parallel' },
  directoryStatus: { workspace_id: 'other' },
  workspaceChanges: { execution_id: 'other' },
  previewWorkspaceChanges: { changeset_id: 'other', expected_revision: 1 },
  resolveWorkspaceChanges: { changeset_id: 'other', expected_revision: 1, resolution: 'discard' },
  closeWorkspaceChangesRecovery: { changeset_id: 'other', operation_id: 'other', expected_revision: 1 },
  uploadInputs: { workspace_id: 'other', files: [{ name: 'a.txt', content_base64: 'aGk=' }] },
  lookupRequest: { idempotency_key: 'other', operation: 'workspaces.create' },
  getAgent: { agent_id: 'other' },
  listAgentVersions: { agent_id: 'other' },
  saveDraft: {
    name: '', responsibility: '', instructions: '', profile_version_id: null, model_policy_version_id: null,
    delivery_spec: [], expected_revision: 0,
  },
  discardDraft: { draft_id: 'other', expected_revision: 1 },
  publishAgent: { draft_id: 'other', expected_revision: 1 },
  disableAgent: { agent_id: 'other', expected_revision: 1 },
  enableAgent: { agent_id: 'other', expected_revision: 1 },
  runtimeOptions: {},
  saveRuntimeProfile: {
    runtime: 'pi', approval_mode: 'none', allowed_tools: [], network: 'gateway_only', execution_timeout_ms: 300_000,
  },
}

function untrustedCalls() {
  const metadata = { request_id: 'untrusted-request', idempotency_key: 'untrusted-key' }
  return [
    ...Object.keys(desktopOperations).map(method => ({ method, input: untrustedInputs[method] ?? {}, metadata })),
    ...Object.keys(desktopFileOperations).map(method => ({ method, input: { artifact_id: 'other' }, metadata })),
    { method: 'chooseAndUpload', workspaceId: 'other' },
    { method: 'chooseDirectory', input: { purpose: 'create' }, metadata },
  ]
}

async function checkWorkspaceBridge(window: BrowserWindow, page: string) {
  const ok = await window.webContents.executeJavaScript(`(async () => {
    const api = window.desktop
    const capabilities = await api.getCapabilities()
    if (!capabilities.ok || !capabilities.data.model_binding_selection || capabilities.data.event_versions[0] !== 1) return false
    const create = metadata => api.createWorkspace({ name: '  冒烟空间  ' }, metadata)
    const [created, replay] = await Promise.all([
      create({ request_id: 'smoke-create-1', idempotency_key: 'smoke-workspace' }),
      create({ request_id: 'smoke-create-2', idempotency_key: 'smoke-workspace' }),
    ])
    if (!created.ok || !replay.ok || created.request_id !== 'smoke-create-1' ||
        replay.request_id !== 'smoke-create-2' || created.data.workspace_id !== replay.data.workspace_id) return false
    const id = created.data.workspace_id
    const renamed = await api.renameWorkspace({ workspace_id: id, name: '重启核对', expected_revision: 1 },
      { request_id: 'smoke-rename', idempotency_key: 'smoke-rename' })
    if (!renamed.ok || renamed.data.workspace_id !== id || renamed.data.revision !== 2) return false
    const receipt = await api.lookupRequest({ operation: 'workspaces.create', idempotency_key: 'smoke-workspace' })
    const listed = await api.listWorkspaces({})
    const forged = await api.createWorkspace({ name: '越权空间', owner_id: 'other' },
      { request_id: 'smoke-forged', idempotency_key: 'smoke-forged' })
    const pendingDirectory = await api.directoryStatus({ workspace_id: id })
    const naked = await api.chooseDirectory({ purpose: 'create', path: 'C:/secret-host-dir' })
    const pathField = await api.bindDirectory({ workspace_id: id, expected_revision: 1, grant_id: 'grant-x', path: 'C:/secret-host-dir' },
      { request_id: 'smoke-dir-path', idempotency_key: 'smoke-dir-path' })
    // A fresh workspace awaits its first binding; once a task lazily backfills the default directory
    // (or a reopened profile already has one), the status reports that trusted default instead.
    const boundDefault = !pendingDirectory.data.pending_binding && pendingDirectory.data.directory?.kind === 'default' &&
      pendingDirectory.data.directory?.trust === 'trusted'
    return receipt.ok && receipt.data.resource?.workspace_id === id && listed.ok &&
      listed.data.items.length === 2 && listed.data.items[0].is_default &&
      listed.data.items[1].workspace_id === id && listed.data.items[1].name === '重启核对' &&
      listed.data.items[1].revision === 2 && !forged.ok && forged.error.code === 'MALFORMED_REQUEST' &&
      pendingDirectory.ok && (pendingDirectory.data.pending_binding || boundDefault) &&
      pendingDirectory.data.occupied_workspaces.length === 0 &&
      !naked.ok && naked.error.code === 'MALFORMED_REQUEST' && !JSON.stringify(naked).includes('secret-host-dir') &&
      !pathField.ok && pathField.error.code === 'MALFORMED_REQUEST' && !JSON.stringify(pathField).includes('secret-host-dir')
  })()`)
  if (!ok) throw new Error('Desktop workspace IPC smoke failed')

  const otherWindow = new BrowserWindow({ show: false, webPreferences: {
    preload: join(__dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true,
  } })
  try {
    await otherWindow.loadURL(page)
    const calls = JSON.stringify(untrustedCalls())
    const denied = await otherWindow.webContents.executeJavaScript(`(async () => {
      const calls = ${calls}
      const results = await Promise.all(calls.map(call => {
        const api = window.desktop
        if (call.method === 'chooseAndUpload') return api.chooseAndUpload(call.workspaceId)
        if (call.method === 'chooseDirectory') return api.chooseDirectory(call.input)
        const method = api[call.method]
        if (typeof method !== 'function') return { ok: false, error: { code: 'MISSING_METHOD' } }
        return method(call.input, call.metadata)
      }))
      return calls.filter((_, index) => {
        const result = results[index]
        return !result || result.ok || result.error.code !== 'ACCESS_DENIED'
      }).map(call => call.method)
    })()`)
    if (denied.length > 0) throw new Error('Untrusted desktop window could access IPC: ' + denied.join(', '))
  } finally {
    otherWindow.destroy()
  }
}

export { checkCatalogBridge, checkHostReconnect, checkTaskBridge, checkWorkerReconnect, checkWorkspaceBridge }
