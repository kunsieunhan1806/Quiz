import {
  ExamAnswerResponse,
  ExamAttemptResponse,
  ExamPlayResponse,
  ExamResultResponse,
  IdempotencyHeaders,
  SaveExamAnswerInput,
  StartExamInput,
  Uuid,
} from '@hanzi/shared'
import { Type } from '@sinclair/typebox'
import type { FastifyInstance } from 'fastify'
import { prisma } from '../../db/prisma.js'
import type { Clock } from '../study/clock.js'
import { ExamRepository } from './exam.repository.js'
import { ExamService } from './exam.service.js'

const attemptParams = Type.Object({ attemptId: Uuid }, { additionalProperties: false })
const questionParams = Type.Object({
  attemptId: Uuid,
  questionIndex: Type.Integer({ minimum: 0, maximum: 19 }),
}, { additionalProperties: false })
const emptyBody = Type.Object({}, { additionalProperties: false })

export async function registerExamRoutes(
  app: FastifyInstance,
  options: { clock: Clock; repository?: ExamRepository },
): Promise<void> {
  const service = new ExamService(options.repository ?? new ExamRepository(prisma), options.clock)

  app.post('/api/v1/exams', {
    onRequest: [app.authenticate],
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: {
      headers: IdempotencyHeaders,
      body: StartExamInput,
      response: { 201: ExamAttemptResponse },
    },
  }, async (request, reply) => {
    const canonical = await service.startExam(
      request.user.id,
      (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
      request.body as typeof StartExamInput.static,
    )
    return reply.code(201).send({ ...canonical, serverNow: options.clock.now().toISOString() })
  })

  app.get('/api/v1/exams/:attemptId', {
    onRequest: [app.authenticate],
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    schema: {
      params: attemptParams,
      response: { 200: ExamAttemptResponse },
    },
  }, async (request) => {
    const canonical = await service.getAttempt(
      request.user.id,
      (request.params as typeof attemptParams.static).attemptId,
    )
    return { ...canonical, serverNow: options.clock.now().toISOString() }
  })

  app.put('/api/v1/exams/:attemptId/answers/:questionIndex', {
    onRequest: [app.authenticate],
    config: { rateLimit: { max: 240, timeWindow: '1 minute' } },
    schema: {
      headers: IdempotencyHeaders,
      params: questionParams,
      body: SaveExamAnswerInput,
      response: { 200: ExamAnswerResponse },
    },
  }, async (request) => {
    const params = request.params as typeof questionParams.static
    const canonical = await service.saveAnswer(
      request.user.id,
      params.attemptId,
      params.questionIndex,
      (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
      request.body as typeof SaveExamAnswerInput.static,
    )
    return { ...canonical, serverNow: options.clock.now().toISOString() }
  })

  app.post('/api/v1/exams/:attemptId/questions/:questionIndex/play', {
    onRequest: [app.authenticate],
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    schema: {
      headers: IdempotencyHeaders,
      params: questionParams,
      body: emptyBody,
      response: { 200: ExamPlayResponse },
    },
  }, async (request) => {
    const params = request.params as typeof questionParams.static
    const canonical = await service.playQuestion(
      request.user.id,
      params.attemptId,
      params.questionIndex,
      (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
    )
    return { ...canonical, serverNow: options.clock.now().toISOString() }
  })

  app.post('/api/v1/exams/:attemptId/submit', {
    onRequest: [app.authenticate],
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: {
      headers: IdempotencyHeaders,
      params: attemptParams,
      body: emptyBody,
      response: { 200: ExamResultResponse },
    },
  }, async (request) => {
    const canonical = await service.submitExam(
      request.user.id,
      (request.params as typeof attemptParams.static).attemptId,
      (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
    )
    return { ...canonical, serverNow: options.clock.now().toISOString() }
  })

  app.get('/api/v1/exams/:attemptId/result', {
    onRequest: [app.authenticate],
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    schema: {
      params: attemptParams,
      response: { 200: ExamResultResponse },
    },
  }, async (request) => {
    const canonical = await service.getResult(
      request.user.id,
      (request.params as typeof attemptParams.static).attemptId,
    )
    return { ...canonical, serverNow: options.clock.now().toISOString() }
  })
}
