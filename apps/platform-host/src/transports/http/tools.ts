// HTTP route for tools.list: read-only catalog summaries with fail-closed capability checks.
import { randomUUID } from 'node:crypto'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  apiErrorSchema, operationFailure, toolsListHttp, type OperationErrorCode, type OperationInput, type ToolSummary,
} from '@mofang/contracts/public'
import { type LocalSession } from '@mofang/platform-core'
import { asRoutePlatformError } from './platform-error.js'

export interface ToolRouteDeps {
  listTools?: (session: LocalSession, input: OperationInput<typeof toolsListHttp.operation>) => { items: ToolSummary[] }
  resolveSession?: (request: FastifyRequest) => LocalSession | undefined | Promise<LocalSession | undefined>
}

const httpStatusByCode: Partial<Record<OperationErrorCode, number>> = {
  MALFORMED_REQUEST: 400,
  SESSION_EXPIRED: 401,
  ACCESS_DENIED: 403,
  ROLE_FORBIDDEN: 403,
  CAPABILITY_REQUIRED: 403,
  INTERNAL_ERROR: 500,
}

function sendError(reply: FastifyReply, requestId: string, code: OperationErrorCode) {
  const failure = operationFailure(requestId, requestId, code, 'platform', false)
  if (!failure.ok) return reply.code(httpStatusByCode[code] ?? 500).send(failure.error)
  return reply.code(500).send(failure)
}

export function createToolRoutes(deps: ToolRouteDeps = {}): FastifyPluginAsync {
  const { operation, method, path, successStatus } = toolsListHttp
  const errorResponse = {
    400: apiErrorSchema, 401: apiErrorSchema, 403: apiErrorSchema, 500: apiErrorSchema,
  }
  return async app => {
    app.route({
      method,
      url: path,
      schema: {
        operationId: operation.name,
        querystring: operation.input,
        response: { [successStatus]: operation.output, ...errorResponse },
      },
      async handler(request, reply) {
        const header = request.headers['x-request-id']
        const requestId = typeof header === 'string' && /^\S+$/.test(header) ? header : randomUUID()
        const input = operation.input.safeParse(request.query)
        if (!input.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
        if (!deps.listTools) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
          return reply.code(successStatus).send(operation.output.parse(deps.listTools(session, input.data)))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, requestId, failure.code)
          return sendError(reply, requestId, 'INTERNAL_ERROR')
        }
      },
    })
  }
}
