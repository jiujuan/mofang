// Contract tests for workspace archive/restore commands and truncated artifact previews.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as api from '@mofang/contracts/public'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

const { archiveWorkspace, archiveWorkspaceHttp, restoreWorkspace, restoreWorkspaceHttp, workspaceArchived, workspaceLegacy } = fixtures

test('workspaces.archive and workspaces.restore map revision-guarded commands to HTTP endpoints', () => {
  for (const [operation, sample, http, fixtureHttp] of [
    [api.archiveWorkspaceOperation, archiveWorkspace, api.archiveWorkspaceHttp, archiveWorkspaceHttp],
    [api.restoreWorkspaceOperation, restoreWorkspace, api.restoreWorkspaceHttp, restoreWorkspaceHttp],
  ]) {
    assert.equal(operation.name, sample.operation)
    assert.equal(operation.kind, 'command')
    assert.equal(operation.idempotency, 'required')
    assert.deepEqual(operation.input.parse(sample.input), sample.input)
    assert.equal(http.operation, operation)
    assert.equal(http.method, fixtureHttp.method)
    assert.equal(http.path, fixtureHttp.path)
    assert.equal(http.successStatus, fixtureHttp.successStatus)
    const headers = http.headers.parse(fixtureHttp.headers)
    assert.equal(headers['x-request-id'], sample.request_id)
    assert.equal(headers['idempotency-key'], sample.idempotency_key)
    assert.deepEqual(http.params.parse({ workspace_id: sample.input.workspace_id }), { workspace_id: sample.input.workspace_id })
    const request = (operation === api.archiveWorkspaceOperation ? api.archiveWorkspaceRequestSchema : api.restoreWorkspaceRequestSchema)
      .parse(sample)
    assert.equal(request.request_id, sample.request_id)
    assert.equal(request.idempotency_key, sample.idempotency_key)
    assert.deepEqual(request.input, sample.input)
    for (const bad of [
      { ...sample.input, workspace_id: 'W 3' },
      { ...sample.input, expected_revision: 0 },
      { ...sample.input, expected_revision: 1.5 },
      { ...sample.input, owner_id: 'U-1' },
      { ...sample.input, name: '新名称' },
    ]) {
      assert.equal(operation.input.safeParse(bad).success, false, JSON.stringify(bad))
    }
    for (const bad of [
      { ...sample, request_id: undefined },
      { ...sample, idempotency_key: '' },
    ]) {
      assert.equal(operation === api.archiveWorkspaceOperation
        ? api.archiveWorkspaceRequestSchema.safeParse(bad).success
        : api.restoreWorkspaceRequestSchema.safeParse(bad).success, false)
    }
  }
  assert.notEqual(api.archiveWorkspaceHttp.path, api.restoreWorkspaceHttp.path)
})

test('archive projections add archived_at without breaking legacy workspace readers', () => {
  assert.deepEqual(api.workspaceSchema.parse(workspaceArchived), workspaceArchived)
  assert.equal(typeof workspaceArchived.archived_at, 'string')
  assert.deepEqual(api.workspaceSchema.parse(workspaceLegacy), workspaceLegacy)
  assert.equal(Object.hasOwn(workspaceLegacy, 'archived_at'), false)
  assert.equal(api.workspaceSchema.parse({ ...workspaceLegacy, archived_at: null }).archived_at, null)
  for (const bad of [
    { ...workspaceArchived, archived_at: 'yesterday' },
    { ...workspaceArchived, archived_at: 1 },
  ]) {
    assert.equal(api.workspaceSchema.safeParse(bad).success, false)
  }
  const listItem = { ...workspaceArchived, task_count: 1, delivered_count: 0 }
  assert.deepEqual(api.listWorkspacesOperation.output.parse({
    items: [listItem], next_cursor: null,
  }).items[0], listItem)
})

test('archive lifecycle errors are additive with conflict status codes', () => {
  for (const code of ['WORKSPACE_ARCHIVED', 'WORKSPACE_STATE_CONFLICT']) {
    assert.equal(api.apiErrorSchema.safeParse({ ...fixtures.workspaceArchiveConflict, code }).success, true)
    assert.equal(api.operationHttpStatus[code], 409)
  }
  assert.equal(api.apiErrorSchema.safeParse({ ...fixtures.workspaceArchiveConflict, code: 'MISSING_ARCHIVE_CODE' }).success, true)
})

test('truncated previews and .log / .text kinds are accepted by the preview contract', () => {
  assert.deepEqual(api.artifactPreviewSchema.parse(fixtures.artifactPreviewTruncated), fixtures.artifactPreviewTruncated)
  assert.equal(api.artifactPreviewSchema.parse(fixtures.artifactPreview).truncated, undefined)
  assert.equal(api.artifactPreviewSchema.safeParse({ ...fixtures.artifactPreview, truncated: 'yes' }).success, false)
  assert.equal(api.artifactPreviewKindFor('server.log', 'text/plain'), 'text')
  assert.equal(api.artifactPreviewKindFor('notes.text', 'text/plain'), 'text')
  assert.equal(api.artifactPreviewKindFor('server.log', 'text/markdown'), undefined)
})
