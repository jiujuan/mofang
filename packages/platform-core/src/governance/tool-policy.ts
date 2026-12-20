// Pure tool policy engine: default-deny decisions for registered, bound, bounded and redacted tool calls.
import {
  toolPolicyDecisionSchema, type ApprovalLevel, type ToolPolicyDecision, type ToolPolicyReasonCode,
} from '@mofang/contracts/public'
import type { ToolRules } from '@mofang/contracts/internal'
import { containsCredentialContent, containsHostPathContent, filterSensitiveContent } from '../context/sensitive-filter.js'

export interface ToolPolicyTarget {
  tool_id: string
  status: 'enabled' | 'disabled' | 'unregistered'
  risk_level?: 'low' | 'high' | undefined
  rules?: ToolRules | undefined
}

export interface ToolAgentPolicy {
  allowed_tools: readonly string[]
  approval_mode: 'none' | 'required'
}

export interface ToolExecutionContext {
  allowed_roots: readonly string[]
  symlinks?: readonly string[] | undefined
}

export interface ToolPolicyInput {
  tool?: ToolPolicyTarget | undefined
  args: unknown
  agentPolicy: ToolAgentPolicy
  executionContext: ToolExecutionContext
  // Fixed per execution; missing snapshots and callers default to the agent's own approval mode (auto).
  approvalLevel?: ApprovalLevel | undefined
}

type Decision = ToolPolicyDecision['decision']
type PathCheck = { ok: true } | { ok: false; reason: ToolPolicyReasonCode }

const credentialKeyPattern = /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|authorization|cookie|credentials?|private[_-]?key|client[_-]?secret)$/i
const hostPathPrefix = /^(?:[A-Za-z]:|~|\\\\|\/\/|file:)/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function utf8Length(text: string): number {
  let bytes = 0
  for (const character of text) {
    const code = character.codePointAt(0)!
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4
  }
  return bytes
}

function sanitize(value: string, maxLength: number): string {
  return filterSensitiveContent(value).slice(0, maxLength)
}

function summarize(toolId: string, args: unknown): string {
  const parts = [sanitize(toolId, 64)]
  if (isRecord(args)) {
    if (typeof args.path === 'string') parts.push(`path=${sanitize(args.path, 256)}`)
    if (typeof args.command === 'string') parts.push(`command=${sanitize(args.command, 128)}`)
    if (Array.isArray(args.args)) {
      const shown = args.args.slice(0, 8).map(item => typeof item === 'string' ? sanitize(item, 128) : '<non-string>')
      if (shown.length) parts.push(`args=${shown.join(' ')}`)
      if (args.args.length > shown.length) parts.push(`args_count=${args.args.length}`)
    }
    // File bodies are user content and never enter policy decisions or audit summaries.
    if (typeof args.content === 'string') parts.push(`content_bytes=${utf8Length(args.content)}`)
  }
  return filterSensitiveContent(parts.join(' ')).slice(0, 1024)
}

function hasCredentialField(value: unknown, skipContent: boolean, depth = 0): boolean {
  if (depth > 4) return false
  if (typeof value === 'string') return containsCredentialContent(value)
  if (Array.isArray(value)) return value.some(item => hasCredentialField(item, skipContent, depth + 1))
  if (!isRecord(value)) return false
  for (const [key, child] of Object.entries(value)) {
    if (credentialKeyPattern.test(key)) return true
    if (skipContent && key === 'content') continue
    if (hasCredentialField(child, skipContent, depth + 1)) return true
  }
  return false
}

function normalizeRoot(root: string): string | undefined {
  const normalized = root.replace(/\\/g, '/').replace(/\/+$/, '')
  return normalized.length > 0 ? normalized : undefined
}

function normalizeLink(link: string): string | undefined {
  const normalized = link.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  return normalized.length > 0 ? normalized : undefined
}

function checkPath(path: string, maxLength: number, context: ToolExecutionContext): PathCheck {
  if (path.length === 0 || path.length > maxLength || path.trim().length === 0) {
    return { ok: false, reason: 'invalid_arguments' }
  }
  if (hasControlCharacter(path)) return { ok: false, reason: 'invalid_arguments' }
  if (path.includes('\\') || path.startsWith('/') || hostPathPrefix.test(path)) {
    return { ok: false, reason: 'host_path_forbidden' }
  }
  const rawSegments = path.split('/')
  if (rawSegments.some(segment => segment === '..')) return { ok: false, reason: 'path_outside_root' }
  if (rawSegments.some(segment => segment === '')) return { ok: false, reason: 'invalid_arguments' }
  const segments = rawSegments.filter(segment => segment !== '.')
  if (segments.length === 0) return { ok: false, reason: 'invalid_arguments' }
  const roots = context.allowed_roots.map(normalizeRoot).filter((root): root is string => root !== undefined)
  if (roots.length === 0) return { ok: false, reason: 'path_outside_root' }
  const relative = segments.join('/')
  const resolved = roots.map(root => root === '/' ? '/' + relative : root + '/' + relative)
  const inside = roots.some((root, index) => {
    const candidate = resolved[index]!
    return candidate === root || candidate.startsWith(root === '/' ? '/' : root + '/')
  })
  if (!inside) return { ok: false, reason: 'path_outside_root' }
  for (const link of (context.symlinks ?? []).map(normalizeLink)) {
    if (!link) continue
    if (!link.startsWith('/') && (relative === link || relative.startsWith(link + '/'))) {
      return { ok: false, reason: 'symlink_forbidden' }
    }
    if (resolved.some(candidate => candidate === link || candidate.startsWith(link + '/'))) {
      return { ok: false, reason: 'symlink_forbidden' }
    }
  }
  return { ok: true }
}

function checkShellArgument(value: string): PathCheck {
  if (hasControlCharacter(value)) return { ok: false, reason: 'invalid_arguments' }
  if (containsHostPathContent(value)) return { ok: false, reason: 'host_path_forbidden' }
  if (/(?:^|[=\s])\.\.[\\/]/.test(value)) return { ok: false, reason: 'path_outside_root' }
  return { ok: true }
}

function result(toolId: string, args: unknown, decision: Decision, reason: ToolPolicyReasonCode): ToolPolicyDecision {
  return toolPolicyDecisionSchema.parse({
    decision,
    reason_code: reason,
    tool_id: sanitize(toolId, 128) || 'unknown',
    argument_summary: summarize(toolId, args),
  })
}

function highRiskDecision(toolId: string, args: unknown, approvalMode: 'none' | 'required'): ToolPolicyDecision {
  return approvalMode === 'required'
    ? result(toolId, args, 'require_approval', 'approval_required')
    : result(toolId, args, 'deny', 'approval_unavailable')
}

export function decideToolCall(input: ToolPolicyInput): ToolPolicyDecision {
  const { tool, args, agentPolicy, executionContext } = input
  const approvalLevel = input.approvalLevel ?? 'auto'
  if (!tool || tool.status === 'unregistered') {
    return result(tool?.tool_id ?? 'unknown', args, 'deny', 'tool_not_registered')
  }
  if (tool.status === 'disabled') {
    return result(tool.tool_id, args, 'deny', 'tool_disabled')
  }
  if (!agentPolicy.allowed_tools.includes(tool.tool_id)) {
    return result(tool.tool_id, args, 'deny', 'tool_not_bound')
  }
  if (!isRecord(args)) return result(tool.tool_id, args, 'deny', 'invalid_arguments')
  const rules = tool.rules
  if (!rules) return result(tool.tool_id, args, 'deny', 'default_deny')
  if (hasCredentialField(args, rules.kind === 'workspace_write')) {
    return result(tool.tool_id, args, 'deny', 'credential_field_forbidden')
  }

  if (rules.kind === 'workspace_read' || rules.kind === 'workspace_write') {
    const expectedKeys = rules.kind === 'workspace_read' ? ['path'] : ['content', 'path']
    const keys = Object.keys(args).sort()
    if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
      return result(tool.tool_id, args, 'deny', 'invalid_arguments')
    }
    if (typeof args.path !== 'string') return result(tool.tool_id, args, 'deny', 'invalid_arguments')
    if (rules.kind === 'workspace_write') {
      if (typeof args.content !== 'string') return result(tool.tool_id, args, 'deny', 'invalid_arguments')
      if (utf8Length(args.content) > rules.content_max_bytes) {
        return result(tool.tool_id, args, 'deny', 'invalid_arguments')
      }
    }
    const path = checkPath(args.path, rules.path_max_length, executionContext)
    if (!path.ok) return result(tool.tool_id, args, 'deny', path.reason)
    if (rules.kind === 'workspace_read') {
      return result(tool.tool_id, args, 'allow', 'allowed_workspace_operation')
    }
    // The selected level decides whether a validated write waits for confirmation; hard checks above still deny.
    if (approvalLevel === 'full_access') return result(tool.tool_id, args, 'allow', 'allowed_workspace_operation')
    if (approvalLevel === 'read_only') return result(tool.tool_id, args, 'require_approval', 'approval_required')
    // Writes may be low risk yet still require the Agent's one-shot confirmation.
    if (tool.risk_level === 'high' || agentPolicy.approval_mode === 'required') {
      return highRiskDecision(tool.tool_id, args, agentPolicy.approval_mode)
    }
    return result(tool.tool_id, args, 'allow', 'allowed_workspace_operation')
  }

  if (rules.kind === 'shell_command') {
    const keys = Object.keys(args).sort()
    if (keys.length !== 2 || keys[0] !== 'args' || keys[1] !== 'command') {
      return result(tool.tool_id, args, 'deny', 'invalid_arguments')
    }
    if (typeof args.command !== 'string' || args.command.trim().length === 0 || args.command.length > 64) {
      return result(tool.tool_id, args, 'deny', 'invalid_arguments')
    }
    if (/\s/.test(args.command) || hasControlCharacter(args.command)) {
      return result(tool.tool_id, args, 'deny', 'invalid_arguments')
    }
    if (args.command.includes('/') || args.command.includes('\\') || hostPathPrefix.test(args.command)) {
      return result(tool.tool_id, args, 'deny', 'host_path_forbidden')
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(args.command)) {
      return result(tool.tool_id, args, 'deny', 'invalid_arguments')
    }
    if (!Array.isArray(args.args) || args.args.length > rules.max_args) {
      return result(tool.tool_id, args, 'deny', 'invalid_arguments')
    }
    for (const item of args.args) {
      if (typeof item !== 'string' || item.length > rules.arg_max_length) {
        return result(tool.tool_id, args, 'deny', 'invalid_arguments')
      }
      const checked = checkShellArgument(item)
      if (!checked.ok) return result(tool.tool_id, args, 'deny', checked.reason)
    }
    if (!rules.command_whitelist.includes(args.command)) {
      return result(tool.tool_id, args, 'deny', 'command_not_allowed')
    }
    if (approvalLevel === 'full_access') return result(tool.tool_id, args, 'allow', 'allowed_workspace_operation')
    if (approvalLevel === 'read_only') return result(tool.tool_id, args, 'require_approval', 'approval_required')
    if (tool.risk_level === 'high') return highRiskDecision(tool.tool_id, args, agentPolicy.approval_mode)
    return result(tool.tool_id, args, 'allow', 'allowed_workspace_operation')
  }

  return result(tool.tool_id, args, 'deny', 'default_deny')
}
