// HTTP routes for identity.current and identity.switchRole: strict validation with fail-closed capability checks.
import { randomUUID } from 'node:crypto'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  apiErrorSchema, identityCurrentHttp, operationFailure, switchRoleHttp,
  type IdentityCurrent, type OperationErrorCode, type OperationInput,
} from '@mofang/contracts/public'
import { type LocalSession } from '@mofang/platform-core'
import { asRoutePlatformError } from './platform-error.js'

export interface IdentityRouteDeps {
  currentIdentity?: (session: LocalSession, input: OperationInput<typeof identityCurrentHttp.operation>) => IdentityCurrent
  switchRole?: (session: LocalSession, input: OperationInput<typeof switchRoleHttp.operation>, metadata: {
    request_id: string; idempotency_key: string
  }) => IdentityCurrent
  resolveSession?: (request: FastifyRequest) => LocalSession | undefined | Promise<LocalSession | undefined>
}

const httpStatusByCode: Partial<Record<OperationErrorCode, number>> = {
  MALFORMED_REQUEST: 400,
  SESSION_EXPIRED: 401,
  ACCESS_DENIED: 403,
  ROLE_FORBIDDEN: 403,
  CAPABILITY_REQUIRED: 403,
  RESOURCE_NOT_FOUND: 404,
  ROLE_NOT_HELD: 409,
  REVISION_CONFLICT: 409,
  KEY_CONFLICT: 409,
  INTERNAL_ERROR: 500,
}

const errorResponse = {
  400: apiErrorSchema, 401: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema, 500: apiErrorSchema,
}

function sendError(reply: FastifyReply, requestId: string, code: OperationErrorCode,
  fieldErrors?: readonly { field: string; code: string }[]) {
  const failure = operationFailure(requestId, requestId, code, 'platform', false, fieldErrors)
  if (!failure.ok) return reply.code(httpStatusByCode[code] ?? 500).send(failure.error)
  return reply.code(500).send(failure)
}

function requestIdOf(request: FastifyRequest) {
  const header = request.headers['x-request-id']
  return typeof header === 'string' && /^\S+$/.test(header) ? header : randomUUID()
}

export function createIdentityRoutes(deps: IdentityRouteDeps = {}): FastifyPluginAsync {
  const current = identityCurrentHttp
  const switching = switchRoleHttp
  return async app => {
    app.route({
      method: current.method,
      url: current.path,
      schema: {
        operationId: current.operation.name,
        querystring: current.operation.input,
        response: { [current.successStatus]: current.operation.output, ...errorResponse },
      },
      async handler(request, reply) {
        const requestId = requestIdOf(request)
        const input = current.operation.input.safeParse(request.query)
        if (!input.success) return sendError(reply, requestId, 'MALFORMED_REQUEST')
        if (!deps.currentIdentity) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
          return reply.code(current.successStatus).send(current.operation.output.parse(deps.currentIdentity(session, input.data)))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, requestId, failure.code, failure.fieldErrors)
          return sendError(reply, requestId, 'INTERNAL_ERROR')
        }
      },
    })

    app.route({
      method: switching.method,
      url: switching.path,
      schema: {
        operationId: switching.operation.name,
        headers: switching.headers,
        body: switching.operation.input,
        response: { [switching.successStatus]: switching.operation.output, ...errorResponse },
      },
      async handler(request, reply) {
        const headers = switching.headers.safeParse(request.headers)
        const input = switching.operation.input.safeParse(request.body)
        const fallbackId = requestIdOf(request)
        if (!headers.success || !input.success) {
          return sendError(reply, headers.success ? headers.data['x-request-id'] : fallbackId, 'MALFORMED_REQUEST')
        }
        const requestId = headers.data['x-request-id']
        if (!deps.switchRole) return sendError(reply, requestId, 'CAPABILITY_REQUIRED')
        try {
          const session = await deps.resolveSession?.(request)
          if (!session) return sendError(reply, requestId, 'SESSION_EXPIRED')
          const result = await deps.switchRole(session, input.data, {
            request_id: requestId, idempotency_key: headers.data['idempotency-key'],
          })
          return reply.code(switching.successStatus).send(switching.operation.output.parse(result))
        } catch (error) {
          const failure = asRoutePlatformError(error)
          if (failure) return sendError(reply, requestId, failure.code, failure.fieldErrors)
          return sendError(reply, requestId, 'INTERNAL_ERROR')
        }
      },
    })
  }
}
