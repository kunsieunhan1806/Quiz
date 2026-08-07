import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js'
import { ExamRepository } from '../src/modules/exams/exam.repository.js'
import { resetDatabase } from './database.js'
import { waitForLockWait, withRowBlocker, type StudyLockTable } from './deck-lock-harness.js'
import {
  MutableClock,
  createStudyApp,
  fixedNow,
  idempotencyHeaders,
  jwtAccessSecret,
  registerLearner,
} from './study-test-helpers.js'

const seedModuleUrl = new URL('../../../prisma/seed.ts', import.meta.url).href
const { seedDatabase } = await import(seedModuleUrl) as {
  seedDatabase(client: typeof prisma): Promise<void>
}

const examsUrl = '/api/v1/exams'

describe('practice exam recovery and transaction policy', () => {
  const apps: FastifyInstance[] = []

  beforeEach(async () => {
    await resetDatabase(prisma)
    await seedDatabase(prisma)
  })

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()))
    await prisma.$disconnect()
  })

  it('accepts an answer one millisecond before expiry, then answer and play finalize with canonical 409 at the boundary', async () => {
    const clock = new MutableClock()
    const app = await createStudyApp(clock)
    apps.push(app)
    const learner = await registerLearner(app, 'exam-expiry-boundary')
    const started = await startExam(app, learner.accessToken)
    expect(started.statusCode, started.body).toBe(201)
    const attempt = started.json<{
      attemptId: string
      expiresAt: string
      questions: Array<{ options: Array<{ id: string }> }>
    }>()

    const expiry = new Date(attempt.expiresAt)
    clock.set(new Date(expiry.getTime() - 1))
    const accepted = await answerExam(
      app,
      learner.accessToken,
      attempt.attemptId,
      0,
      attempt.questions[0].options[0].id,
      1,
    )
    expect(accepted.statusCode, accepted.body).toBe(200)

    const expiryKey = randomUUID()
    clock.set(expiry)
    const expired = await answerExam(
      app,
      learner.accessToken,
      attempt.attemptId,
      1,
      attempt.questions[1].options[0].id,
      1,
      expiryKey,
    )
    expectExamFinished(expired)

    const persistedAttempt = await prisma.examAttempt.findUniqueOrThrow({
      where: { id: attempt.attemptId },
      include: { answers: { orderBy: { questionIndex: 'asc' } } },
    })
    expect(persistedAttempt.status).toBe('EXPIRED')
    expect(persistedAttempt.finalizedAt).toEqual(expiry)
    expect(persistedAttempt.totalScore).not.toBeNull()
    expect(persistedAttempt.listeningScore).not.toBeNull()
    expect(persistedAttempt.readingScore).not.toBeNull()
    expect(persistedAttempt.answers[0].isCorrect).toEqual(expect.any(Boolean))
    expect(persistedAttempt.answers.slice(1).every((answer) => answer.isCorrect === null)).toBe(true)

    const expiryMutation = await prisma.examMutation.findUniqueOrThrow({
      where: { userId_idempotencyKey: { userId: learner.id, idempotencyKey: expiryKey } },
    })
    expect(expiryMutation).toMatchObject({
      attemptId: attempt.attemptId,
      kind: 'ANSWER',
      questionIndex: 1,
      canonicalStatus: 409,
      canonicalOutcome: {
        code: 'EXAM_FINISHED',
        message: 'Exam attempt is finished',
        details: null,
      },
    })
    expect(JSON.stringify(expiryMutation.canonicalOutcome)).not.toMatch(/requestId|serverNow/)

    clock.set(new Date(expiry.getTime() + 1_000))
    const replay = await answerExam(
      app,
      learner.accessToken,
      attempt.attemptId,
      1,
      attempt.questions[1].options[0].id,
      1,
      expiryKey,
    )
    expectExamFinished(replay)
    expect(replay.headers['x-request-id']).not.toBe(expired.headers['x-request-id'])
    expect(await prisma.examMutation.count({ where: { attemptId: attempt.attemptId } })).toBe(3)

    const playStarted = await startExam(app, learner.accessToken)
    expect(playStarted.statusCode, playStarted.body).toBe(201)
    const playAttempt = playStarted.json<AttemptFixture>()
    const listeningIndex = playAttempt.questions.findIndex((question) => question.section === 'LISTENING')
    const playExpiry = new Date(playAttempt.expiresAt)
    const playKey = randomUUID()
    clock.set(playExpiry)
    const expiredPlay = await playQuestion(
      app, learner.accessToken, playAttempt.attemptId, listeningIndex, playKey,
    )
    expectExamFinished(expiredPlay)
    await expect(prisma.examAttempt.findUniqueOrThrow({ where: { id: playAttempt.attemptId } })).resolves.toMatchObject({
      status: 'EXPIRED', finalizedAt: playExpiry,
    })
    await expect(prisma.examMutation.findUniqueOrThrow({
      where: { userId_idempotencyKey: { userId: learner.id, idempotencyKey: playKey } },
    })).resolves.toMatchObject({
      kind: 'PLAY', questionIndex: listeningIndex, canonicalStatus: 409,
      canonicalOutcome: { code: 'EXAM_FINISHED', message: 'Exam attempt is finished', details: null },
    })
  })

  it('retries only P2034 three times with injected deterministic backoff and serializable transactions', async () => {
    const sleeps: number[] = []
    let attempts = 0
    const client = {
      $transaction: vi.fn(async (
        run: (transaction: Prisma.TransactionClient) => Promise<number>,
        options?: unknown,
      ) => {
        expect(options).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
        attempts += 1
        if (attempts <= 3) throw p2034()
        return run({} as Prisma.TransactionClient)
      }),
    } as unknown as PrismaClient
    const repository = Reflect.construct(ExamRepository, [
      client,
      { sleep: async (milliseconds: number) => { sleeps.push(milliseconds) } },
    ]) as ExamRepository

    await expect(repository.transaction(async () => 42)).resolves.toBe(42)
    expect(attempts).toBe(4)
    expect(sleeps).toEqual([10, 25, 50])
  })

  it('bounds P2034 exhaustion and never retries arbitrary failures', async () => {
    const p2034Sleeps: number[] = []
    const p2034Client = {
      $transaction: vi.fn(async () => { throw p2034() }),
    } as unknown as PrismaClient
    const p2034Repository = Reflect.construct(ExamRepository, [
      p2034Client,
      { sleep: async (milliseconds: number) => { p2034Sleeps.push(milliseconds) } },
    ]) as ExamRepository

    await expect(p2034Repository.transaction(async () => 'unreachable')).rejects.toMatchObject({ code: 'P2034' })
    expect(p2034Client.$transaction).toHaveBeenCalledTimes(4)
    expect(p2034Sleeps).toEqual([10, 25, 50])

    const arbitrary = new Error('do not retry me')
    const arbitrarySleeps: number[] = []
    const arbitraryClient = {
      $transaction: vi.fn(async () => { throw arbitrary }),
    } as unknown as PrismaClient
    const arbitraryRepository = Reflect.construct(ExamRepository, [
      arbitraryClient,
      { sleep: async (milliseconds: number) => { arbitrarySleeps.push(milliseconds) } },
    ]) as ExamRepository

    await expect(arbitraryRepository.transaction(async () => 'unreachable')).rejects.toBe(arbitrary)
    expect(arbitraryClient.$transaction).toHaveBeenCalledTimes(1)
    expect(arbitrarySleeps).toEqual([])
  })

  it('normalizes only raw-lock SQLSTATE 40001 conflicts while leaving other P2010 errors non-retryable', async () => {
    const userId = randomUUID()
    const retrySleeps: number[] = []
    let retryAttempts = 0
    const retryClient = {
      $transaction: vi.fn(async (run: (transaction: Prisma.TransactionClient) => Promise<unknown>) => {
        retryAttempts += 1
        const transaction = {
          $queryRaw: vi.fn(async () => {
            if (retryAttempts === 1) throw rawLockError('40001', 'TransactionWriteConflict')
            return [{ id: userId }]
          }),
        } as unknown as Prisma.TransactionClient
        return run(transaction)
      }),
    } as unknown as PrismaClient
    const retryRepository = new ExamRepository(retryClient, {
      sleep: async (milliseconds) => { retrySleeps.push(milliseconds) },
    })

    await expect(retryRepository.transaction((transaction) => (
      retryRepository.lockUser(transaction, userId)
    ))).resolves.toEqual({ id: userId })
    expect(retryAttempts).toBe(2)
    expect(retrySleeps).toEqual([10])

    const ordinarySleeps: number[] = []
    const ordinaryClient = {
      $transaction: vi.fn(async (run: (transaction: Prisma.TransactionClient) => Promise<unknown>) => (
        run({
          $queryRaw: vi.fn(async () => { throw rawLockError('42601', 'TransactionWriteConflict') }),
        } as unknown as Prisma.TransactionClient)
      )),
    } as unknown as PrismaClient
    const ordinaryRepository = new ExamRepository(ordinaryClient, {
      sleep: async (milliseconds) => { ordinarySleeps.push(milliseconds) },
    })

    await expect(ordinaryRepository.transaction((transaction) => (
      ordinaryRepository.lockUser(transaction, userId)
    ))).rejects.toMatchObject({ code: 'P2010' })
    expect(ordinaryClient.$transaction).toHaveBeenCalledTimes(1)
    expect(ordinarySleeps).toEqual([])
  })

  it('serializes ten same-key starts to one attempt and one immutable ledger row', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const learner = await registerLearner(app, `exam-race-start-${iteration}`)
      const key = randomUUID()
      const [first, replay] = await blockedPair(
        'User', learner.id,
        () => startExam(app, learner.accessToken, key),
        () => startExam(app, learner.accessToken, key),
      )
      expect(first.statusCode, first.body).toBe(201)
      expect(replay.statusCode, replay.body).toBe(201)
      expectCanonicalReplay(first, replay)
      expect(await prisma.examAttempt.count({ where: { userId: learner.id } })).toBe(1)
      expect(await prisma.examMutation.count({ where: { userId: learner.id, kind: 'START' } })).toBe(1)
    }
  }, 120_000)

  it('serializes ten same-key answers through User then Attempt then Answer locks', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const fixture = await createAttempt(app, `exam-race-answer-${iteration}`)
      const key = randomUUID()
      const answer = await prisma.examAnswer.findUniqueOrThrow({
        where: { attemptId_questionIndex: { attemptId: fixture.attemptId, questionIndex: 0 } },
      })
      const request = () => answerExam(
        app, fixture.accessToken, fixture.attemptId, 0, fixture.questions[0].options[0].id, 1, key,
      )
      const [first, replay] = await blockedPair('ExamAnswer', answer.id, request, request)
      expect(first.statusCode, first.body).toBe(200)
      expect(replay.statusCode, replay.body).toBe(200)
      expectCanonicalReplay(first, replay)
      expect(await prisma.examMutation.count({
        where: { attemptId: fixture.attemptId, kind: 'ANSWER' },
      })).toBe(1)
      await expect(prisma.examAnswer.findUniqueOrThrow({ where: { id: answer.id } })).resolves.toMatchObject({
        revision: 1,
        selectedOptionId: fixture.questions[0].options[0].id,
      })
    }
  }, 120_000)

  it('locks existing mutation rows last and replays them with fresh transport metadata ten times', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const fixture = await createAttempt(app, `exam-race-mutation-${iteration}`)
      const key = randomUUID()
      const request = () => answerExam(
        app, fixture.accessToken, fixture.attemptId, 0, fixture.questions[0].options[0].id, 1, key,
      )
      expect((await request()).statusCode).toBe(200)
      const mutation = await prisma.examMutation.findUniqueOrThrow({
        where: { userId_idempotencyKey: { userId: fixture.userId, idempotencyKey: key } },
      })
      const [first, replay] = await blockedPair('ExamMutation', mutation.id, request, request)
      expect(first.statusCode, first.body).toBe(200)
      expect(replay.statusCode, replay.body).toBe(200)
      expectCanonicalReplay(first, replay)
      expect(await prisma.examMutation.count({ where: { attemptId: fixture.attemptId } })).toBe(2)
    }
  }, 120_000)

  it('serializes ten same-key listening plays and counts every lost response once', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const fixture = await createAttempt(app, `exam-race-play-${iteration}`)
      const index = fixture.questions.findIndex((question) => question.section === 'LISTENING')
      const answer = await prisma.examAnswer.findUniqueOrThrow({
        where: { attemptId_questionIndex: { attemptId: fixture.attemptId, questionIndex: index } },
      })
      const key = randomUUID()
      const request = () => playQuestion(app, fixture.accessToken, fixture.attemptId, index, key)
      const [first, replay] = await blockedPair('ExamAnswer', answer.id, request, request)
      expect(first.statusCode, first.body).toBe(200)
      expect(replay.statusCode, replay.body).toBe(200)
      expectCanonicalReplay(first, replay)
      expect(first.json().playCount).toBe(1)
      expect(await prisma.examMutation.count({
        where: { attemptId: fixture.attemptId, kind: 'PLAY' },
      })).toBe(1)
      expect((await prisma.examAnswer.findUniqueOrThrow({ where: { id: answer.id } })).playCount).toBe(1)
    }
  }, 120_000)

  it('serializes ten same-key submits to one score and exact canonical replay', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const fixture = await createAttempt(app, `exam-race-submit-key-${iteration}`)
      const key = randomUUID()
      const request = () => submitExam(app, fixture.accessToken, fixture.attemptId, key)
      const [first, replay] = await blockedPair('ExamAttempt', fixture.attemptId, request, request)
      expect(first.statusCode, first.body).toBe(200)
      expect(replay.statusCode, replay.body).toBe(200)
      expectCanonicalReplay(first, replay)
      expect(await prisma.examMutation.count({
        where: { attemptId: fixture.attemptId, kind: 'SUBMIT' },
      })).toBe(1)
      await expect(prisma.examAttempt.findUniqueOrThrow({ where: { id: fixture.attemptId } })).resolves.toMatchObject({
        status: 'SUBMITTED', totalScore: 0, listeningScore: 0, readingScore: 0,
      })
    }
  }, 120_000)

  it('returns one stored score for ten different-key concurrent submits', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const fixture = await createAttempt(app, `exam-race-submit-different-${iteration}`)
      const [first, second] = await blockedPair(
        'ExamAttempt', fixture.attemptId,
        () => submitExam(app, fixture.accessToken, fixture.attemptId, randomUUID()),
        () => submitExam(app, fixture.accessToken, fixture.attemptId, randomUUID()),
      )
      expect(first.statusCode, first.body).toBe(200)
      expect(second.statusCode, second.body).toBe(200)
      expectCanonicalReplay(first, second)
      expect(await prisma.examMutation.count({
        where: { attemptId: fixture.attemptId, kind: 'SUBMIT' },
      })).toBe(2)
      expect(await prisma.examAttempt.count({
        where: { id: fixture.attemptId, status: 'SUBMITTED', totalScore: 0 },
      })).toBe(1)
    }
  }, 120_000)

  it('scores answer-wins and rejects submit-wins across ten runs per settlement order', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 2 === 0) app = (await advancingApp(apps)).app
      for (const order of ['answer-wins', 'submit-wins'] as const) {
        const fixture = await createAttempt(app, `exam-race-settle-${order}-${iteration}`)
        const optionId = fixture.questions[0].options[0].id
        const answer = () => answerExam(app, fixture.accessToken, fixture.attemptId, 0, optionId, 1)
        const submit = () => submitExam(app, fixture.accessToken, fixture.attemptId)
        const [winner, waiter] = order === 'answer-wins'
          ? await blockedPair('ExamAttempt', fixture.attemptId, answer, submit)
          : await blockedPair('ExamAttempt', fixture.attemptId, submit, answer)

        expect(winner.statusCode, winner.body).toBe(200)
        if (order === 'answer-wins') {
          expect(waiter.statusCode, waiter.body).toBe(200)
          const result = waiter.json<{ totalScore: number; questions: Array<{ selectedOptionId: string | null; isCorrect: boolean }> }>()
          expect(result.questions[0].selectedOptionId).toBe(optionId)
          expect(result.totalScore).toBe(result.questions[0].isCorrect ? 10 : 0)
        } else {
          expectApiError(waiter, 409, 'EXAM_FINALIZED')
          const persisted = await prisma.examAnswer.findUniqueOrThrow({
            where: { attemptId_questionIndex: { attemptId: fixture.attemptId, questionIndex: 0 } },
          })
          expect(persisted).toMatchObject({ selectedOptionId: null, revision: 0, isCorrect: null })
        }
        expect(await prisma.examMutation.count({ where: { attemptId: fixture.attemptId } })).toBe(3)
      }
    }
  }, 180_000)

  it('never lets ten late lower revisions overwrite newer selections', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const fixture = await createAttempt(app, `exam-race-revision-${iteration}`)
      const newerOption = fixture.questions[0].options[1].id
      const olderOption = fixture.questions[0].options[0].id
      const [newer, older] = await blockedPair(
        'ExamAttempt', fixture.attemptId,
        () => answerExam(app, fixture.accessToken, fixture.attemptId, 0, newerOption, 2),
        () => answerExam(app, fixture.accessToken, fixture.attemptId, 0, olderOption, 1),
      )
      expect(newer.statusCode, newer.body).toBe(200)
      expectApiError(older, 409, 'EXAM_ANSWER_STALE')
      await expect(prisma.examAnswer.findUniqueOrThrow({
        where: { attemptId_questionIndex: { attemptId: fixture.attemptId, questionIndex: 0 } },
      })).resolves.toMatchObject({ revision: 2, selectedOptionId: newerOption })
      expect(await prisma.examMutation.count({ where: { attemptId: fixture.attemptId } })).toBe(3)
    }
  }, 120_000)

  it('caps ten two-key listening play races at two and records the third rejection', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const fixture = await createAttempt(app, `exam-race-play-cap-${iteration}`)
      const index = fixture.questions.findIndex((question) => question.section === 'LISTENING')
      const answer = await prisma.examAnswer.findUniqueOrThrow({
        where: { attemptId_questionIndex: { attemptId: fixture.attemptId, questionIndex: index } },
      })
      const [first, second] = await blockedPair(
        'ExamAnswer', answer.id,
        () => playQuestion(app, fixture.accessToken, fixture.attemptId, index, randomUUID()),
        () => playQuestion(app, fixture.accessToken, fixture.attemptId, index, randomUUID()),
      )
      expect([first.json().playCount, second.json().playCount].sort()).toEqual([1, 2])
      const capped = await playQuestion(app, fixture.accessToken, fixture.attemptId, index, randomUUID())
      expectApiError(capped, 409, 'EXAM_PLAY_LIMIT')
      expect((await prisma.examAnswer.findUniqueOrThrow({ where: { id: answer.id } })).playCount).toBe(2)
      expect(await prisma.examMutation.count({
        where: { attemptId: fixture.attemptId, kind: 'PLAY' },
      })).toBe(3)
    }
  }, 120_000)

  it('recovers durable answer progress and canonical results after app and database-client reconnects', async () => {
    const firstApp = await createStudyApp(new MutableClock())
    const learner = await registerLearner(firstApp, 'exam-restart-recovery')
    const started = await startExam(firstApp, learner.accessToken)
    const fixture = started.json<AttemptFixture>()
    const answerKey = randomUUID()
    const answered = await answerExam(
      firstApp, learner.accessToken, fixture.attemptId, 0, fixture.questions[0].options[0].id, 1, answerKey,
    )
    expect(answered.statusCode, answered.body).toBe(200)
    await firstApp.close()
    await prisma.$disconnect()

    const secondApp = await createStudyApp(new MutableClock())
    apps.push(secondApp)
    const replay = await answerExam(
      secondApp, learner.accessToken, fixture.attemptId, 0, fixture.questions[0].options[0].id, 1, answerKey,
    )
    expect(replay.statusCode, replay.body).toBe(200)
    expect(stripServerNow(replay.json())).toEqual(stripServerNow(answered.json()))
    const submitted = await submitExam(secondApp, learner.accessToken, fixture.attemptId)
    expect(submitted.statusCode, submitted.body).toBe(200)
    await secondApp.close()
    apps.splice(apps.indexOf(secondApp), 1)
    await prisma.$disconnect()

    const thirdApp = await createStudyApp(new MutableClock())
    apps.push(thirdApp)
    const result = await thirdApp.inject({
      method: 'GET', url: `${examsUrl}/${fixture.attemptId}/result`,
      headers: { authorization: `Bearer ${learner.accessToken}` },
    })
    expect(result.statusCode, result.body).toBe(200)
    expect(stripServerNow(result.json())).toEqual(stripServerNow(submitted.json()))
    expect(await prisma.examMutation.count({ where: { attemptId: fixture.attemptId } })).toBe(3)
  }, 30_000)
})

type AttemptFixture = {
  attemptId: string
  expiresAt: string
  questions: Array<{
    section: 'LISTENING' | 'READING'
    options: Array<{ id: string }>
  }>
}

class AdvancingClock {
  private milliseconds = fixedNow.getTime()
  now(): Date {
    const current = new Date(this.milliseconds)
    this.milliseconds += 1
    return current
  }
}

async function advancingApp(apps: FastifyInstance[]) {
  const clock = new AdvancingClock()
  const app = await buildApp({ logger: false, jwtAccessSecret, nodeEnv: 'test', clock })
  apps.push(app)
  return { app, clock }
}

async function createAttempt(app: FastifyInstance, suffix: string) {
  const learner = await registerLearner(app, suffix)
  const response = await startExam(app, learner.accessToken)
  expect(response.statusCode, response.body).toBe(201)
  return { ...learner, userId: learner.id, ...response.json<AttemptFixture>() }
}

async function blockedPair<T>(
  table: StudyLockTable,
  rowId: string,
  firstRequest: () => PromiseLike<T>,
  secondRequest: () => PromiseLike<T>,
): Promise<[T, T]> {
  let responses: [T, T] | undefined
  await withRowBlocker(table, rowId, async (blocker, blockerPid, track) => {
    const first = track(firstRequest())
    const firstWaiters = await waitForLockWait(blockerPid, 1)
    expect(new Set(firstWaiters).size).toBeGreaterThanOrEqual(1)
    const second = track(secondRequest())
    const completeChain = await waitForLockWait(blockerPid, 2)
    expect(new Set(completeChain).size).toBeGreaterThanOrEqual(2)
    await blocker.query('COMMIT')
    responses = await Promise.all([first, second])
  })
  if (!responses) throw new Error('Blocked requests did not settle')
  return responses
}

function stripServerNow(value: Record<string, unknown>): Record<string, unknown> {
  const canonical = { ...value }
  delete canonical.serverNow
  return canonical
}

function expectCanonicalReplay(
  first: { json(): Record<string, unknown> },
  replay: { json(): Record<string, unknown> },
): void {
  expect(stripServerNow(replay.json())).toEqual(stripServerNow(first.json()))
  expect(replay.json().serverNow).not.toBe(first.json().serverNow)
}

function p2034(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('transaction conflict', {
    code: 'P2034',
    clientVersion: '7.9.1',
  })
}

function rawLockError(originalCode: string, kind: string): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('raw lock failed', {
    code: 'P2010',
    clientVersion: '7.9.1',
    meta: {
      driverAdapterError: {
        name: 'DriverAdapterError',
        cause: { originalCode, originalMessage: 'raw lock failed', kind },
      },
    },
  })
}

function startExam(app: FastifyInstance, accessToken: string, key = randomUUID()) {
  return app.inject({
    method: 'POST',
    url: examsUrl,
    headers: idempotencyHeaders(accessToken, key),
    payload: { hskLevel: 'HSK1', questionCount: 10 },
  })
}

function answerExam(
  app: FastifyInstance,
  accessToken: string,
  attemptId: string,
  questionIndex: number,
  selectedOptionId: string,
  revision: number,
  key = randomUUID(),
) {
  return app.inject({
    method: 'PUT',
    url: `${examsUrl}/${attemptId}/answers/${questionIndex}`,
    headers: idempotencyHeaders(accessToken, key),
    payload: { selectedOptionId, revision },
  })
}

function playQuestion(
  app: FastifyInstance,
  accessToken: string,
  attemptId: string,
  questionIndex: number,
  key = randomUUID(),
) {
  return app.inject({
    method: 'POST',
    url: `${examsUrl}/${attemptId}/questions/${questionIndex}/play`,
    headers: idempotencyHeaders(accessToken, key),
    payload: {},
  })
}

function submitExam(
  app: FastifyInstance,
  accessToken: string,
  attemptId: string,
  key = randomUUID(),
) {
  return app.inject({
    method: 'POST',
    url: `${examsUrl}/${attemptId}/submit`,
    headers: idempotencyHeaders(accessToken, key),
    payload: {},
  })
}

function expectApiError(
  response: Awaited<ReturnType<FastifyInstance['inject']>>,
  status: number,
  code: string,
): void {
  expect(response.statusCode, response.body).toBe(status)
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.json().error).toMatchObject({
    code,
    details: null,
    requestId: response.headers['x-request-id'],
  })
}

function expectExamFinished(response: Awaited<ReturnType<FastifyInstance['inject']>>): void {
  expect(response.statusCode, response.body).toBe(409)
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.json()).toEqual({
    error: {
      code: 'EXAM_FINISHED',
      message: 'Exam attempt is finished',
      details: null,
      requestId: response.headers['x-request-id'],
    },
  })
}
