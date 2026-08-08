import {
  IdempotencyHeaders,
  RecordWritingAttemptInput,
  StudyAttemptResult,
} from '@hanzi/shared'
import type { FastifyInstance } from 'fastify'
import { prisma } from '../../db/prisma.js'
import type { Clock } from '../study/clock.js'
import { StudyRepository } from '../study/study.repository.js'
import { StudyService } from '../study/study.service.js'
import { WritingRepository } from './writing.repository.js'
import { WritingService } from './writing.service.js'

export async function registerWritingRoutes(
  app: FastifyInstance,
  options: { clock: Clock; jwtAccessSecret: string },
): Promise<void> {
  const studyService = new StudyService(
    new StudyRepository(prisma),
    options.clock,
    options.jwtAccessSecret,
  )
  const service = new WritingService(
    new WritingRepository(prisma),
    studyService,
  )

  app.post('/api/v1/writing/attempts', {
    onRequest: [app.authenticate],
    schema: {
      headers: IdempotencyHeaders,
      body: RecordWritingAttemptInput,
      response: { 200: StudyAttemptResult },
    },
  }, async (request) => service.recordAttempt(
    request.user.id,
    (request.headers as typeof IdempotencyHeaders.static)['idempotency-key'],
    request.body as typeof RecordWritingAttemptInput.static,
  ))
}
