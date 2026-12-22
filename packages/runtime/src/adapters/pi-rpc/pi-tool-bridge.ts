// Pure Pi-to-platform tool mapping and Host-decision correlation for the injected tool guard.
// This module owns neither process control nor RPC framing; it receives and emits plain records.
import type { ToolDenialInput, ToolRequestInput, ToolRequestResult } from '../adapter.js'
import { asRecord } from '../contract.js'
import { symlinkPrefixes } from '../tool-facts.js'
import { piToolGuardRequestPrefix } from './pi-tool-guard-source.js'
import type { PiRpcRecord } from './pi-probe-rpc.js'

export { piToolGuardReady, piToolGuardRequestPrefix } from './pi-tool-guard-source.js'

export interface ExtensionUiResponse {
  confirmed?: boolean
  cancelled?: true
}

export interface PiToolBridgeOptions {
  requestTool?: ((input: ToolRequestInput) => Promise<ToolRequestResult>) | undefined
  sendResponse: (id: string, response: ExtensionUiResponse) => void
  onDecision?: ((toolCallId: string, result: ToolRequestResult) => void) | undefined
  /** Reports calls rejected locally, before any Host request exists, so they stay visible in the timeline. */
  onDenied?: ((denial: ToolDenialInput) => void) | undefined
  /** Root that relative tool paths resolve against (the task copy when staged). */
  workspaceRoot?: string | undefined
  maxDecisions?: number | undefined
}

export interface PiToolBridge {
  /** Returns true when the record was a dialog request consumed by the bridge. */
  handleExtensionUiRequest(record: PiRpcRecord): boolean
  decisionFor(toolCallId: string): ToolRequestResult | undefined
  cancelPending(): void
}

const dialogMethods = new Set(['confirm', 'select', 'input', 'editor'])
// Shell metacharacters and quotes are rejected before lexical splitting; the Host's
// shell_command whitelist then validates the command and each argument.
const shellMetacharacters = /[&|;<>$`"']/

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function exactKeys(input: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(input)
  return actual.length === keys.length && keys.every(key => Object.hasOwn(input, key))
}

function splitShellCommand(command: string): string[] | undefined {
  if (!command.trim() || hasControlCharacter(command) || shellMetacharacters.test(command)) return undefined
  const tokens = command.trim().split(/\s+/).filter(Boolean)
  return tokens.length > 0 ? tokens : undefined
}

/** Maps only the declared Pi tool allowlist to platform tool requests; everything else fails closed. */
export function mapPiToolToPlatform(
  toolName: string,
  input: Record<string, unknown>,
  workspaceRoot?: string,
): ToolRequestInput | undefined {
  if (toolName === 'read') {
    if (!exactKeys(input, ['path']) || typeof input.path !== 'string') return undefined
    return {
      tool_name: 'fs.read', args: { path: input.path },
      symlinks: symlinkPrefixes(workspaceRoot, input.path),
    }
  }
  if (toolName === 'write') {
    if (!exactKeys(input, ['path', 'content']) || typeof input.path !== 'string' ||
        typeof input.content !== 'string') return undefined
    return {
      tool_name: 'fs.write', args: { path: input.path, content: input.content },
      symlinks: symlinkPrefixes(workspaceRoot, input.path),
    }
  }
  if (toolName === 'bash') {
    if (!exactKeys(input, ['command']) || typeof input.command !== 'string') return undefined
    const tokens = splitShellCommand(input.command)
    if (!tokens) return undefined
    return { tool_name: 'shell.exec', args: { command: tokens[0], args: tokens.slice(1) } }
  }
  return undefined
}

function denyResult(reason_code: ToolRequestResult['reason_code']): ToolRequestResult {
  return { request_id: '', decision: 'deny', reason_code }
}

// Platform tool ids for the Pi tools the bridge knows how to map; used so a rejected call is
// shown under the same tool name as a mapped request would be.
const piToolPlatformNames: Record<string, string> = { read: 'fs.read', write: 'fs.write', bash: 'shell.exec' }

function withoutControlCharacters(text: string): string {
  let result = ''
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    result += code <= 0x1f || code === 0x7f ? ' ' : text[index]
  }
  return result
}

/** Distinguishes an unsupported Pi tool from a supported tool with an unusable argument shape. */
export function describePiToolRejection(toolName: string): ToolDenialInput {
  const platformName = piToolPlatformNames[toolName]
  if (platformName) return { tool_name: platformName, reason_code: 'invalid_arguments' }
  const bounded = withoutControlCharacters(toolName).trim().slice(0, 128) || 'unknown'
  return { tool_name: bounded, reason_code: 'tool_not_registered' }
}

export function createPiToolBridge({
  requestTool, sendResponse, onDecision, onDenied, workspaceRoot, maxDecisions = 64,
}: PiToolBridgeOptions): PiToolBridge {
  const decisions = new Map<string, ToolRequestResult>()
  const pending = new Map<string, string>()
  const pendingCalls = new Set<string>()
  let cancelled = false

  function reportDenied(denial: ToolDenialInput) {
    try {
      onDenied?.(denial)
    } catch {
      // Visibility reporting must never block or alter the local deny decision.
    }
  }

  function remember(toolCallId: string, result: ToolRequestResult) {
    if (decisions.has(toolCallId)) decisions.delete(toolCallId)
    decisions.set(toolCallId, result)
    onDecision?.(toolCallId, result)
    while (decisions.size > maxDecisions) {
      const oldest = decisions.keys().next().value
      if (oldest === undefined) break
      decisions.delete(oldest)
    }
  }

  function respond(id: string, response: ExtensionUiResponse) {
    try {
      sendResponse(id, response)
    } catch {
      // A closed transport must not leave the bridge in an inconsistent state.
    }
  }

  function handleExtensionUiRequest(record: PiRpcRecord): boolean {
    if (record.type !== 'extension_ui_request') return false
    const id = typeof record.id === 'string' ? record.id : ''
    const method = typeof record.method === 'string' ? record.method : ''
    if (!dialogMethods.has(method)) return false
    if (!id) return true

    // Any dialog not produced by our guard is dismissed rather than allowed to hang the run.
    if (method !== 'confirm' || typeof record.message !== 'string' ||
        !record.message.startsWith(piToolGuardRequestPrefix)) {
      respond(id, { cancelled: true })
      return true
    }
    if (cancelled || pending.has(id)) {
      respond(id, { cancelled: true })
      return true
    }

    let payload: Record<string, unknown> | undefined
    try {
      payload = asRecord(JSON.parse(record.message.slice(piToolGuardRequestPrefix.length)))
    } catch {
      payload = undefined
    }
    const toolCallId = typeof payload?.toolCallId === 'string' ? payload.toolCallId.slice(0, 128) : ''
    const toolName = typeof payload?.toolName === 'string' ? payload.toolName.slice(0, 128) : ''
    const input = asRecord(payload?.input)
    if (!toolCallId || !toolName || !input || decisions.has(toolCallId) || pendingCalls.has(toolCallId)) {
      respond(id, { cancelled: true })
      return true
    }

    const mapped = mapPiToolToPlatform(toolName, input, workspaceRoot)
    if (!mapped) {
      remember(toolCallId, denyResult('tool_not_registered'))
      reportDenied(describePiToolRejection(toolName))
      respond(id, { confirmed: false })
      return true
    }

    pending.set(id, toolCallId)
    pendingCalls.add(toolCallId)
    if (!requestTool) reportDenied({ tool_name: mapped.tool_name, reason_code: 'default_deny' })
    const decision = requestTool
      ? Promise.resolve().then(() => requestTool!(mapped))
      : Promise.resolve(denyResult('default_deny'))
    void decision.then(
      result => {
        pending.delete(id)
        pendingCalls.delete(toolCallId)
        if (cancelled) return
        remember(toolCallId, result)
        respond(id, result.decision === 'allow' ? { confirmed: true } : { confirmed: false })
      },
      () => {
        pending.delete(id)
        pendingCalls.delete(toolCallId)
        if (cancelled) return
        reportDenied({ tool_name: mapped.tool_name, reason_code: 'default_deny' })
        remember(toolCallId, denyResult('default_deny'))
        respond(id, { confirmed: false })
      },
    )
    return true
  }

  return {
    handleExtensionUiRequest,
    decisionFor: toolCallId => decisions.get(toolCallId),
    cancelPending() {
      cancelled = true
      for (const [id, toolCallId] of pending) {
        remember(toolCallId, denyResult('execution_stopped'))
        respond(id, { cancelled: true })
      }
      pending.clear()
      pendingCalls.clear()
    },
  }
}
