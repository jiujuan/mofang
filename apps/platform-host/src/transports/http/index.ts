import { randomUUID } from 'node:crypto'
import Fastify, { type FastifyPluginAsync, type FastifyReply, type FastifyRequest } from 'fastify'
import { z } from 'zod/v4'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import multipart from '@fastify/multipart'
import { fastifySSE } from '@fastify/sse'
import swagger from '@fastify/swagger'
import websocket from '@fastify/websocket'
import {
  jsonSchemaTransform, jsonSchemaTransformObject, serializerCompiler,
  validatorCompiler, type ZodTypeProvider,
} from 'fastify-type-provider-zod'
import {
  apiErrorSchema, healthResponseSchema, operationFailure, operationHttpStatus,
  type OperationErrorCode,
} from '@mofang/contracts/public'
import { asPlatformError, type LocalSession } from '@mofang/platform-core'
import {
  createHandlerTable, type HandlerEntry, type HandlerServices, type HandlerTable, type HttpRouteMapping,
} from '../../handlers.js'

// Typed business failures are returned by their route. Only unexpected exceptions land here.
const clientErrorCodes = new Map([
  [401, 'SESSION_EXPIRED'], [403, 'ACCESS_DENIED'], [404, 'RESOURCE_NOT_FOUND'],
  [413, 'INPUT_TOO_LARGE'], [422, 'INPUT_INVALID'], [429, 'RATE_LIMITED'],
])

export type SessionResolver = (request: FastifyRequest) => LocalSession | undefined | Promise<LocalSession | undefined>

export interface HttpSecurityOptions {
  allowedHosts: readonly string[]
  allowedOrigins: readonly string[]
  sessionCookie?: string
  csrfCookie?: string
  csrfHeader?: string
}

export interface SessionChangeSource {
  subscribe(listener: (sessionId: string) => void): () => void
}

export interface HttpAppOptions extends HandlerServices {
  routes?: FastifyPluginAsync
  table?: HandlerTable
  resolveSession?: SessionResolver
  security?: HttpSecurityOptions
  sessionChanges?: SessionChangeSource
}

const errorResponse = {
  400: apiErrorSchema, 401: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema,
  409: apiErrorSchema, 422: apiErrorSchema, 500: apiErrorSchema,
}

function requestIdOf(request: FastifyRequest) {
  const header = request.headers['x-request-id']
  return typeof header === 'string' && /^\S+$/.test(header) ? header : randomUUID()
}

function sendError(reply: FastifyReply, requestId: string, code: OperationErrorCode,
  fieldErrors?: readonly { field: string; code: string }[]) {
  const failure = operationFailure(requestId, requestId, code, 'platform', false, fieldErrors)
  if (!failure.ok) return reply.code(operationHttpStatus[code]).send(failure.error)
  return reply.code(500).send(failure)
}

function requestGuard(request: FastifyRequest, security: HttpSecurityOptions) {
  const host = request.headers.host
  if (typeof host !== 'string' || !security.allowedHosts.some(allowed => allowed.toLowerCase() === host.toLowerCase())) {
    return false
  }
  const origin = request.headers.origin
  const fetchSite = request.headers['sec-fetch-site']
  if (fetchSite === 'cross-site') return false
  if (origin !== undefined && (typeof origin !== 'string' ||
      !security.allowedOrigins.some(allowed => allowed === origin))) return false
  if (request.method === 'POST') {
    if (typeof origin !== 'string' || !security.allowedOrigins.some(allowed => allowed === origin)) return false
    const cookieName = security.csrfCookie ?? 'mofang_csrf'
    const headerName = security.csrfHeader ?? 'x-csrf-token'
    const cookies = request.cookies as Record<string, string | undefined>
    const expected = cookies[cookieName]
    const supplied = request.headers[headerName]
    if (!expected || typeof supplied !== 'string' || supplied !== expected) return false
  }
  return true
}

function querySchema(schema?: z.ZodType) {
  if (!(schema instanceof z.ZodObject)) return schema
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([key, field]) => {
    const inner = field instanceof z.ZodOptional ? field.unwrap() : field
    if (inner instanceof z.ZodNumber) {
      return [key, z.preprocess(value => typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
        ? Number(value) : value, field)]
    }
    if (inner instanceof z.ZodBoolean) {
      return [key, z.preprocess(value => value === 'true' ? true : value === 'false' ? false : value, field)]
    }
    return [key, field]
  }))
  return schema.safeExtend(shape)
}

function commandBodySchema(operation: HandlerEntry['operation'], params?: z.ZodType) {
  const input = operation.input
  if (!(input instanceof z.ZodObject) || !(params instanceof z.ZodObject)) return input
  // Path selectors satisfy these fields; when repeated in the body the handler still rejects mismatches.
  const optional = Object.fromEntries(Object.keys(params.shape)
    .filter(key => key in input.shape)
    .map(key => [key, input.shape[key]!.optional()]))
  return input.safeExtend(optional)
}

function registerRoute(app: ReturnType<typeof Fastify>, entry: HandlerEntry, mapping: HttpRouteMapping,
  resolveSession: SessionResolver | undefined, security: HttpSecurityOptions | undefined) {
  const { operation } = entry
  const query = querySchema(mapping.query)
  app.route({
    method: mapping.method,
    url: mapping.path,
    schema: {
      operationId: operation.name,
      ...(mapping.params ? { params: mapping.params } : {}),
      ...(mapping.headers ? { headers: mapping.headers } : {}),
      ...(query ? { querystring: query } : {}),
      ...(operation.kind === 'command' ? { body: commandBodySchema(operation, mapping.params) } : {}),
      response: { [mapping.successStatus]: operation.output, ...errorResponse },
    },
    async handler(request: FastifyRequest, reply: FastifyReply) {
      const headers = mapping.headers?.safeParse(request.headers)
      let requestId = requestIdOf(request)
      if (headers?.success) {
        const value = (headers.data as Record<string, unknown>)['x-request-id']
        if (typeof value === 'string') requestId = value
      }
      const params = mapping.params?.safeParse(request.params)
      const parsedQuery = query?.safeParse(request.query)
      if ((headers && !headers.success) || (params && !params.success) || (parsedQuery && !parsedQuery.success)) {
        return sendError(reply, requestId, 'MALFORMED_REQUEST')
      }
      const body = request.body && typeof request.body === 'object' ? request.body as Record<string, unknown> : {}
      let payload: unknown
      if (operation.kind === 'command') {
        if (params) {
          // Path selectors must agree with any identifier the body repeats.
          const conflict = Object.entries(params.data as Record<string, unknown>)
            .filter(([key, value]) => key in body && body[key] !== value)
            .map(([key]) => ({ field: key, code: 'path_mismatch' }))
          if (conflict.length > 0) return sendError(reply, requestId, 'MALFORMED_REQUEST', conflict)
          payload = { ...body, ...(params.data as Record<string, unknown>) }
        } else {
          payload = request.body
        }
      } else if (params && parsedQuery) {
        payload = { ...(params.data as Record<string, unknown>), ...(parsedQuery.data as Record<string, unknown>) }
      } else if (params) {
        payload = params.data
      } else if (parsedQuery) {
        payload = parsedQuery.data
      } else {
        payload = request.query
      }
      const input = operation.input.safeParse(payload)
      if (!input.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
      if (!entry.handle) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
      try {
        const session = await resolveSession?.(request)
        if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
        let idempotencyKey = ''
        if (headers?.success) {
          const value = (headers.data as Record<string, unknown>)['idempotency-key']
          if (typeof value === 'string') idempotencyKey = value
        }
        const sessionCookie = security?.sessionCookie ?? 'mofang_session'
        const cookies = request.cookies as Record<string, string | undefined> | undefined
        const sessionRef = cookies?.[sessionCookie]
        const result = await entry.handle(session, input.data, {
          request_id: requestId, idempotency_key: idempotencyKey,
          ...(sessionRef ? { session_ref: sessionRef } : {}),
        })
        return reply.code(mapping.successStatus).send(operation.output.parse(result))
      } catch (error) {
        const failure = asPlatformError(error)
        if (failure) return sendError(reply, requestId, failure.code, failure.fieldErrors)
        return sendError(reply, requestId, 'INTERNAL_ERROR')
      }
    },
  })
}

// This factory can be injected in tests or exported to OpenAPI without binding a port.
// Routes are generated from the same static handler table the desktop dispatcher uses.
export async function createHttpApp(options: HttpAppOptions = {}) {
  const { routes, resolveSession, table = createHandlerTable(options), security, sessionChanges } = options
  const app = Fastify()
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  app.setErrorHandler((error, _request, reply) => {
    // Never echo unknown keys, input values or serializer diagnostics.
    const cause = error && typeof error === 'object' ? error : {}
    const status = 'statusCode' in cause && typeof cause.statusCode === 'number'
      && Number.isInteger(cause.statusCode) && cause.statusCode >= 400 && cause.statusCode < 500
      ? cause.statusCode : 500
    const code = clientErrorCodes.get(status) ?? (status === 500 ? 'INTERNAL_ERROR' : 'MALFORMED_REQUEST')
    return reply.code(status).send(apiErrorSchema.parse({
      code,
      phase: status === 500 ? 'response' : 'request',
      message: status === 500 ? '平台暂时无法返回结果，请核对操作状态。' : '请求未完成，请检查请求状态。',
      diagnostic_id: randomUUID(),
    }))
  })
  await app.register(swagger, {
    openapi: { openapi: '3.1.0', info: { title: 'Mofang', version: '1.0.0' } },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  })
  await app.register(cookie)
  if (security) {
    // Cookie parsing is registered first so CSRF checks can read the signed-in browser session cookies.
    app.addHook('onRequest', async (request, reply) => {
      if (requestGuard(request, security)) return
      return sendError(reply, requestIdOf(request), 'ACCESS_DENIED')
    })
  }
  await app.register(rateLimit, { max: 100, timeWindow: '1 minute' })
  await app.register(multipart)
  await app.register(websocket)
  await app.register(fastifySSE)
  app.withTypeProvider<ZodTypeProvider>().get('/health', {
    schema: {
      operationId: 'health',
      response: { 200: healthResponseSchema },
    },
  }, async () => ({ ok: true as const }))
  for (const entry of table) {
    if (entry.http) registerRoute(app, entry, entry.http, resolveSession, security)
  }
  const events = table.find(entry => entry.operation.name === 'sessions.events')
  if (sessionChanges) {
    app.get('/api/v1/events/stream', async (request, reply) => {
      const session = await resolveSession?.(request)
      if (!session) return sendError(reply, requestIdOf(request), 'SESSION_EXPIRED')
      reply.hijack()
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      reply.raw.write(': connected\n\n')
      const unsubscribe = sessionChanges.subscribe(sessionId => {
        reply.raw.write(`data: ${JSON.stringify({ session_id: sessionId })}\n\n`)
      })
      const heartbeat = setInterval(() => reply.raw.write(': heartbeat\n\n'), 15_000)
      request.raw.once('close', () => {
        clearInterval(heartbeat)
        unsubscribe()
      })
    })
  }
  if (events?.handle) {
    app.get('/api/v1/sessions/:session_id/events/stream', async (request, reply) => {
      const sessionId = (request.params as { session_id?: unknown }).session_id
      if (typeof sessionId !== 'string' || !/^\S+$/.test(sessionId)) return sendError(reply, requestIdOf(request), 'MALFORMED_REQUEST')
      const session = await resolveSession?.(request)
      if (!session) return sendError(reply, requestIdOf(request), 'SESSION_EXPIRED')
      reply.hijack()
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      reply.raw.write(': connected\n\n')
      const unsubscribe = sessionChanges?.subscribe(changed => {
        if (changed === sessionId) reply.raw.write(`data: ${JSON.stringify({ session_id: sessionId })}\n\n`)
      })
      const heartbeat = setInterval(() => reply.raw.write(': heartbeat\n\n'), 15_000)
      request.raw.once('close', () => {
        clearInterval(heartbeat)
        unsubscribe?.()
      })
    })
  }
  if (routes) await app.register(routes)
  await app.ready()
  return app
}

// Local Web entrypoints may bind only to loopback. Keeping this next to the HTTP factory prevents
// accidental exposure of cookie-authenticated directory APIs on external interfaces.
export async function listenLocal(app: ReturnType<typeof Fastify>, options: { port: number; host?: string } = { port: 0 }) {
  const host = options.host ?? '127.0.0.1'
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw new Error('Local Web must listen on a loopback address')
  return app.listen({ host, port: options.port })
}
