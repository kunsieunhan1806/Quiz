import {
  AnswerDeckQuizInput,
  CompleteStudySessionInput,
  CreateDeckQuizInput,
  CreateDeckQuizResult,
  DashboardStats,
  DueReviewQuery,
  DueReviewResponse,
  IdempotencyHeaders,
  RateCardInput,
  RateCardResult,
  RecordFlashcardAttemptInput,
  QuizAnswerResult,
  StartStudySessionInput,
  StudyAttemptResult,
  StudySessionDto,
  Uuid,
} from '@hanzi/shared'
import { Type } from '@sinclair/typebox'
import type { FastifyInstance } from 'fastify'
import { prisma } from '../../db/prisma.js'
import type { Clock } from './clock.js'
import { StudyRepository } from './study.repository.js'
import { StudyService } from './study.service.js'

const sessionParams = Type.Object({ id: Uuid }, { additionalProperties: false })
const cardParams = Type.Object({ cardId: Uuid }, { additionalProperties: false })

export async function registerStudyRoutes(
  app: FastifyInstance,
  options: { clock: Clock; jwtAccessSecret: string },
): Promise<void> {
  const service = new StudyService(
    new StudyRepository(prisma),
    options.clock,
    options.jwtAccessSecret,
  )

  app.post('/api/v1/study/sessions', {
    onRequest: [app.authenticate],
    schema: {
      body: StartStudySessionInput,
      response: { 201: StudySessionDto },
    },
  }, async (request, reply) => reply.code(201).send(
    await service.startSession(request.user.id, request.body as typeof StartStudySessionInput.static),
  ))

  app.post('/api/v1/study/sessions/:id/complete', {
    onRequest: [app.authenticate],
    schema: {
      params: sessionParams,
      body: CompleteStudySessionInput,
      response: { 200: StudySessionDto },
    },
  }, async (request) => {
    const { id } = request.params as typeof sessionParams.static
    const { completedItems } = request.body as typeof CompleteStudySessionInput.static
    return service.completeSession(request.user.id, id, completedItems)
  })

  app.post('/api/v1/study/attempts', {
    onRequest: [app.authenticate],
    schema: {
      headers: IdempotencyHeaders,
      body: RecordFlashcardAttemptInput,
      response: { 200: StudyAttemptResult },
    },
  }, async (request) => service.recordFlashcardAttempt(
    request.user.id,
    (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
    request.body as typeof RecordFlashcardAttemptInput.static,
  ))

  app.post('/api/v1/study/quiz', {
    onRequest: [app.authenticate],
    schema: {
      headers: IdempotencyHeaders,
      body: CreateDeckQuizInput,
      response: { 200: CreateDeckQuizResult },
    },
  }, async (request) => service.createDeckQuiz(
    request.user.id,
    (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
    request.body as typeof CreateDeckQuizInput.static,
  ))

  app.post('/api/v1/study/quiz/answer', {
    onRequest: [app.authenticate],
    schema: {
      headers: IdempotencyHeaders,
      body: AnswerDeckQuizInput,
      response: { 200: QuizAnswerResult },
    },
  }, async (request) => service.answerDeckQuiz(
    request.user.id,
    (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
    request.body as typeof AnswerDeckQuizInput.static,
  ))

  app.get('/api/v1/review/due', {
    onRequest: [app.authenticate],
    schema: {
      querystring: DueReviewQuery,
      response: { 200: DueReviewResponse },
    },
  }, async (request) => service.getDue(
    request.user.id,
    request.query as typeof DueReviewQuery.static,
  ))

  app.post('/api/v1/review/:cardId/rate', {
    onRequest: [app.authenticate],
    schema: {
      headers: IdempotencyHeaders,
      params: cardParams,
      body: RateCardInput,
      response: { 200: RateCardResult },
    },
  }, async (request) => service.rateCard(
    request.user.id,
    (request.params as typeof cardParams.static).cardId,
    (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
    request.body as typeof RateCardInput.static,
  ))

  app.get('/api/v1/users/me/stats', {
    onRequest: [app.authenticate],
    schema: { response: { 200: DashboardStats } },
  }, async (request) => service.getStats(request.user.id))
}
