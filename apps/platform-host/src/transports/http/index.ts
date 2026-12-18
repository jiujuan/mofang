import { randomUUID } from 'node:crypto'
import Fastify, { type FastifyPluginAsync } from 'fastify'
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
import { apiErrorSchema, healthResponseSchema } from '@mofang/contracts/public'
import { createTaskRetryRoutes, type TaskRetryRouteDeps } from './task-retry.js'
import { createTaskContextRoutes, type TaskContextRouteDeps } from './task-context.js'
import { createRuntimeDiagnosticsRoutes, type RuntimeDiagnosticsRouteDeps } from './runtime-diagnostics.js'
import { createIdentityRoutes, type IdentityRouteDeps } from './identity.js'
import { createToolRoutes, type ToolRouteDeps } from './tools.js'
import { createApprovalRoutes, type ApprovalRouteDeps } from './approvals.js'

// Typed business failures are returned by their route. Only unexpected exceptions land here.
const clientErrorCodes = new Map([
  [401, 'SESSION_EXPIRED'], [403, 'ACCESS_DENIED'], [404, 'RESOURCE_NOT_FOUND'],
  [413, 'INPUT_TOO_LARGE'], [422, 'INPUT_INVALID'], [429, 'RATE_LIMITED'],
])

// This factory can be injected in tests or exported to OpenAPI without binding a port.
// The retry command is always registered; hosts inject the session resolver and task service.
export async function createHttpApp(routes?: FastifyPluginAsync, taskRetry?: TaskRetryRouteDeps,
  taskContext?: TaskContextRouteDeps, runtimeDiagnostics?: RuntimeDiagnosticsRouteDeps,
  identity?: IdentityRouteDeps, tools?: ToolRouteDeps, approvals?: ApprovalRouteDeps) {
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
  await app.register(createTaskRetryRoutes(taskRetry))
  await app.register(createTaskContextRoutes(taskContext))
  await app.register(createRuntimeDiagnosticsRoutes(runtimeDiagnostics))
  await app.register(createIdentityRoutes(identity))
  await app.register(createToolRoutes(tools))
  await app.register(createApprovalRoutes(approvals))
  if (routes) await app.register(routes)
  await app.ready()
  return app
}

export { createTaskRetryRoutes, type TaskRetryRouteDeps } from './task-retry.js'
export { createTaskContextRoutes, type TaskContextRouteDeps } from './task-context.js'
export { createRuntimeDiagnosticsRoutes, type RuntimeDiagnosticsRouteDeps } from './runtime-diagnostics.js'
export { createIdentityRoutes, type IdentityRouteDeps } from './identity.js'
export { createToolRoutes, type ToolRouteDeps } from './tools.js'
export { createApprovalRoutes, type ApprovalRouteDeps } from './approvals.js'
