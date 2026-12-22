// V211-T08 acceptance: real loopback Web entry, cookie sessions, directory handles, grants, binding and trust.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, URL } from 'node:url'
import { TextDecoder } from 'node:util'
import { operationHttpStatus } from '@mofang/contracts/public'
import { startWebServer } from '../../apps/web/dist/server/index.js'
import { createNodeDirectoryHost } from '@mofang/storage/files'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

const requireStorage = createRequire(new URL('../../packages/storage/package.json', import.meta.url))
const Database = requireStorage('better-sqlite3')
const grantInvalid = operationHttpStatus.DIRECTORY_GRANT_INVALID
const rendererRoot = fileURLToPath(new URL('../../apps/web/dist/renderer/', import.meta.url))

async function fixture(t, options = {}) {
  // Windows runners can return 8.3 short names from tmpdir(); the directory host reports
  // canonical long paths, so keep fixture paths canonical for exact path assertions.
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), 'mofang-local-web-')))
  const approved = join(root, 'approved')
  const child = join(approved, 'projects', 'customer')
  const outside = join(root, 'outside')
  await mkdir(child, { recursive: true })
  await mkdir(outside)
  await writeFile(join(root, 'private.txt'), 'host-only-content')
  const server = await startWebServer({
    dataRoot: join(root, 'data'), staticRoot: rendererRoot, browseRoots: [approved], port: 0,
    ...options,
  })
  t.after(async () => {
    await server.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  return { root, approved, child, outside, server }
}

async function sessionFor(server) {
  const response = await request(server, null, '/', { omitOrigin: true })
  assert.equal(response.status, 200)
  assert.match(await response.text(), /<div id="root"><\/div>/)
  const cookies = response.headers.getSetCookie()
  const session = cookies.find(value => value.startsWith('mofang_session='))?.split(';', 1)[0]
  const csrf = cookies.find(value => value.startsWith('mofang_csrf='))?.split(';', 1)[0]?.split('=')[1]
  assert.ok(session)
  assert.ok(csrf)
  assert.match(cookies.join('\n'), /mofang_session=[^;]+;.*HttpOnly/i)
  assert.match(cookies.join('\n'), /mofang_session=[^;]+;.*SameSite=Strict/i)
  return { cookie: session + '; mofang_csrf=' + csrf, csrf }
}

async function request(server, session, path, options = {}) {
  const headers = {
    host: new globalThis.URL(server.url).host,
    ...(options.omitOrigin ? {} : { origin: server.url }),
    ...(session ? { cookie: session.cookie } : {}),
    ...(options.headers ?? {}),
  }
  let body
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  if (options.method === 'POST') {
    headers['x-request-id'] ??= randomUUID()
    headers['idempotency-key'] ??= randomUUID()
    if (session && !Object.hasOwn(options.headers ?? {}, 'x-csrf-token')) headers['x-csrf-token'] = session.csrf
  }
  const url = new globalThis.URL(server.url)
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({
      hostname: url.hostname, port: url.port, path,
      method: options.method ?? 'GET', headers,
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        const setCookies = response.headers['set-cookie']
        resolve({
          status: response.statusCode,
          headers: {
            get: name => response.headers[name.toLowerCase()] ?? null,
            getSetCookie: () => Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [],
          },
          text: async () => text,
        })
      })
    })
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}

async function json(response, status = 200) {
  const body = await response.text()
  assert.equal(response.status, status, body)
  return JSON.parse(body)
}

async function browse(server, session, handleId, expectedStatus = 200) {
  const response = await request(server, session, '/api/v1/directories' + (handleId ? '?handle_id=' + encodeURIComponent(handleId) : ''))
  const body = await response.text()
  assert.equal(response.status, expectedStatus, body)
  return JSON.parse(body)
}

test('loopback Web rejects missing sessions, wrong Host/Origin, cross-site writes and missing CSRF', async t => {
  const { server } = await fixture(t)
  const session = await sessionFor(server)
  const workspaces = await json(await request(server, session, '/api/v1/workspaces?limit=100'))
  assert.equal(workspaces.items.length, 1)
  const anonymous = await request(server, null, '/api/v1/directories')
  assert.equal((await json(anonymous, 401)).code, 'SESSION_EXPIRED')
  for (const headers of [
    { host: 'evil.example' },
    { origin: 'https://evil.example' },
    { 'sec-fetch-site': 'cross-site' },
  ]) {
    const denied = await request(server, session, '/api/v1/directories', { headers })
    assert.equal((await json(denied, 403)).code, 'ACCESS_DENIED')
  }
  const body = fixtures.directorySelectBind
  for (const headers of [
    { origin: 'https://evil.example' },
    { 'x-csrf-token': 'wrong-token' },
    { 'x-csrf-token': '' },
  ]) {
    const denied = await request(server, session, '/api/v1/directories/select', {
      method: 'POST', body, headers,
    })
    assert.equal((await json(denied, 403)).code, 'ACCESS_DENIED')
  }
  const noOrigin = await request(server, session, '/api/v1/directories/select', {
    method: 'POST', body, omitOrigin: true,
  })
  assert.equal((await json(noOrigin, 403)).code, 'ACCESS_DENIED')
  const malformed = await request(server, session, '/api/v1/directories?path=' + encodeURIComponent('C:/private'))
  assert.equal((await json(malformed, 400)).code, 'MALFORMED_REQUEST')
  const stream = await globalThis.fetch(server.url + '/api/v1/events/stream', {
    headers: { cookie: session.cookie, origin: server.url, host: new URL(server.url).host },
  })
  assert.equal(stream.status, 200)
  assert.match(stream.headers.get('content-type'), /text\/event-stream/)
  const reader = stream.body.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /connected/)
  await reader.cancel()
})

test('approved-root browsing stays path-free and handles cannot cross cookie sessions', async t => {
  const { approved, child, outside, server } = await fixture(t)
  const first = await sessionFor(server)
  const second = await sessionFor(server)
  const roots = await browse(server, first)
  assert.equal(roots.entries.length, 1)
  assert.equal(roots.entries[0].display_name, 'approved')
  assert.equal(JSON.stringify(roots).includes(approved), false)
  assert.equal(JSON.stringify(roots).includes('canonical_path'), false)
  const cross = await browse(server, second, roots.entries[0].handle_id, grantInvalid)
  assert.equal(cross.code, 'DIRECTORY_GRANT_INVALID')

  const rootListing = await browse(server, first, roots.entries[0].handle_id)
  assert.equal(rootListing.current.handle_id, roots.entries[0].handle_id)
  assert.equal(rootListing.parent_handle_id, null)
  assert.equal(rootListing.entries.length, 1)
  assert.equal(rootListing.entries[0].display_name, 'projects')
  const projects = await browse(server, first, rootListing.entries[0].handle_id)
  assert.equal(projects.entries[0].display_name, 'customer')
  const customer = await browse(server, first, projects.entries[0].handle_id)
  assert.deepEqual(customer.entries, [])
  assert.equal(customer.current.display_name, 'customer')
  assert.equal(typeof customer.parent_handle_id, 'string')
  const parentAgain = await browse(server, first, customer.parent_handle_id)
  assert.equal(parentAgain.current.display_name, 'projects')
  assert.equal(JSON.stringify(customer).includes(child), false)
  assert.equal(JSON.stringify(customer).includes(outside), false)

  const unknown = await browse(server, first, randomUUID(), grantInvalid)
  assert.equal(unknown.code, 'DIRECTORY_GRANT_INVALID')
})

test('selection exchanges a handle once, then HTTP binding and trust use T02 grant consumption', async t => {
  const { child, root, server } = await fixture(t)
  const session = await sessionFor(server)
  const workspace = await json(await request(server, session, '/api/v1/workspaces', {
    method: 'POST', body: { name: 'Web 目录空间' },
  }))
  const workspaceId = workspace.workspace_id
  let handle = (await browse(server, session)).entries[0].handle_id
  for (let index = 0; index < 2; index++) {
    const listing = await browse(server, session, handle)
    assert.equal(listing.current.display_name, index === 0 ? 'approved' : 'projects')
    handle = listing.entries[0].handle_id
  }
  const selected = await json(await request(server, session, '/api/v1/directories/select', {
    method: 'POST', body: { handle_id: handle, purpose: 'bind', workspace_id: workspaceId },
  }))
  assert.equal(selected.display_name, 'customer')
  assert.equal(JSON.stringify(selected).includes(child), false)
  const replay = await request(server, session, '/api/v1/directories/select', {
    method: 'POST', body: { handle_id: handle, purpose: 'bind', workspace_id: workspaceId },
  })
  assert.equal((await json(replay, grantInvalid)).code, 'DIRECTORY_GRANT_INVALID')
  const bound = await json(await request(server, session, `/api/v1/workspaces/${workspaceId}/directory/bind`, {
    method: 'POST', body: { expected_revision: 0, grant_id: selected.grant_id },
  }))
  assert.equal(bound.directory.kind, 'selected')
  assert.equal(bound.directory.trust, 'untrusted')
  assert.equal(JSON.stringify(bound).includes(child), false)
  const trusted = await json(await request(server, session, `/api/v1/workspaces/${workspaceId}/directory/trust`, {
    method: 'POST', body: { expected_revision: 1, decision: 'trusted' },
  }))
  assert.equal(trusted.directory.trust, 'trusted')
  assert.equal(trusted.revision, 2)
  const grantReuse = await request(server, session, `/api/v1/workspaces/${workspaceId}/directory/bind`, {
    method: 'POST', body: { expected_revision: 2, grant_id: selected.grant_id },
  })
  assert.equal((await json(grantReuse, grantInvalid)).code, 'DIRECTORY_GRANT_INVALID')

  const db = new Database(join(root, 'data', 'mofang.sqlite'), { readonly: true })
  try {
    const evidence = JSON.stringify({
      grants: db.prepare('SELECT * FROM directory_grants').all(),
      events: db.prepare('SELECT * FROM events').all(),
      audit: db.prepare('SELECT * FROM audit_entries').all(),
    })
    assert.equal(evidence.includes(child), false)
    assert.equal(db.prepare('SELECT count(*) AS n FROM directory_grants WHERE consumed_at IS NOT NULL').get().n, 1)
  } finally {
    db.close()
  }
})

test('expired and same-path-replaced directory handles fail closed', async t => {
  const { approved, server } = await fixture(t, { directoryHandleTtlMs: 20 })
  const session = await sessionFor(server)
  const expiring = (await browse(server, session)).entries[0].handle_id
  await delay(40)
  const expired = await browse(server, session, expiring, grantInvalid)
  assert.equal(expired.code, 'DIRECTORY_GRANT_INVALID')

  const stale = (await browse(server, session)).entries[0].handle_id
  const moved = approved + '-moved'
  await rename(approved, moved)
  await mkdir(approved)
  const replaced = await browse(server, session, stale, grantInvalid)
  assert.equal(replaced.code, 'DIRECTORY_GRANT_INVALID')
})

test('Node browser directory host omits symlinks, unapproved roots and files and caps listings', async t => {
  const { approved, outside, root } = await fixture(t)
  for (let index = 0; index < 258; index++) await mkdir(join(approved, 'bulk-' + String(index).padStart(3, '0')))
  await symlink(outside, join(approved, 'escape-link'), process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(join(approved, 'plain.txt'), 'not a directory')
  const host = createNodeDirectoryHost({ browseRoots: [approved] })
  assert.equal(host.roots().length, 1)
  assert.equal(host.roots()[0].canonicalPath, approved)
  const entries = host.listDirectories(approved)
  assert.equal(entries.length, 256)
  assert.equal(entries.some(entry => entry.displayName === 'escape-link'), false)
  assert.equal(entries.some(entry => entry.displayName === 'plain.txt'), false)
  assert.equal(host.contains(approved, outside), false)
  assert.equal(host.contains(approved, join(approved, 'bulk-000')), true)
  assert.equal(host.parentDirectory(approved, approved), undefined)
  assert.equal(entries.every(entry => entry.canonicalPath.startsWith(root)), true)
})
