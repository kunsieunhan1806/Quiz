import type { FastifyError, FastifyInstance, FastifyRequest } from 'fastify'
import type { ApiErrorEnvelope } from '@hanzi/shared'

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message)
  }
}

export function errorEnvelope(
  request: FastifyRequest,
  code: string,
  message: string,
  details: unknown = null,
): ApiErrorEnvelope {
  return { error: { code, message, details, requestId: request.id } }
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send(
        errorEnvelope(request, error.code, error.message, error.details),
      )
    }

    if (error.validation || error.code === 'FST_ERR_VALIDATION') {
      return reply.status(400).send(
        errorEnvelope(request, 'VALIDATION_FAILED', 'Request validation failed'),
      )
    }

    request.log.error({ err: error }, 'Unhandled request error')
    return reply.status(500).send(
      errorEnvelope(request, 'INTERNAL_ERROR', 'An unexpected error occurred'),
    )
  })
}
