// HTTP route for tasks.retry: validates path, headers and body, then maps platform errors to HTTP statuses
// so the retry command can be exercised outside Electron once the host wires a session and task service.
import { z } from 'zod/v4'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  apiErrorSchema, operationFailure, retryTaskHttp, type OperationErrorCode, type RetryTaskInput,
  type RetryTaskReceipt,
} from '@mofang/contracts/public'
import { type LocalSession } from '@mofang/platform-core'
import { asRoutePlatformError } from './platform-error.js'

export interface TaskRetryRouteDeps {
  retryTask?: (session: LocalSession, input: RetryTaskInput, metadata: {
    request_id: string; idempotency_key: string
  }) => Promise<RetryTaskReceipt>
  resolveSession?: (request: FastifyRequest) => LocalSession | undefined | Promise<LocalSession | undefined>
}

const retryParamsSchema = z.object({ task_id: z.string().regex(/^\S+$/), turn_id: z.string().regex(/^\S+$/) })

const httpStatusByCode: Partial<Record<OperationErrorCode, number>> = {
  MALFORMED_REQUEST: 400,
  SESSION_EXPIRED: 401,
  ACCESS_DENIED: 403,
  CAPABILITY_REQUIRED: 403,
  RESOURCE_NOT_FOUND: 404,
  REVISION_CONFLICT: 409,
  EXECUTION_MISMATCH: 409,
  EXECUTION_NOT_RETRYABLE: 409,
  KEY_CONFLICT: 409,
  TURN_NOT_SETTLED: 409,
  TURN_AWAITING_CONFIRMATION: 409,
  VERSION_CHANGED: 409,
  INVALID_MODEL_BINDING: 409,
  MODEL_ACCESS_RESTRICTED: 409,
  INPUT_REF_UNAVAILABLE: 422,
  INPUT_INVALID: 422,
  INPUT_TOO_MANY: 422,
  INPUT_TOO_LARGE: 422,
  INPUT_UNSUPPORTED_TYPE: 422,
  INPUT_NAME_CONFLICT: 422,
}

function sendError(reply: FastifyReply, requestId: string, code: OperationErrorCode,
  fieldErrors?: readonly { field: string; code: string }[]) {
  const failure = operationFailure(requestId, requestId, code, 'platform', false, fieldErrors)
  if (!failure.ok) {
    return reply.code(httpStatusByCode[code] ?? 500).send(failure.error)
  }
  return reply.code(500).send(failure)
}

export function createTaskRetryRoutes(deps: TaskRetryRouteDeps = {}): FastifyPluginAsync {
  const { operation, method, path, successStatus } = retryTaskHttp
  const errorResponse = { 400: apiErrorSchema, 401: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema,
    409: apiErrorSchema, 422: apiErrorSchema, 500: apiErrorSchema }
  return async app => {
    app.route({
      method,
      url: path,
      schema: {
        operationId: operation.name,
        params: retryParamsSchema,
        headers: retryTaskHttp.headers,
        body: operation.input,
        response: { [successStatus]: operation.output, ...errorResponse },
      },
      async handler(request, reply) {
        const fallbackId = typeof request.headers['x-request-id'] === 'string' ? request.headers['x-request-id'] : ''
        const params = retryParamsSchema.safeParse(request.params)
        const headers = retryTaskHttp.headers.safeParse(request.headers)
        const input = operation.input.safeParse(request.body)
        if (!params.success || !headers.success || !input.success) {
          return sendError(reply, fallbackId, 'MALFORMED_REQUEST')
        }
        // Path selectors and body identifiers must agree so a stale URL cannot retry another turn.
        if (params.data.task_id !== input.data.task_id || params.data.turn_id !== input.data.turn_id) {
          return sendError(reply, headers.data['x-request-id'], 'MALFORMED_REQUEST',
            [{ field: 'task_id', code: 'path_mismatch' }])
        }
        if (!deps.retryTask) return sendError(reply, headers.data['x-request-id'], 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, headers.data['x-request-id'], 'SESSION_EXPIRED')
          const receipt = await deps.retryTask(session, input.data, {
            request_id: headers.data['x-request-id'],
            idempotency_key: headers.data['idempotency-key'],
          })
          return reply.code(successStatus).send(operation.output.parse(receipt))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, headers.data['x-request-id'], failure.code, failure.fieldErrors)
          return sendError(reply, headers.data['x-request-id'], 'INTERNAL_ERROR')
        }
      },
    })
  }
}
