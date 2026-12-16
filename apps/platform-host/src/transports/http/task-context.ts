// HTTP route for tasks.context: validates path and query selectors, then returns the read-only provenance projection.
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  apiErrorSchema, operationFailure, taskContextHttp, type OperationErrorCode,
  type TaskContextInput, type TaskContextResult,
} from '@mofang/contracts/public'
import { type LocalSession } from '@mofang/platform-core'
import { asRoutePlatformError } from './platform-error.js'

export interface TaskContextRouteDeps {
  taskContext?: (session: LocalSession, input: TaskContextInput) => TaskContextResult
  resolveSession?: (request: FastifyRequest) => LocalSession | undefined | Promise<LocalSession | undefined>
}

const contextParamsSchema = z.object({ task_id: z.string().regex(/^\S+$/) })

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

export function createTaskContextRoutes(deps: TaskContextRouteDeps = {}): FastifyPluginAsync {
  const { operation, method, path, successStatus } = taskContextHttp
  const errorResponse = {
    400: apiErrorSchema, 401: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema,
  }
  return async app => {
    app.route({
      method,
      url: path,
      schema: {
        operationId: operation.name,
        params: contextParamsSchema,
        querystring: taskContextHttp.query,
        response: { [successStatus]: operation.output, ...errorResponse },
      },
      async handler(request, reply) {
        // Queries may omit the request header, so a diagnostic id is minted instead of echoing an empty value.
        const header = request.headers['x-request-id']
        const requestId = typeof header === 'string' && /^\S+$/.test(header) ? header : randomUUID()
        const params = contextParamsSchema.safeParse(request.params)
        const query = taskContextHttp.query.safeParse(request.query)
        if (!params.success || !query.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
        const input = operation.input.safeParse({ task_id: params.data.task_id, ...query.data })
        if (!input.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
        if (!deps.taskContext) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
          return reply.code(successStatus).send(operation.output.parse(deps.taskContext(session, input.data)))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, requestId, failure.code)
          return sendError(reply, requestId, 'INTERNAL_ERROR')
        }
      },
    })
  }
}
