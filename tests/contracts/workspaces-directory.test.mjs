// Contract tests for workspace directory binding, compatibility reads and per-turn workspace changesets.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as api from '@mofang/contracts/public'
import * as internal from '@mofang/contracts/internal'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

const { workspaceLegacy, workspaceWithDirectory, workspaceDirectory, workspaceChanges } = fixtures

test('workspace directory views are optional, keep legacy responses readable and omit host paths', () => {
  assert.equal(Object.hasOwn(workspaceLegacy, 'directory'), false)
  assert.deepEqual(api.workspaceSchema.parse(workspaceLegacy), workspaceLegacy)
  assert.equal(workspaceWithDirectory.directory.kind, 'selected')
  assert.deepEqual(api.workspaceSchema.parse(workspaceWithDirectory), workspaceWithDirectory)
  // Older readers ignore additive fields; the legacy projection stays unchanged.
  const legacyProjection = { ...workspaceWithDirectory }
  delete legacyProjection.directory
  assert.deepEqual(api.workspaceSchema.parse(legacyProjection), workspaceLegacy)
  const legacyReader = api.workspaceSchema.pick({
    workspace_id: true, name: true, revision: true, is_default: true, updated_at: true,
  })
  assert.deepEqual(legacyReader.parse(workspaceWithDirectory), workspaceLegacy)

  for (const policy of ['parallel', 'serial']) {
    const view = { ...workspaceDirectory, isolation_policy: policy }
    assert.deepEqual(api.workspaceDirectorySchema.parse(view), view)
  }
  for (const mode of ['worktree', 'staging']) {
    const view = { ...workspaceDirectory, resolved_mode: mode }
    assert.deepEqual(api.workspaceDirectorySchema.parse(view), view)
  }
  for (const trust of ['trusted', 'untrusted', 'missing', 'unavailable']) {
    assert.equal(api.workspaceDirectorySchema.parse({ ...workspaceDirectory, trust }).trust, trust)
  }
  for (const bad of [
    { ...workspaceDirectory, canonical_path: '/home/user/project' },
    { ...workspaceDirectory, work_root: '/tmp/work' },
    { ...workspaceDirectory, kind: 'managed' },
    { ...workspaceDirectory, trust: 'revoked' },
    { ...workspaceDirectory, isolation_policy: 'invalid' },
    { ...workspaceDirectory, isolation_policy: 'direct' },
    { ...workspaceDirectory, resolved_mode: 'copy' },
    { ...workspaceDirectory, resolved_mode: 'direct' },
    { ...workspaceDirectory, revision: 0 },
    { ...workspaceDirectory, revision: 1.5 },
    { ...workspaceDirectory, directory_id: '' },
    { ...workspaceDirectory, display_name: '   ' },
    { ...workspaceDirectory, display_name: 'bad\u0000name' },
  ]) {
    assert.equal(api.workspaceDirectorySchema.safeParse(bad).success, false, JSON.stringify(bad))
  }
  // Legacy readers drop future fields rather than rejecting the whole response.
  const future = { ...workspaceLegacy, new_hint: true }
  assert.deepEqual(api.workspaceSchema.parse(future), workspaceLegacy)
})

test('workspace creation accepts directory selection while rename stays on its original strict fields', () => {
  const create = api.createWorkspaceOperation.input
  assert.deepEqual(create.parse({ name: '  研究空间  ' }), { name: '研究空间' })
  assert.deepEqual(create.parse({ name: '研究空间', directory: { mode: 'default' } }),
    { name: '研究空间', directory: { mode: 'default' } })
  assert.deepEqual(create.parse({ name: '研究空间', directory: { grant_id: 'grant-17' } }),
    { name: '研究空间', directory: { grant_id: 'grant-17' } })
  for (const bad of [
    { name: '研究空间', directory: { grant_id: 'grant-17', mode: 'default' } },
    { name: '研究空间', directory: { mode: 'selected' } },
    { name: '研究空间', directory: { grant_id: '' } },
    { name: '研究空间', directory: { grant_id: 'grant-17', canonical_path: '/home/user' } },
    { name: '研究空间', directory: { mode: 'default', path: 'C:/work' } },
    { name: '研究空间', owner_id: 'U-1' },
    { name: '研究空间', directory: { grant_id: 'grant 17' } },
  ]) {
    assert.equal(create.safeParse(bad).success, false, JSON.stringify(bad))
  }

  const rename = api.renameWorkspaceOperation.input
  const sample = { workspace_id: 'W-3', expected_revision: 2, name: '研究空间' }
  assert.deepEqual(rename.parse(sample), sample)
  for (const bad of [
    { ...sample, directory: { mode: 'default' } },
    { ...sample, directory: { grant_id: 'grant-17' } },
    { ...sample, owner_id: 'U-1' },
    { ...sample, expected_revision: 0 },
    { ...sample, name: '   ' },
  ]) {
    assert.equal(rename.safeParse(bad).success, false, JSON.stringify(bad))
  }
})

test('directory commands validate revisions, decisions, policies and reject path fields', () => {
  const bind = api.bindDirectoryOperation.input
  assert.equal(api.bindDirectoryOperation.kind, 'command')
  assert.equal(api.bindDirectoryOperation.idempotency, 'required')
  assert.deepEqual(bind.parse({ workspace_id: 'W-3', expected_revision: 0, grant_id: 'grant-17' }),
    { workspace_id: 'W-3', expected_revision: 0, grant_id: 'grant-17' })
  assert.deepEqual(bind.parse({ workspace_id: 'W-3', expected_revision: 3, grant_id: 'grant-18' }),
    { workspace_id: 'W-3', expected_revision: 3, grant_id: 'grant-18' })
  for (const bad of [
    { workspace_id: 'W-3', expected_revision: -1, grant_id: 'grant-17' },
    { workspace_id: 'W-3', expected_revision: 1.5, grant_id: 'grant-17' },
    { workspace_id: 'W-3', expected_revision: 0, grant_id: '' },
    { workspace_id: 'W-3', expected_revision: 0, grant_id: 'grant-17', path: '/host/dir' },
    { workspace_id: 'W-3', expected_revision: 0 },
  ]) assert.equal(bind.safeParse(bad).success, false, JSON.stringify(bad))

  const trust = api.trustDirectoryOperation.input
  for (const decision of ['trusted', 'rejected', 'revoked']) {
    assert.equal(trust.safeParse({ workspace_id: 'W-3', expected_revision: 2, decision }).success, true, decision)
  }
  assert.equal(trust.safeParse({ workspace_id: 'W-3', directory_id: 'D-3', expected_revision: 2, decision: 'trusted' }).success, true)
  for (const bad of [
    { workspace_id: 'W-3', expected_revision: 2, decision: 'pending' },
    { workspace_id: 'W-3', expected_revision: 0, decision: 'trusted' },
    { workspace_id: 'W-3', expected_revision: 2, decision: 'trusted', canonical_path: '/host/dir' },
    { workspace_id: 'W-3', expected_revision: 2, decision: 'trusted', directory_id: '' },
  ]) assert.equal(trust.safeParse(bad).success, false, JSON.stringify(bad))

  const policy = api.setIsolationPolicyOperation.input
  for (const isolation_policy of ['parallel', 'serial']) {
    assert.equal(policy.safeParse({ workspace_id: 'W-3', expected_revision: 2, isolation_policy }).success, true)
  }
  for (const bad of [
    { workspace_id: 'W-3', expected_revision: 2, isolation_policy: 'direct' },
    { workspace_id: 'W-3', expected_revision: 2, isolation_policy: 'concurrent' },
    { workspace_id: 'W-3', expected_revision: 0, isolation_policy: 'parallel' },
    { workspace_id: 'W-3', expected_revision: 2, isolation_policy: 'parallel', work_root: '/tmp' },
  ]) assert.equal(policy.safeParse(bad).success, false, JSON.stringify(bad))

  const status = api.directoryStatusOperation
  assert.equal(status.name, 'workspaces.directoryStatus')
  assert.equal(status.kind, 'query')
  assert.equal(status.idempotency, 'none')
  assert.deepEqual(status.input.parse({ workspace_id: 'W-3' }), { workspace_id: 'W-3' })
  assert.equal(status.input.safeParse({ workspace_id: 'W-3', canonical_path: '/host' }).success, false)
  assert.deepEqual(status.output.parse(fixtures.directoryStatus), fixtures.directoryStatus)
  assert.equal(status.output.safeParse({ ...fixtures.directoryStatus, canonical_path: '/host' }).success, false)
  for (const bad of [
    { ...fixtures.directoryStatus, pending_binding: 'no' },
    { ...fixtures.directoryStatus, occupied_workspaces: [{ workspace_id: 'W-9', name: '其他空间', path: '/host' }] },
    { ...fixtures.directoryStatus, occupied_workspaces: Array.from({ length: 17 }, () => ({ workspace_id: 'W-9', name: '其他空间' })) },
  ]) assert.equal(status.output.safeParse(bad).success, false, JSON.stringify(bad))
})

test('local-web directory browsing exposes opaque handles and enforces selection scope', () => {
  const { directoryBrowseRoots, directoryBrowseChild, directorySelectBind, directoryGrant,
    directoryBrowseHttp, directorySelectHttp } = fixtures
  assert.equal(api.browseDirectoriesOperation.name, 'directories.browse')
  assert.equal(api.browseDirectoriesOperation.kind, 'query')
  assert.equal(api.browseDirectoriesOperation.idempotency, 'none')
  assert.deepEqual(api.browseDirectoriesOperation.input.parse({}), {})
  assert.deepEqual(api.browseDirectoriesOperation.output.parse(directoryBrowseRoots), directoryBrowseRoots)
  assert.deepEqual(api.browseDirectoriesOperation.output.parse(directoryBrowseChild), directoryBrowseChild)
  assert.equal(api.browseDirectoriesHttp.operation, api.browseDirectoriesOperation)
  assert.equal(api.browseDirectoriesHttp.method, directoryBrowseHttp.method)
  assert.equal(api.browseDirectoriesHttp.path, directoryBrowseHttp.path)
  assert.equal(api.browseDirectoriesHttp.successStatus, directoryBrowseHttp.successStatus)

  assert.equal(api.selectDirectoryOperation.name, 'directories.select')
  assert.equal(api.selectDirectoryOperation.kind, 'command')
  assert.equal(api.selectDirectoryOperation.idempotency, 'none')
  assert.deepEqual(api.selectDirectoryOperation.input.parse(directorySelectBind), directorySelectBind)
  assert.deepEqual(api.selectDirectoryOperation.input.parse({ handle_id: 'h-1', purpose: 'create' }),
    { handle_id: 'h-1', purpose: 'create' })
  assert.deepEqual(api.selectDirectoryOperation.output.parse(directoryGrant), directoryGrant)
  assert.equal(api.selectDirectoryHttp.operation, api.selectDirectoryOperation)
  assert.equal(api.selectDirectoryHttp.method, directorySelectHttp.method)
  assert.equal(api.selectDirectoryHttp.path, directorySelectHttp.path)
  assert.equal(api.selectDirectoryHttp.successStatus, directorySelectHttp.successStatus)
  assert.deepEqual(api.selectDirectoryHttp.headers.parse(directorySelectHttp.headers), directorySelectHttp.headers)

  for (const bad of [
    { handle_id: 'h-1', purpose: 'bind' },
    { handle_id: 'h-1', purpose: 'create', workspace_id: 'W-3' },
    { handle_id: 'h-1', purpose: 'create', path: 'C:/host/private' },
    { handle_id: 'h-1', purpose: 'create', canonical_path: 'C:/host/private' },
    { handle_id: '', purpose: 'create' },
    { handle_id: 'h 1', purpose: 'create' },
  ]) assert.equal(api.selectDirectoryOperation.input.safeParse(bad).success, false, JSON.stringify(bad))
  assert.equal(api.browseDirectoriesOperation.input.safeParse({ path: 'C:/host/private' }).success, false)
  assert.equal(api.browseDirectoriesOperation.input.safeParse({ handle_id: '' }).success, false)

  for (const bad of [
    { ...directoryBrowseChild, current: { ...directoryBrowseChild.current, canonical_path: 'C:/host/private' } },
    { ...directoryBrowseChild, entries: [{ ...directoryBrowseChild.entries[0], path: 'C:/host/private' }] },
    { ...directoryBrowseChild, entries: Array.from({ length: 257 }, () => directoryBrowseChild.entries[0]) },
    { ...directoryGrant, canonical_path: 'C:/host/private' },
  ]) assert.equal(api.selectDirectoryOperation.output.safeParse(bad).success ||
    api.browseDirectoriesOperation.output.safeParse(bad).success, false)
})

test('workspace changesets expose summaries and relative conflicts without host paths', () => {
  const changes = api.workspaceChangesOperation
  assert.equal(changes.name, 'executions.workspaceChanges')
  assert.equal(changes.kind, 'query')
  assert.equal(changes.idempotency, 'none')
  assert.deepEqual(changes.input.parse(fixtures.workspaceChangesQuery), fixtures.workspaceChangesQuery)
  assert.equal(changes.input.safeParse({ execution_id: 'E-17', task_id: 'T-17' }).success, false)
  assert.deepEqual(changes.output.parse(fixtures.workspaceChangesResult), fixtures.workspaceChangesResult)
  assert.deepEqual(changes.output.parse({ execution_id: 'E-17', changeset: null }), { execution_id: 'E-17', changeset: null })
  assert.deepEqual(api.workspaceChangesSchema.parse(workspaceChanges), workspaceChanges)
  // Directory commands participate in request lookup with workspace-scoped results.
  for (const operation of ['workspaces.bindDirectory', 'workspaces.trustDirectory', 'workspaces.setIsolationPolicy']) {
    const input = { operation, idempotency_key: 'dir-key' }
    assert.deepEqual(api.lookupRequestOperation.input.parse(input), input)
    assert.deepEqual(api.lookupRequestOperation.output.parse({ status: 'found', resource: { operation, workspace_id: 'W-3' } }),
      { status: 'found', resource: { operation, workspace_id: 'W-3' } })
  }
  assert.deepEqual(api.lookupRequestOperation.input.parse(fixtures.changesetLookupInput), fixtures.changesetLookupInput)
  assert.deepEqual(api.lookupRequestOperation.output.parse(fixtures.changesetLookupResult), fixtures.changesetLookupResult)
  for (const bad of [
    { ...fixtures.changesetLookupInput, changeset_id: '' },
    { operation: 'executions.previewWorkspaceChanges', idempotency_key: 'k', changeset_id: 'CS-17' },
  ]) assert.equal(api.lookupRequestOperation.input.safeParse(bad).success, false, JSON.stringify(bad))
  const grant = { grant_id: 'grant-17', display_name: '产品资料', expires_at: '2026-12-15T00:40:00Z' }
  assert.deepEqual(api.directoryGrantViewSchema.parse(grant), grant)
  assert.equal(api.directoryGrantViewSchema.safeParse({ ...grant, canonical_path: '/host/dir' }).success, false)
  assert.deepEqual(api.directoryGrantPurposeSchema.options, ['create', 'bind'])
  assert.deepEqual(api.chooseDirectoryInputSchema.parse({ purpose: 'create' }), { purpose: 'create' })
  assert.deepEqual(api.chooseDirectoryInputSchema.parse({ purpose: 'bind', workspace_id: 'W-3' }),
    { purpose: 'bind', workspace_id: 'W-3' })
  for (const bad of [
    { purpose: 'bind' },
    { purpose: 'create', workspace_id: 'W-3' },
    { purpose: 'create', path: 'C:/host/dir' },
    { purpose: 'bind', workspace_id: 'W-3', canonical_path: '/host/dir' },
    { purpose: 'other' },
  ]) assert.equal(api.chooseDirectoryInputSchema.safeParse(bad).success, false, JSON.stringify(bad))

  // The internal Desktop grant operation accepts only trusted host paths and enforces purpose/workspace pairing.
  const issue = internal.desktopIssueDirectoryGrant
  assert.equal(issue.name, 'directories.issueGrant')
  assert.equal(issue.kind, 'command')
  assert.equal(issue.idempotency, 'none')
  assert.deepEqual(issue.input.parse({ path: 'C:/work/项目', purpose: 'create' }),
    { path: 'C:/work/项目', purpose: 'create' })
  assert.deepEqual(issue.input.parse({ path: 'C:/work/项目', purpose: 'bind', workspace_id: 'W-3' }),
    { path: 'C:/work/项目', purpose: 'bind', workspace_id: 'W-3' })
  assert.deepEqual(issue.output.parse(grant), grant)
  for (const bad of [
    { path: '', purpose: 'create' },
    { path: 'C:/work/项目', purpose: 'bind' },
    { path: 'C:/work/项目', purpose: 'create', workspace_id: 'W-3' },
    { path: 'C:/work/项目', purpose: 'create', canonical_path: '/host/dir' },
    { path: 'C:/work/项目', purpose: 'other' },
  ]) assert.equal(issue.input.safeParse(bad).success, false, JSON.stringify(bad))

  for (const status of ['pending', 'conflicted', 'applying', 'recovery_required', 'applied', 'discarded', 'superseded', 'expired', 'failed']) {
    assert.equal(api.workspaceChangesetStatusSchema.parse(status), status)
  }
  for (const bad of [
    { ...workspaceChanges, status: 'completed' },
    { ...workspaceChanges, summary: { added: 1, modified: 0, deleted: 0, total: 2 } },
    { ...workspaceChanges, conflicts: [{ path: '/host/file.txt', kind: 'modified' }] },
    { ...workspaceChanges, conflicts: [{ path: 'C:/host/file.txt', kind: 'modified' }] },
    { ...workspaceChanges, conflicts: [{ path: 'a/../b.txt', kind: 'modified' }] },
    { ...workspaceChanges, conflicts: [{ path: 'a\\b.txt', kind: 'modified' }] },
    { ...workspaceChanges, conflicts: [{ path: 'summary.csv', kind: 'created' }] },
    { ...workspaceChanges, conflicts: [{ path: 'summary.csv', kind: 'modified', canonical_path: '/host' }] },
    { ...workspaceChanges, work_root: '/tmp/work' },
    { ...workspaceChanges, allowed_actions: ['apply', 'apply'] },
  ]) assert.equal(api.workspaceChangesSchema.safeParse(bad).success, false, JSON.stringify(bad))

  const resolve = api.resolveWorkspaceChangesOperation
  assert.equal(resolve.name, 'executions.resolveWorkspaceChanges')
  assert.equal(resolve.kind, 'command')
  assert.equal(resolve.idempotency, 'required')
  assert.deepEqual(resolve.input.parse(fixtures.resolveWorkspaceChangesInput), fixtures.resolveWorkspaceChangesInput)
  const discard = { changeset_id: 'CS-17', expected_revision: 3, resolution: 'discard' }
  assert.deepEqual(resolve.input.parse(discard), discard)
  for (const bad of [
    { ...discard, resolution: 'cancel' },
    { ...discard, expected_revision: 0 },
    { ...discard, conflicts: [{ path: 'summary.csv', choice: 'overwrite' }], work_root: '/tmp' },
    { ...discard, conflicts: [{ path: 'summary.csv', choice: 'rename' }] },
    { ...discard, conflicts: [{ path: '../summary.csv', choice: 'skip' }] },
    { ...discard, conflicts: [{ path: 'summary.csv', choice: 'skip' }, { path: 'summary.csv', choice: 'overwrite' }] },
    { ...discard, execution_id: 'E-17' },
    { ...fixtures.resolveWorkspaceChangesInput, preview_digest: 'short' },
  ]) assert.equal(resolve.input.safeParse(bad).success, false, JSON.stringify(bad))

  const preview = api.previewWorkspaceChangesOperation
  assert.equal(preview.name, 'executions.previewWorkspaceChanges')
  assert.equal(preview.kind, 'query')
  assert.deepEqual(preview.input.parse(fixtures.previewWorkspaceChangesInput), fixtures.previewWorkspaceChangesInput)
  assert.equal(preview.input.safeParse({ ...fixtures.previewWorkspaceChangesInput, execution_id: 'E-17' }).success, false)
  assert.deepEqual(preview.output.parse(fixtures.workspaceChangePreview), fixtures.workspaceChangePreview)
  assert.equal(preview.output.safeParse({ ...fixtures.workspaceChangePreview, preview_digest: 'short' }).success, false)
  assert.equal(preview.output.safeParse({
    ...fixtures.workspaceChangePreview,
    items: [{ path: 'summary.csv', action: 'keep_both', target_path: '/host/summary (2).csv' }],
  }).success, false)

  const close = api.closeWorkspaceChangesRecoveryOperation
  assert.equal(close.name, 'executions.closeWorkspaceChangesRecovery')
  assert.equal(close.kind, 'command')
  assert.equal(close.idempotency, 'required')
  assert.deepEqual(close.input.parse(fixtures.closeWorkspaceChangesRecoveryInput), fixtures.closeWorkspaceChangesRecoveryInput)
  assert.equal(close.input.safeParse({ ...fixtures.closeWorkspaceChangesRecoveryInput, expected_revision: 0 }).success, false)
})

test('continueTask accepts an optional pending changeset pair and rejects partial pairs', () => {
  const base = fixtures.continue.input
  assert.deepEqual(api.continueTaskSchema.parse(base), base)
  const withPending = { ...base, pending_changeset_id: 'CS-17', pending_changeset_revision: 3 }
  assert.deepEqual(api.continueTaskSchema.parse(withPending), withPending)
  const mvpInput = { ...withPending }
  delete mvpInput.artifact_refs
  assert.deepEqual(api.mvpContinueTaskSchema.parse(mvpInput), mvpInput)
  for (const bad of [
    { ...base, pending_changeset_id: 'CS-17' },
    { ...base, pending_changeset_revision: 3 },
    { ...base, pending_changeset_id: '', pending_changeset_revision: 3 },
    { ...base, pending_changeset_id: 'CS-17', pending_changeset_revision: 0 },
  ]) assert.equal(api.continueTaskSchema.safeParse(bad).success, false, JSON.stringify(bad))
})

test('new directory errors, workspace events and failure phase stay additive', () => {
  for (const code of [
    'DIRECTORY_UNTRUSTED', 'DIRECTORY_UNAVAILABLE', 'DIRECTORY_GRANT_INVALID', 'DIRECTORY_BUSY',
    'WORKSPACE_CONFLICT', 'WORKSPACE_RECOVERY_REQUIRED', 'GIT_UNAVAILABLE',
  ])   assert.ok(api.operationErrorCodes.includes(code), code)
  assert.equal(api.operationHttpStatus.WORKSPACE_RECOVERY_REQUIRED, 409)
  assert.equal(api.operationHttpStatus.DIRECTORY_BUSY, 409)
  assert.match(api.operationErrorMessage('DIRECTORY_BUSY'), /目录.*占用/)
  assert.equal(api.operationErrorMessage('DIRECTORY_BUSY_UNKNOWN'), undefined)
  assert.deepEqual(api.failurePhaseSchema.options, ['preparation', 'execution', 'delivery'])
  assert.equal(api.failurePhaseSchema.safeParse('workspace').success, false)
  assert.equal(api.failurePhaseSchema.parse('preparation'), 'preparation')
  assert.equal(api.failurePhaseSchema.safeParse('startup').success, false)
  // Directory preparation failures reuse the preparation phase with a diagnostic code instead of a workspace phase.
  assert.equal(api.runtimeDiagnosticErrorSchema.safeParse({
    ...fixtures.runtimeDiagnostics.entries[0].error, failure_phase: 'workspace',
  }).success, false)

  const frame = (event_type, payload) => ({
    ...fixtures.finished, event: { ...fixtures.finished.event, event_type, payload },
  })
  const events = [
    ['workspace.directory_bound', fixtures.workspaceDirectoryBound.event.payload],
    ['workspace.directory_trust_changed', { workspace_id: 'W-3', directory_id: 'D-3', trust: 'untrusted', revision: 3 }],
    ['workspace.directory_unavailable', { workspace_id: 'W-3', directory_id: 'D-3', trust: 'missing', revision: 3 }],
    ['task.workspace_ready', { workspace_id: 'W-3', directory_id: 'D-3', resolved_mode: 'staging', revision: 2 }],
    ['execution.changes_ready', fixtures.executionChangesReady.event.payload],
    ['execution.conflict_detected', { changeset_id: 'CS-17', revision: 3, conflict_count: 1 }],
    ['execution.changes_applied', { changeset_id: 'CS-17', revision: 4 }],
    ['execution.changes_recovery_required', fixtures.executionChangesRecoveryRequired.event.payload],
  ]
  for (const [event_type, payload] of events) {
    const sample = frame(event_type, payload)
    assert.deepEqual(api.sessionFrameSchema.parse(sample), sample)
    for (const injected of [{ canonical_path: '/host/dir' }, { work_root: '/tmp/work' }, { path: '/host/file' }]) {
      assert.equal(api.sessionFrameSchema.safeParse(frame(event_type, { ...payload, ...injected })).success, false,
        event_type + ' ' + JSON.stringify(injected))
    }
  }
  for (const [event_type, bad] of [
    ['workspace.directory_bound', { ...fixtures.workspaceDirectoryBound.event.payload, trust: 'revoked' }],
    ['workspace.directory_unavailable', { workspace_id: 'W-3', directory_id: 'D-3', trust: 'trusted', revision: 3 }],
    ['execution.conflict_detected', { changeset_id: 'CS-17', revision: 3, conflict_count: -1 }],
    ['execution.changes_applied', { changeset_id: 'CS-17', revision: 0 }],
    ['execution.changes_recovery_required', { changeset_id: 'CS-17', operation_id: 'OP-17', revision: 0 }],
  ]) assert.equal(api.sessionFrameSchema.safeParse(frame(event_type, bad)).success, false, event_type)
})

test('internal start plans carry the trusted workspace plan while public DTOs stay path-free', () => {
  const legacy = fixtures.workerStart
  assert.deepEqual(internal.workerCommandSchema.parse(legacy), legacy)
  assert.equal(Object.hasOwn(legacy.plan, 'workspace'), false)

  const staged = fixtures.workerStartWorkspace
  assert.deepEqual(internal.workerCommandSchema.parse(staged), staged)
  const workspace = staged.plan.workspace
  assert.deepEqual(Object.keys(workspace).sort(),
    ['access_mode', 'execution_root', 'inputs_root', 'mode', 'output_root', 'work_root'])
  assert.equal(workspace.mode, 'staging')
  assert.equal(workspace.access_mode, 'read_only')
  for (const bad of [
    { mode: 'staging', work_root: 'test-work-root', inputs_root: 'test-inputs-root', output_root: 'test-output-root' },
    { ...workspace, mode: 'direct' },
    { ...workspace, access_mode: 'write_only' },
    { ...workspace, work_root: '' },
    { ...workspace, execution_root: 'test\0root' },
    { ...workspace, inputs_root: 'x'.repeat(4097) },
    { ...workspace, output_root: undefined },
    { ...workspace, extra: 'field' },
  ]) {
    assert.equal(internal.workerCommandSchema.safeParse({
      ...staged, plan: { ...staged.plan, workspace: bad },
    }).success, false, JSON.stringify(bad))
  }
  // Public task views strip unknown fields and never expose host paths through the contract.
  const leaked = {
    ...fixtures.queued, work_root: 'test-work-root', canonical_path: 'test-host-path',
    workspace: workspace,
  }
  const parsed = api.taskViewSchema.parse(leaked)
  assert.equal(Object.hasOwn(parsed, 'work_root'), false)
  assert.equal(Object.hasOwn(parsed, 'canonical_path'), false)
  assert.equal(Object.hasOwn(parsed, 'workspace'), false)
  assert.equal(JSON.stringify(parsed).includes('mofang-data'), false)
  assert.equal(Object.hasOwn(api, 'startPlanSchema'), false)
})
