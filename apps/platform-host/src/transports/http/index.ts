import { randomUUID } from 'node:crypto'
import Fastify, { type FastifyPluginAsync, type FastifyReply, type FastifyRequest } from 'fastify'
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

export interface HttpAppOptions extends HandlerServices {
  routes?: FastifyPluginAsync
  table?: HandlerTable
  resolveSession?: SessionResolver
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

function registerRoute(app: ReturnType<typeof Fastify>, entry: HandlerEntry, mapping: HttpRouteMapping,
  resolveSession?: SessionResolver) {
  const { operation } = entry
  app.route({
    method: mapping.method,
    url: mapping.path,
    schema: {
      operationId: operation.name,
      ...(mapping.params ? { params: mapping.params } : {}),
      ...(mapping.headers ? { headers: mapping.headers } : {}),
      ...(mapping.query ? { querystring: mapping.query } : {}),
      ...(operation.kind === 'command' ? { body: operation.input } : {}),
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
      const query = mapping.query?.safeParse(request.query)
      if ((headers && !headers.success) || (params && !params.success) || (query && !query.success)) {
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
      } else if (params && query) {
        payload = { ...(params.data as Record<string, unknown>), ...(query.data as Record<string, unknown>) }
      } else if (params) {
        payload = params.data
      } else if (query) {
        payload = query.data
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
        const result = await entry.handle(session, input.data, { request_id: requestId, idempotency_key: idempotencyKey })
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
  const { routes, resolveSession, table = createHandlerTable(options) } = options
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
    if (entry.http) registerRoute(app, entry, entry.http, resolveSession)
  }
  if (routes) await app.register(routes)
  await app.ready()
  return app
}
