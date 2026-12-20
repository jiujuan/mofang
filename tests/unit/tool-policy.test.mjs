import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decideToolCall, initialToolCatalog } from '@mofang/platform-core'

const specs = new Map(initialToolCatalog.map(entry => [entry.id, entry.spec]))
const target = (toolId, status = 'enabled', overrides = {}) => {
  const spec = specs.get(toolId)
  return {
    tool_id: toolId,
    status,
    risk_level: spec.risk_level,
    rules: spec.rules,
    ...overrides,
  }
}
const policy = (allowedTools, approvalMode = 'none') => ({
  allowed_tools: allowedTools, approval_mode: approvalMode,
})
const context = (overrides = {}) => ({
  allowed_roots: ['/workspace/W-1'], symlinks: [], ...overrides,
})
const call = (tool, args, agentPolicy, executionContext = context(), approvalLevel) =>
  decideToolCall({ tool, args, agentPolicy, executionContext, ...(approvalLevel ? { approvalLevel } : {}) })
const says = (result, decision, reason) => {
  assert.equal(result.decision, decision, JSON.stringify(result))
  assert.equal(result.reason_code, reason, JSON.stringify(result))
}

test('unregistered, disabled and unbound tools are denied before argument checks', () => {
  says(call(undefined, { path: 'a.md' }, policy(['fs.read'])), 'deny', 'tool_not_registered')
  says(call({ tool_id: 'unknown.tool', status: 'unregistered' }, {}, policy([])), 'deny', 'tool_not_registered')
  says(call(target('fs.read', 'disabled'), { path: 'a.md' }, policy(['fs.read'])), 'deny', 'tool_disabled')
  says(call(target('fs.read'), { path: 'a.md' }, policy([])), 'deny', 'tool_not_bound')
  says(call(target('fs.read'), { path: 'a.md' }, policy(['fs.write'])), 'deny', 'tool_not_bound')
  // A malformed call to an unbound tool still reports the earlier binding denial.
  says(call(target('fs.read'), 'not-an-object', policy([])), 'deny', 'tool_not_bound')
})

test('argument structure is validated per tool before path and approval rules', () => {
  for (const args of [
    undefined, null, 'a.md', [], {},
    { path: '' }, { path: '   ' }, { path: 1 }, { path: 'a.md', extra: true }, { path: 'a'.repeat(1025) },
    { path: './a/' }, { path: 'a//b' }, { path: 'a\u0000b' },
  ]) {
    says(call(target('fs.read'), args, policy(['fs.read'])), 'deny', 'invalid_arguments')
  }
  says(call(target('fs.write'), { path: 'a.md' }, policy(['fs.write'])), 'deny', 'invalid_arguments')
  says(call(target('fs.write'), { path: 'a.md', content: 12 }, policy(['fs.write'])), 'deny', 'invalid_arguments')
  says(call(target('fs.write'), { path: 'a.md', content: 'x', extra: 1 }, policy(['fs.write'])), 'deny', 'invalid_arguments')
  says(call(target('fs.write'), { path: 'a.md', content: 'x'.repeat(1_048_577) }, policy(['fs.write'])),
    'deny', 'invalid_arguments')
  says(call(target('shell.exec'), { command: 'node' }, policy(['shell.exec'])), 'deny', 'invalid_arguments')
  says(call(target('shell.exec'), { command: 'node', args: 'a' }, policy(['shell.exec'])), 'deny', 'invalid_arguments')
  says(call(target('shell.exec'), { command: 'node', args: [1] }, policy(['shell.exec'])), 'deny', 'invalid_arguments')
  says(call(target('shell.exec'), { command: 'node', args: [] , extra: 1 }, policy(['shell.exec'])),
    'deny', 'invalid_arguments')
  says(call(target('shell.exec'), { command: 'node', args: Array.from({ length: 33 }, () => 'a') },
    policy(['shell.exec'])), 'deny', 'invalid_arguments')
  says(call(target('shell.exec'), { command: 'node', args: ['a'.repeat(1025)] }, policy(['shell.exec'])),
    'deny', 'invalid_arguments')
})

test('credential fields are denied across tools while file bodies stay out of scans and summaries', () => {
  const read = call(target('fs.read'), { path: 'a.md', api_key: 'value' }, policy(['fs.read']))
  says(read, 'deny', 'credential_field_forbidden')
  says(call(target('fs.read'), { path: 'sk-1234567890abcdef' }, policy(['fs.read'])),
    'deny', 'credential_field_forbidden')
  says(call(target('shell.exec'), { command: 'node', args: ['--token=ghp_abcdefghijk'] },
    policy(['shell.exec'], 'required')), 'deny', 'credential_field_forbidden')
  const write = call(target('fs.write'), {
    path: 'out/report.md', content: 'api_key=supersecret /tmp/private/body.md sk-1234567890abcdef',
  }, policy(['fs.write']))
  says(write, 'allow', 'allowed_workspace_operation')
  const text = JSON.stringify(write)
  for (const secret of ['supersecret', 'api_key', '/tmp/private', 'sk-1234567890abcdef']) {
    assert.equal(text.includes(secret), false, secret)
  }
  assert.match(write.argument_summary, /content_bytes=\d+/)
  assert.doesNotMatch(write.argument_summary, /body\.md/)
})

test('paths must stay relative and inside allowed roots and reject host paths and symlinks', () => {
  for (const path of ['../secret', 'docs/../../secret', 'a/..']) {
    says(call(target('fs.read'), { path }, policy(['fs.read'])), 'deny', 'path_outside_root')
  }
  for (const path of [
    '/etc/passwd', 'C:/secret.txt', 'C:\\secret.txt', '~/.ssh/id_rsa', '\\\\server\\share\\file',
    '//server/share/file', 'file:///tmp/file', 'sub\\file.txt',
  ]) {
    says(call(target('fs.read'), { path }, policy(['fs.read'])), 'deny', 'host_path_forbidden')
  }
  says(call(target('fs.read'), { path: 'docs/a.md' }, policy(['fs.read']), context({ allowed_roots: [] })),
    'deny', 'path_outside_root')
  says(call(target('fs.read'), { path: 'links/out/file.md' }, policy(['fs.read']),
    context({ symlinks: ['links/out'] })), 'deny', 'symlink_forbidden')
  says(call(target('fs.read'), { path: 'abs/link/file.md' }, policy(['fs.read']),
    context({ symlinks: ['/workspace/W-1/abs/link'] })), 'deny', 'symlink_forbidden')
  says(call(target('fs.write'), { path: 'links/out', content: 'x' }, policy(['fs.write']),
    context({ symlinks: ['links/out'] })), 'deny', 'symlink_forbidden')
  says(call(target('fs.read'), { path: 'links/inside.md' }, policy(['fs.read']),
    context({ symlinks: ['links/out'] })), 'allow', 'allowed_workspace_operation')
})

test('workspace read and write inside allowed roots are allowed with deterministic redacted summaries', () => {
  const readTool = target('fs.read')
  const read = call(readTool, { path: './docs/readme.md' }, policy(['fs.read']))
  says(read, 'allow', 'allowed_workspace_operation')
  assert.deepEqual(Object.keys(read).sort(), ['argument_summary', 'decision', 'reason_code', 'tool_id'])
  assert.equal(read.tool_id, 'fs.read')
  assert.equal(read.argument_summary, 'fs.read path=./docs/readme.md')
  assert.deepEqual(call(readTool, { path: './docs/readme.md' }, policy(['fs.read'])), read)

  const write = call(target('fs.write'), { path: 'out/summary.csv', content: 'a,b\n1,2\n' }, policy(['fs.write']))
  says(write, 'allow', 'allowed_workspace_operation')
  assert.equal(write.argument_summary, 'fs.write path=out/summary.csv content_bytes=8')

  // Input roots simply extend the allowed root list for the same relative path rules.
  const input = call(target('fs.read'), { path: 'inputs/data.csv' }, policy(['fs.read']),
    context({ allowed_roots: ['/workspace/W-1', '/workspace/W-1/inputs'] }))
  says(input, 'allow', 'allowed_workspace_operation')
})

test('shell.exec enforces the command whitelist and approval mode for high-risk tools', () => {
  const shell = target('shell.exec')
  const required = policy(['shell.exec'], 'required')
  says(call(shell, { command: 'node', args: ['scripts/build.mjs'] }, required),
    'require_approval', 'approval_required')
  says(call(shell, { command: 'git', args: ['status'] }, required), 'require_approval', 'approval_required')
  says(call(shell, { command: 'rm', args: ['-rf', 'out'] }, required), 'deny', 'command_not_allowed')
  says(call(shell, { command: 'bash', args: ['-c', 'ls'] }, required), 'deny', 'command_not_allowed')
  says(call(shell, { command: 'node', args: [] }, policy(['shell.exec'], 'none')), 'deny', 'approval_unavailable')
  // High-risk tools cannot be approved by an Agent policy that declares no approval.
  says(call(target('fs.write', 'enabled', { risk_level: 'high' }), { path: 'out/a.md', content: 'x' },
    policy(['fs.write'], 'none')), 'deny', 'approval_unavailable')
  says(call(shell, { command: '/bin/ls', args: [] }, required), 'deny', 'host_path_forbidden')
  says(call(shell, { command: 'node script.js', args: [] }, required), 'deny', 'invalid_arguments')
  says(call(shell, { command: 'node', args: ['--out=/tmp/secret'] }, required), 'deny', 'host_path_forbidden')
  says(call(shell, { command: 'node', args: ['../outside'] }, required), 'deny', 'path_outside_root')
  says(call(shell, { command: 'node', args: ['bad\u0000arg'] }, required), 'deny', 'invalid_arguments')
})

test('unknown rule kinds and missing rules fail closed with default deny', () => {
  const unknown = call({ tool_id: 'future.tool', status: 'enabled', risk_level: 'low', rules: { kind: 'future' } },
    { command: 'x' }, policy(['future.tool']))
  assert.equal(unknown.decision, 'deny')
  assert.equal(unknown.reason_code, 'default_deny')
  says(call({ tool_id: 'future.tool', status: 'enabled', risk_level: 'low', rules: undefined },
    { path: 'a.md' }, policy(['future.tool'])), 'deny', 'default_deny')
})

test('approval levels tighten, keep or relax confirmations inside the hard policy limits', () => {
  const read = call(target('fs.read'), { path: 'docs/a.md' }, policy(['fs.read'], 'required'), context(), 'read_only')
  says(read, 'allow', 'allowed_workspace_operation')

  // read_only asks before validated writes and commands even when the Agent declared no approval.
  says(call(target('fs.write'), { path: 'out/a.md', content: 'x' }, policy(['fs.write'], 'none'),
    context(), 'read_only'), 'require_approval', 'approval_required')
  says(call(target('shell.exec'), { command: 'node', args: ['run.js'] }, policy(['shell.exec'], 'none'),
    context(), 'read_only'), 'require_approval', 'approval_required')
  // Missing snapshots and callers without a level keep the existing Agent approval-mode behavior.
  says(call(target('fs.write'), { path: 'out/a.md', content: 'x' }, policy(['fs.write'], 'none')),
    'allow', 'allowed_workspace_operation')
  says(call(target('shell.exec'), { command: 'node', args: ['run.js'] }, policy(['shell.exec'], 'none')),
    'deny', 'approval_unavailable')

  // full_access skips confirmations but never bypasses registration, binding, whitelist or path checks.
  says(call(target('fs.write'), { path: 'out/a.md', content: 'x' }, policy(['fs.write'], 'required'),
    context(), 'full_access'), 'allow', 'allowed_workspace_operation')
  says(call(target('shell.exec'), { command: 'node', args: ['run.js'] }, policy(['shell.exec'], 'required'),
    context(), 'full_access'), 'allow', 'allowed_workspace_operation')
  says(call(target('fs.write'), { path: '/etc/passwd', content: 'x' }, policy(['fs.write'], 'required'),
    context(), 'full_access'), 'deny', 'host_path_forbidden')
  says(call(target('shell.exec'), { command: 'rm', args: ['-rf'] }, policy(['shell.exec'], 'required'),
    context(), 'full_access'), 'deny', 'command_not_allowed')
  says(call(target('shell.exec'), { command: 'node', args: ['../outside'] }, policy(['shell.exec'], 'required'),
    context(), 'full_access'), 'deny', 'path_outside_root')
  says(call(target('fs.read'), { path: 'docs/a.md' }, policy([]), context(), 'full_access'),
    'deny', 'tool_not_bound')
})
