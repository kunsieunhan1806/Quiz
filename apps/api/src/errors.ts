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
  app.setNotFoundHandler((request, reply) => reply.status(404).send(
    errorEnvelope(request, 'ROUTE_NOT_FOUND', 'Route not found'),
  ))
  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send(
        errorEnvelope(request, error.code, error.message, error.details),
      )
    }

    if (error.validation || error.code === 'FST_ERR_VALIDATION') {
      if (hasMissingIdempotencyKey(error.validation)) {
        return reply.status(400).send(
          errorEnvelope(request, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required'),
        )
      }
      if (hasQuestionTokenValidation(error.validation)) {
        return reply.status(400).send(
          errorEnvelope(request, 'QUIZ_QUESTION_INVALID', 'Quiz question is invalid'),
        )
      }
      return reply.status(400).send(
        errorEnvelope(request, 'VALIDATION_FAILED', 'Request validation failed', safeValidationDetails(error.validation)),
      )
    }

    const frameworkError = safeFrameworkError(error)
    if (frameworkError) {
      return reply.status(frameworkError.statusCode).send(
        errorEnvelope(request, frameworkError.code, frameworkError.message),
      )
    }

    request.log.error({ err: error }, 'Unhandled request error')
    return reply.status(500).send(
      errorEnvelope(request, 'INTERNAL_ERROR', 'An unexpected error occurred'),
    )
  })
}

function safeFrameworkError(error: FastifyError): { statusCode: number; code: string; message: string } | null {
  if (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
    return { statusCode: 400, code: 'MALFORMED_JSON', message: 'Malformed JSON body' }
  }
  if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    return { statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request payload is too large' }
  }
  if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
    return { statusCode: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Unsupported media type' }
  }
  const statusCode = error.statusCode
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
    return { statusCode, code: 'INVALID_REQUEST', message: 'Request could not be processed' }
  }
  return null
}

const validationFields = new Set<ApiValidationField>([
  'email', 'password', 'displayName', 'timezone', 'title', 'description', 'visibility', 'hskLevel',
  'tags', 'cards', 'id', 'version', 'hanzi', 'pinyin', 'meaningVi', 'exampleZh', 'examplePinyin',
  'exampleVi', 'deckId', 'cardId', 'sessionId', 'mode', 'rating', 'completedItems', 'limit',
  'questionCount', 'questionToken', 'selectedOptionId', 'revision', 'attemptId', 'questionIndex', 'idempotency-key',
  'character', 'strokeCount', 'mistakes', 'hints', 'completed',
  'courseId', 'lessonId', 'stepId', 'checkpointId', 'expectedRevision', 'score', 'state',
])

function hasMissingIdempotencyKey(validation: unknown): boolean {
  if (!Array.isArray(validation)) return false
  return validation.some((item) => {
    if (!item || typeof item !== 'object') return false
    const params = (item as { params?: unknown }).params
    return Boolean(params && typeof params === 'object'
      && (params as { missingProperty?: unknown }).missingProperty === 'idempotency-key')
  })
}

function hasQuestionTokenValidation(validation: unknown): boolean {
  if (!Array.isArray(validation)) return false
  return validation.some((item) => {
    if (!item || typeof item !== 'object') return false
    const record = item as Record<string, unknown>
    const params = record.params && typeof record.params === 'object'
      ? record.params as Record<string, unknown>
      : null
    const instanceField = typeof record.instancePath === 'string'
      ? record.instancePath.split('/').filter(Boolean)[0]
      : undefined
    return (instanceField || params?.missingProperty) === 'questionToken'
  })
}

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
