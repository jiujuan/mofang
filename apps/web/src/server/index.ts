// Local Web server: loopback-only static entry plus the composed platform HTTP API and cookie session.
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FastifyReply } from 'fastify'
import type {} from '@fastify/cookie'
import { localProofPayload } from '@mofang/contracts/internal'
import { workerUnavailable, type DirectoryHostPort, type LocalSession } from '@mofang/platform-core'
import { composeHost, type ComposedHost } from '@mofang/platform-host/compose'
import { createHttpApp, listenLocal } from '@mofang/platform-host/http'
import { createNodeDirectoryHost } from '@mofang/storage/files'

const migrationsDir = fileURLToPath(new URL('../../../../packages/storage/src/sqlite/migrations/', import.meta.url))
const defaultStaticRoot = fileURLToPath(new URL('../renderer/', import.meta.url))
const sessionCookie = 'mofang_session'
const csrfCookie = 'mofang_csrf'
const sessionTtlMs = 12 * 60 * 60_000

export interface WebServerOptions {
  dataRoot?: string
  staticRoot?: string
  browseRoots?: readonly string[]
  directoryHost?: DirectoryHostPort
  directoryHandleTtlMs?: number
  port?: number
}

interface WebSessionRecord {
  session: LocalSession
  csrfToken: string
  expiresAt: number
}

function localSession(host: ComposedHost): LocalSession {
  const account = host.storage.identity.account()
  if (account) {
    return {
      instanceId: account.instanceId, actorId: account.actorId, credentialRef: account.credentialRef,
      authVersion: account.authVersion, securityEpoch: account.securityEpoch,
    }
  }
  const installation = host.installation
  if (!installation) throw new Error('Local Web identity is unavailable')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const proofFields = {
    instanceId: installation.instanceId,
    credentialRef: randomUUID(),
    pending: true,
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  }
  const challengeId = randomUUID()
  const signature = sign(null, Buffer.from(localProofPayload(challengeId, proofFields)), privateKey).toString('base64')
  const session = host.identity.authenticate(challengeId, { ...proofFields, signature })
  if (!session) throw new Error('Local Web identity could not be initialized')
  return session
}

function approvedRoots(explicit?: readonly string[]) {
  if (explicit) return explicit
  const configured = process.env.MOFANG_WEB_DIRECTORY_ROOTS
  if (configured) return configured.split(delimiter).map(part => part.trim()).filter(Boolean)
  return [homedir()]
}

const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
}

export async function startWebServer(options: WebServerOptions = {}) {
  const port = options.port ?? Number(process.env.MOFANG_WEB_PORT ?? 4173)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid local Web port')
  const dataRoot = options.dataRoot ?? process.env.MOFANG_DATA_ROOT ?? join(homedir(), '.mofang-ai', 'web')
  const staticRoot = options.staticRoot ?? defaultStaticRoot
  const listeners = new Set<(sessionId: string) => void>()
  const sessionChanges = {
    subscribe(listener: (sessionId: string) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const host = composeHost({
    dataRoot,
    migrationsDir,
    dispatchEnabled: false,
    directoryHost: options.directoryHost ?? createNodeDirectoryHost({ browseRoots: approvedRoots(options.browseRoots) }),
    ...(options.directoryHandleTtlMs === undefined ? {} : { directoryHandleTtlMs: options.directoryHandleTtlMs }),
    onSessionChanged(sessionId) {
      for (const listener of listeners) listener(sessionId)
    },
    worker: () => ({
      status: () => 'offline',
      attached: () => false,
      attach() {},
      probe: async () => workerUnavailable,
      connection: () => undefined,
      close() {},
    }),
  })
  const baseSession = localSession(host)
  const sessions = new Map<string, WebSessionRecord>()
  function issueSession() {
    const now = Date.now()
    for (const [id, record] of sessions) if (record.expiresAt <= now) sessions.delete(id)
    const id = randomUUID()
    const csrfToken = randomUUID()
    sessions.set(id, { session: baseSession, csrfToken, expiresAt: now + sessionTtlMs })
    return { id, csrfToken }
  }
  function resolveSession(cookie: string | undefined) {
    if (!cookie) return undefined
    const record = sessions.get(cookie)
    if (!record || record.expiresAt <= Date.now()) {
      if (record) sessions.delete(cookie)
      return undefined
    }
    return host.identity.authorize(record.session) ? record.session : undefined
  }
  function attachSessionCookies(reply: FastifyReply) {
    const existingId = reply.request.cookies[sessionCookie]
    const current = resolveSession(existingId)
    const id = current && existingId ? existingId : issueSession().id
    const csrfToken = sessions.get(id)!.csrfToken
    reply.setCookie(sessionCookie, id, {
      httpOnly: true, sameSite: 'strict', path: '/', maxAge: sessionTtlMs / 1000,
    })
    reply.setCookie(csrfCookie, csrfToken, {
      httpOnly: false, sameSite: 'strict', path: '/', maxAge: sessionTtlMs / 1000,
    })
  }
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  const allowedOrigins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`]
  const app = await createHttpApp({
    platform: host.platform,
    catalog: host.catalog,
    tasks: host.tasks,
    artifacts: { delivery: host.delivery, tickets: host.tickets },
    inputs: host.inputs,
    grants: host.grants,
    directories: host.directorySelection,
    tools: host.tools,
    approvals: host.approvals,
    runtime: host.runtime,
    workbench: host.workbench,
    resolveSession(request) {
      const cookie = request.cookies[sessionCookie]
      return resolveSession(cookie)
    },
    security: {
      allowedHosts,
      allowedOrigins,
      sessionCookie,
      csrfCookie,
    },
    sessionChanges,
    routes: async routes => {
      routes.get('/api/v1/web/session', async request => {
        const cookie = request.cookies[sessionCookie]
        const session = resolveSession(cookie)
        if (!session) return { ok: false }
        return { ok: true }
      })
      routes.get('/', async (_request, reply) => {
        attachSessionCookies(reply)
        try {
          const body = await readFile(resolve(staticRoot, 'index.html'))
          return reply.type('text/html; charset=utf-8').send(body)
        } catch {
          return reply.code(503).type('text/plain; charset=utf-8').send('Web assets are not built. Run pnpm build:web.')
        }
      })
      routes.get('/index.html', async (_request, reply) => {
        attachSessionCookies(reply)
        try {
          const body = await readFile(resolve(staticRoot, 'index.html'))
          return reply.type('text/html; charset=utf-8').send(body)
        } catch {
          return reply.code(503).type('text/plain; charset=utf-8').send('Web assets are not built. Run pnpm build:web.')
        }
      })
      routes.get('/assets/*', async (request, reply) => {
        const relative = (request.params as Record<string, string | undefined>)['*']
        if (!relative) return reply.code(404).send()
        const filename = resolve(staticRoot, 'assets', relative)
        if (!filename.startsWith(resolve(staticRoot, 'assets') + sep)) return reply.code(404).send()
        try {
          const body = await readFile(filename)
          const extension = filename.slice(filename.lastIndexOf('.'))
          return reply.type(mimeTypes[extension] ?? 'application/octet-stream').send(body)
        } catch {
          return reply.code(404).send()
        }
      })
    },
  })
  await listenLocal(app, { port, host: '127.0.0.1' })
  const address = app.server.address()
  const boundPort = address && typeof address === 'object' ? address.port : port
  if (port === 0) {
    allowedHosts.splice(0, allowedHosts.length, `127.0.0.1:${boundPort}`, `localhost:${boundPort}`)
    allowedOrigins.splice(0, allowedOrigins.length, `http://127.0.0.1:${boundPort}`, `http://localhost:${boundPort}`)
  }
  return {
    app,
    host,
    url: `http://127.0.0.1:${boundPort}`,
    async close() {
      await app.close()
      host.worker.close()
      host.storage.close()
      sessions.clear()
      listeners.clear()
    },
  }
}
