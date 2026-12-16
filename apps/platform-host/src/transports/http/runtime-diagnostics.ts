// HTTP route for runtime.diagnostics: read-only sanitized summaries with fail-closed capability checks.
import { randomUUID } from 'node:crypto'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  apiErrorSchema, operationFailure, runtimeDiagnosticsHttp, type OperationErrorCode,
  type RuntimeDiagnosticSelector, type RuntimeDiagnosticsResult,
} from '@mofang/contracts/public'
import { type LocalSession } from '@mofang/platform-core'
import { asRoutePlatformError } from './platform-error.js'

export interface RuntimeDiagnosticsRouteDeps {
  runtimeDiagnostics?: (session: LocalSession, input: RuntimeDiagnosticSelector) => RuntimeDiagnosticsResult
  resolveSession?: (request: FastifyRequest) => LocalSession | undefined | Promise<LocalSession | undefined>
}

const httpStatusByCode: Partial<Record<OperationErrorCode, number>> = {
  MALFORMED_REQUEST: 400,
  SESSION_EXPIRED: 401,
  ACCESS_DENIED: 403,
  CAPABILITY_REQUIRED: 403,
  RESOURCE_NOT_FOUND: 404,
  INTERNAL_ERROR: 500,
}

function sendError(reply: FastifyReply, requestId: string, code: OperationErrorCode) {
  const failure = operationFailure(requestId, requestId, code, 'platform', false)
  if (!failure.ok) return reply.code(httpStatusByCode[code] ?? 500).send(failure.error)
  return reply.code(500).send(failure)
}

export function createRuntimeDiagnosticsRoutes(deps: RuntimeDiagnosticsRouteDeps = {}): FastifyPluginAsync {
  const { operation, method, path, query, successStatus } = runtimeDiagnosticsHttp
  const errorResponse = {
    400: apiErrorSchema, 401: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema,
  }
  return async app => {
    app.route({
      method,
      url: path,
      schema: {
        operationId: operation.name,
        querystring: query,
        response: { [successStatus]: operation.output, ...errorResponse },
      },
      async handler(request, reply) {
        const header = request.headers['x-request-id']
        const requestId = typeof header === 'string' && /^\S+$/.test(header) ? header : randomUUID()
        const parsed = query.safeParse(request.query)
        if (!parsed.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
        const input = operation.input.safeParse(parsed.data)
        if (!input.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
        if (!deps.runtimeDiagnostics) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
          return reply.code(successStatus).send(operation.output.parse(deps.runtimeDiagnostics(session, input.data)))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, requestId, failure.code)
          return sendError(reply, requestId, 'INTERNAL_ERROR')
        }
      },
    })
  }
}
