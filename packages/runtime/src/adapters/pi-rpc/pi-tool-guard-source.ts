// Source of the injected Pi extension that gates every native tool call on a Host decision.
// Wire constants are shared with pi-tool-bridge.ts so the guard and the bridge cannot drift.

export const piToolGuardReady = 'mofang-tool-guard-ready'
export const piToolGuardRequestPrefix = 'MOFANG_TOOL_REQUEST_V1:'
// Slightly longer than the Worker's approval_deadline_ms + approvalFallbackGraceMs (150s by default),
// so the Host's decision reaches the guard before the guard's own timeout auto-dismisses.
export const piToolGuardTimeoutMs = 160_000
export const piToolGuardMaxMessageBytes = 64 * 1024

export const piToolGuardSource = `// Injected by Mofang; fails closed whenever the Host decision is unavailable.
const READY = ${JSON.stringify(piToolGuardReady)}
const PREFIX = ${JSON.stringify(piToolGuardRequestPrefix)}
const TIMEOUT_MS = ${piToolGuardTimeoutMs}
const MAX_BYTES = ${piToolGuardMaxMessageBytes}

export default function (pi) {
  const announce = (_event, ctx) => {
    if (ctx.mode === 'rpc') ctx.ui.notify(READY, 'info')
  }
  pi.on('session_start', announce)
  pi.on('agent_start', announce)

  pi.on('tool_call', async (event, ctx) => {
    if (ctx.mode !== 'rpc') return { block: true, reason: 'tool_guard_rpc_required' }
    const toolCallId = event.toolCallId
    const toolName = event.toolName
    const input = event.input
    if (typeof toolCallId !== 'string' || !toolCallId.trim() ||
        typeof toolName !== 'string' || !toolName.trim() ||
        !input || typeof input !== 'object' || Array.isArray(input)) {
      return { block: true, reason: 'tool_guard_invalid_event' }
    }
    let message
    try {
      message = PREFIX + JSON.stringify({
        toolCallId: toolCallId.slice(0, 128),
        toolName: toolName.slice(0, 128),
        input,
      })
    } catch {
      return { block: true, reason: 'tool_guard_invalid_event' }
    }
    if (Buffer.byteLength(message, 'utf8') > MAX_BYTES) {
      return { block: true, reason: 'tool_guard_payload_too_large' }
    }
    let confirmed
    try {
      confirmed = await ctx.ui.confirm('Mofang tool authorization', message, { timeout: TIMEOUT_MS })
    } catch {
      return { block: true, reason: 'tool_guard_host_error' }
    }
    return confirmed === true ? undefined : { block: true, reason: 'tool_denied_by_host' }
  })
}
`
