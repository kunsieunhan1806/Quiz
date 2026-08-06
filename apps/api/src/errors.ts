import type { FastifyError, FastifyInstance, FastifyRequest } from 'fastify'
import type { ApiErrorEnvelope, ApiValidationDetail, ApiValidationField } from '@hanzi/shared'

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details: ApiValidationDetail[] | null = null,
  ) {
    super(message)
  }
}

export function errorEnvelope(
  request: FastifyRequest,
  code: string,
  message: string,
  details: ApiValidationDetail[] | null = null,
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
        errorEnvelope(request, 'VALIDATION_FAILED', 'Request validation failed', safeValidationDetails(error.validation)),
      )
    }

    request.log.error({ err: error }, 'Unhandled request error')
    return reply.status(500).send(
      errorEnvelope(request, 'INTERNAL_ERROR', 'An unexpected error occurred'),
    )
  })
}

const validationFields = new Set<ApiValidationField>(['email', 'password', 'displayName', 'timezone', 'title', 'description', 'visibility', 'hskLevel', 'tags', 'cards', 'id', 'version', 'hanzi', 'pinyin', 'meaningVi', 'exampleZh', 'examplePinyin', 'exampleVi'])

export function safeValidationDetails(validation: unknown): ApiValidationDetail[] | null {
  if (!Array.isArray(validation)) return null
  const fields = new Set<ApiValidationField>()
  for (const item of validation) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const params = record.params && typeof record.params === 'object' ? record.params as Record<string, unknown> : null
    const instanceField = typeof record.instancePath === 'string'
      ? record.instancePath.split('/').filter(Boolean)[0]
      : undefined
    const path = instanceField || params?.missingProperty
    if (typeof path === 'string' && validationFields.has(path as ApiValidationField)) fields.add(path as ApiValidationField)
  }
  return fields.size ? [...fields].map((field) => ({ field })) : null
}
