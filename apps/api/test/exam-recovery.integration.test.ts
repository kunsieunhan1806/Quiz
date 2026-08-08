import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import type { FastifyInstance } from 'fastify'
import { Client } from 'pg'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js'
import { ExamRepository } from '../src/modules/exams/exam.repository.js'
import { resetDatabase } from './database.js'
import {
  waitForLockWaitDetails,
  withRowBlocker,
  type LockWaitDetail,
  type StudyLockTable,
} from './deck-lock-harness.js'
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
    let expired: Awaited<ReturnType<FastifyInstance['inject']>> | undefined
    await withRowBlocker('ExamAttempt', attempt.attemptId, async (blocker, blockerPid, track) => {
      const pending = track(answerExam(
        app,
        learner.accessToken,
        attempt.attemptId,
        1,
        attempt.questions[1].options[0].id,
        1,
        expiryKey,
      ))
      expectDirectWait(await waitForLockWaitDetails(blockerPid, 1), 'ExamAttempt', blockerPid)
      clock.set(expiry)
      await blocker.query('COMMIT')
      expired = await pending
    })
    if (!expired) throw new Error('Boundary answer did not settle')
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

  it('never retries unverified adapter conflicts or raw conflicts outside a row-lock wrapper', async () => {
    const cases = [
      driverAdapterError(),
      driverAdapterError('40P01'),
      rawLockError('40001', 'TransactionWriteConflict'),
    ]

    for (const error of cases) {
      const sleeps: number[] = []
      const client = {
        $transaction: vi.fn(async () => { throw error }),
      } as unknown as PrismaClient
      const repository = new ExamRepository(client, {
        sleep: async (milliseconds) => { sleeps.push(milliseconds) },
      })

      await expect(repository.transaction(async () => 'unreachable')).rejects.toBe(error)
      expect(client.$transaction).toHaveBeenCalledTimes(1)
      expect(sleeps).toEqual([])
    }
  })

  it.each([
    { stage: 'connect', expectedRollback: false },
    { stage: 'BEGIN', expectedRollback: false },
    { stage: 'lock query setup', expectedRollback: true },
  ])('closes a lock-probe client when $stage fails before return', async ({ stage, expectedRollback }) => {
    const failure = new Error(`${stage} failed`)
    const client = {
      connect: vi.fn(() => stage === 'connect' ? Promise.reject(failure) : Promise.resolve()),
      query: vi.fn((sql: string) => {
        if (stage === 'BEGIN' && sql === 'BEGIN') return Promise.reject(failure)
        if (stage === 'lock query setup' && sql.includes('FOR UPDATE')) throw failure
        return Promise.resolve({ rows: [] })
      }),
      end: vi.fn(async () => {}),
    }

    await expect(startLockProbe(
      'User', randomUUID(), () => client as unknown as Client,
    )).rejects.toBe(failure)
    expect(client.query.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(expectedRollback)
    expect(client.end).toHaveBeenCalledOnce()
  })

  it('closes one lock-probe transaction only once when close is repeated', async () => {
    const client = {
      connect: vi.fn(async () => {}),
      query: vi.fn(async () => ({ rows: [] })),
      end: vi.fn(async () => {}),
    }
    const probe = await startLockProbe(
      'User', randomUUID(), () => client as unknown as Client,
    )

    await Promise.all([probe.close(), probe.close()])

    expect(client.query.mock.calls.filter(([sql]) => sql === 'ROLLBACK')).toHaveLength(1)
    expect(client.end).toHaveBeenCalledOnce()
  })

  it('cleans up immediately when an in-flight lock probe rejects asynchronously', async () => {
    const failure = new Error('lock query failed asynchronously')
    let rejectLock!: (reason: unknown) => void
    const lockRequest = new Promise<{ rows: unknown[] }>((_resolve, reject) => {
      rejectLock = reject
    })
    const client = {
      connect: vi.fn(async () => {}),
      query: vi.fn((sql: string) => (
        sql.includes('FOR UPDATE') ? lockRequest : Promise.resolve({ rows: [] })
      )),
      end: vi.fn(async () => {}),
    }
    const probe = await startLockProbe(
      'User', randomUUID(), () => client as unknown as Client,
    )

    rejectLock(failure)
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(client.query.mock.calls.filter(([sql]) => sql === 'ROLLBACK')).toHaveLength(1)
    expect(client.end).toHaveBeenCalledOnce()
    await expect(probe.close()).rejects.toBe(failure)
    expect(client.query.mock.calls.filter(([sql]) => sql === 'ROLLBACK')).toHaveLength(1)
    expect(client.end).toHaveBeenCalledOnce()
  })

  it('surfaces bounded P2034 exhaustion through the safe API envelope without ledger residue', async () => {
    const sleeps: number[] = []
    const transaction = vi.fn(async () => { throw p2034() })
    const repository = new ExamRepository({ $transaction: transaction } as unknown as PrismaClient, {
      sleep: async (milliseconds) => { sleeps.push(milliseconds) },
    })
    const app = await buildApp({
      logger: false,
      jwtAccessSecret,
      nodeEnv: 'test',
      clock: new MutableClock(),
      examRepository: repository,
    } as Parameters<typeof buildApp>[0])
    apps.push(app)
    const learner = await registerLearner(app, 'exam-safe-exhaustion')

    const response = await startExam(app, learner.accessToken)

    expectApiError(response, 500, 'INTERNAL_ERROR')
    expect(response.body).not.toMatch(/P2034|transaction conflict|Prisma/i)
    expect(transaction).toHaveBeenCalledTimes(4)
    expect(sleeps).toEqual([10, 25, 50])
    expect(await prisma.examAttempt.count({ where: { userId: learner.id } })).toBe(0)
    expect(await prisma.examMutation.count({ where: { userId: learner.id } })).toBe(0)
  })

  it('retries a live PostgreSQL 40001 only after rolling back its partial ledger write', async () => {
    const app = await createStudyApp(new MutableClock())
    apps.push(app)
    const fixture = await createAttempt(app, 'exam-live-serialization')
    const attemptedKeys: string[] = []
    const sleeps: number[] = []
    const rollbackResidue: number[] = []
    const concurrentKey = randomUUID()
    const concurrentMutationId = randomUUID()
    const concurrent = new Client({ connectionString: process.env.TEST_DATABASE_URL })
    const observedConflicts: unknown[] = []
    const observedClient = {
      $transaction: async (
        run: (transaction: Prisma.TransactionClient) => Promise<unknown>,
        options: { isolationLevel: Prisma.TransactionIsolationLevel },
      ) => {
        try {
          return await prisma.$transaction(run, options)
        } catch (error) {
          observedConflicts.push(error)
          throw error
        }
      },
    } as unknown as PrismaClient
    const repository = new ExamRepository(observedClient, {
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds)
        rollbackResidue.push(await prisma.examMutation.count({
          where: { userId: fixture.userId, idempotencyKey: attemptedKeys[0] },
        }))
      },
    })
    let concurrentTransaction = false
    let result: string
    await concurrent.connect()
    try {
      await concurrent.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
      concurrentTransaction = true
      await concurrent.query(
        `SELECT count(*) FROM "ExamMutation"
         WHERE "userId" = $1 AND kind = 'PLAY' AND "questionIndex" = 0`,
        [fixture.userId],
      )
      result = await repository.transaction(async (transaction) => {
        const key = randomUUID()
        attemptedKeys.push(key)
        await transaction.$queryRaw(Prisma.sql`
          SELECT count(*)::int AS count FROM "ExamMutation"
          WHERE "userId" = ${fixture.userId}::uuid AND kind = 'PLAY' AND "questionIndex" = 0
        `)
        await repository.createMutation(transaction, {
          userId: fixture.userId,
          attemptId: fixture.attemptId,
          kind: 'PLAY',
          questionIndex: 0,
          idempotencyKey: key,
          requestHash: 'd'.repeat(64),
          canonicalStatus: 409,
          canonicalOutcome: { code: 'EXAM_PLAY_LIMIT', message: 'Listening play limit reached', details: null },
        })
        if (attemptedKeys.length === 1) {
          await concurrent.query(
            `INSERT INTO "ExamMutation"
              (id, "userId", "attemptId", kind, "questionIndex", "idempotencyKey",
               "requestHash", "canonicalStatus", "canonicalOutcome")
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLAY', 0, $4::uuid, $5, 409, $6::jsonb)`,
            [
              concurrentMutationId,
              fixture.userId,
              fixture.attemptId,
              concurrentKey,
              'e'.repeat(64),
              JSON.stringify({ code: 'EXAM_PLAY_LIMIT', message: 'Listening play limit reached', details: null }),
            ],
          )
          await concurrent.query('COMMIT')
          concurrentTransaction = false
        }
        return key
      })
    } finally {
      if (concurrentTransaction) {
        try { await concurrent.query('ROLLBACK') } catch {}
      }
      await concurrent.end()
    }

    expect(result).toBe(attemptedKeys[1])
    expect(attemptedKeys).toHaveLength(2)
    expect(observedConflicts).toHaveLength(1)
    expect(observedConflicts[0]).toMatchObject({
      name: 'DriverAdapterError',
      cause: { kind: 'TransactionWriteConflict', originalCode: '40001' },
    })
    expect(sleeps).toEqual([10])
    expect(rollbackResidue).toEqual([0])
    expect(await prisma.examMutation.count({
      where: { userId: fixture.userId, idempotencyKey: attemptedKeys[0] },
    })).toBe(0)
    expect(await prisma.examMutation.count({
      where: { userId: fixture.userId, idempotencyKey: attemptedKeys[1] },
    })).toBe(1)
    expect(await prisma.examMutation.count({
      where: { userId: fixture.userId, idempotencyKey: concurrentKey },
    })).toBe(1)
  }, 15_000)

  it('locks User before an existing START mutation and replays one immutable result ten times', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const learner = await registerLearner(app, `exam-race-start-${iteration}`)
      const key = randomUUID()
      const first = await startExam(app, learner.accessToken, key)
      expect(first.statusCode, first.body).toBe(201)
      const mutation = await prisma.examMutation.findUniqueOrThrow({
        where: { userId_idempotencyKey: { userId: learner.id, idempotencyKey: key } },
      })
      const replay = await blockedStartReplay(
        learner.id,
        mutation.id,
        () => startExam(app, learner.accessToken, key),
      )
      expect(replay.statusCode, replay.body).toBe(201)
      expectCanonicalReplay(first, replay)
      expect(await prisma.examAttempt.count({ where: { userId: learner.id } })).toBe(1)
      expect(await prisma.examMutation.count({ where: { userId: learner.id, kind: 'START' } })).toBe(1)
    }
  }, 120_000)

  it('serializes ten absent-key same-key starts to one attempt and one immutable ledger row', async () => {
    let app: FastifyInstance | undefined
    for (let iteration = 0; iteration < 10; iteration += 1) {
      if (!app || iteration % 4 === 0) app = (await advancingApp(apps)).app
      const learner = await registerLearner(app, `exam-race-start-absent-${iteration}`)
      const key = randomUUID()
      const request = () => startExam(app, learner.accessToken, key)
      const [first, replay] = await blockedPair('User', learner.id, request, request)

      expect(first.statusCode, first.body).toBe(201)
      expect(replay.statusCode, replay.body).toBe(201)
      expectCanonicalReplay(first, replay)
      expect(await prisma.examAttempt.count({ where: { userId: learner.id } })).toBe(1)
      expect(await prisma.examMutation.count({
        where: { userId: learner.id, idempotencyKey: key, kind: 'START' },
      })).toBe(1)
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
      const [first, replay] = await blockedAnswerPair(
        fixture.attemptId, answer.id, request, request,
      )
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
      const answer = await prisma.examAnswer.findUniqueOrThrow({
        where: { attemptId_questionIndex: { attemptId: fixture.attemptId, questionIndex: 0 } },
      })
      const [first, replay] = await blockedMutationPair(
        fixture.attemptId, answer.id, mutation.id, request, request,
      )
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
      const [first, replay] = await blockedAnswerPair(
        fixture.attemptId, answer.id, request, request,
      )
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
      const [first, second] = await blockedAnswerPair(
        fixture.attemptId, answer.id,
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

  it('recovers durable answer progress and canonical results in a fresh Node process and Prisma client', async () => {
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

    const recovered = await runExamRecoveryChild({
      userId: learner.id,
      attemptId: fixture.attemptId,
      selectedOptionId: fixture.questions[0].options[0].id,
      answerKey,
      submitKey: randomUUID(),
      now: fixedNow.toISOString(),
    })
    expect(recovered.completion).toBe('ipc')
    expect(recovered.childPid).not.toBe(process.pid)
    expect(recovered.replay).toEqual(stripServerNow(answered.json()))
    expect(recovered.submitted).toMatchObject({ attemptId: fixture.attemptId, status: 'SUBMITTED' })

    const thirdApp = await createStudyApp(new MutableClock())
    apps.push(thirdApp)
    const result = await thirdApp.inject({
      method: 'GET', url: `${examsUrl}/${fixture.attemptId}/result`,
      headers: { authorization: `Bearer ${learner.accessToken}` },
    })
    expect(result.statusCode, result.body).toBe(200)
    expect(stripServerNow(result.json())).toEqual(recovered.submitted)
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

async function runExamRecoveryChild(input: {
  userId: string
  attemptId: string
  selectedOptionId: string
  answerKey: string
  submitKey: string
  now: string
}): Promise<{
  completion: 'ipc'
  childPid: number
  replay: Record<string, unknown>
  submitted: Record<string, unknown>
}> {
  const completionMarker = 'EXAM_RECOVERY_COMPLETE\n'
  const source = `
    const [{ PrismaPg }, { PrismaClient }, { ExamRepository }, { ExamService }] = await Promise.all([
      import('@prisma/adapter-pg'),
      import('./src/generated/prisma/client.ts'),
      import('./src/modules/exams/exam.repository.ts'),
      import('./src/modules/exams/exam.service.ts'),
    ])
    const input = JSON.parse(process.env.EXAM_RECOVERY_INPUT)
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.TEST_DATABASE_URL }) })
    let result
    try {
      const service = new ExamService(new ExamRepository(client), { now: () => new Date(input.now) })
      const replay = await service.saveAnswer(
        input.userId, input.attemptId, 0, input.answerKey,
        { selectedOptionId: input.selectedOptionId, revision: 1 },
      )
      const submitted = await service.submitExam(input.userId, input.attemptId, input.submitKey)
      result = { completion: 'ipc', childPid: process.pid, replay, submitted }
    } finally {
      await client.$disconnect()
    }
    if (!process.send) throw new Error('Exam recovery child has no IPC channel')
    process.stdout.write(${JSON.stringify('EXAM_RECOVERY_COMPLETE\n')}, () => {
      process.send(result, (error) => {
        if (error) {
          process.stderr.write(String(error))
          process.exit(1)
        }
        process.exit(0)
      })
    })
  `
  const child = spawn(process.execPath, [
    '--import', 'tsx', '--input-type=module', '--eval', source,
  ], {
    cwd: process.cwd(),
    env: { ...process.env, EXAM_RECOVERY_INPUT: JSON.stringify(input) },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  return new Promise<{
    completion: 'ipc'
    childPid: number
    replay: Record<string, unknown>
    submitted: Record<string, unknown>
  }>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let completion: {
      completion: 'ipc'
      childPid: number
      replay: Record<string, unknown>
      submitted: Record<string, unknown>
    } | undefined
    let timedOut = false
    let killEscalation: ReturnType<typeof setTimeout> | undefined
    const timeout = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      killEscalation = setTimeout(() => child.kill('SIGKILL'), 1_000)
    }, 15_000)
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object') return
      const candidate = message as Record<string, unknown>
      if (candidate.completion !== 'ipc' || candidate.childPid !== child.pid) return
      completion = candidate as typeof completion
    })
    child.once('error', (error) => {
      clearTimeout(timeout)
      if (killEscalation) clearTimeout(killEscalation)
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timeout)
      if (killEscalation) clearTimeout(killEscalation)
      if (timedOut) {
        reject(new Error(`Exam recovery child PID ${String(child.pid)} timed out: ${stderr}`))
        return
      }
      if (code !== 0) {
        reject(new Error(`Exam recovery child exited ${String(code)}: ${stderr}`))
        return
      }
      if (stdout !== completionMarker || !completion) {
        reject(new Error(`Exam recovery child closed without explicit completion: ${stdout} ${stderr}`))
        return
      }
      resolve(completion)
    })
  }).finally(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  })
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
    const firstWaiters = await waitForLockWaitDetails(blockerPid, 1)
    const firstWait = expectDirectWait(firstWaiters, table, blockerPid)
    const second = track(secondRequest())
    const completeChain = await waitForLockWaitDetails(blockerPid, 2)
    if (table === 'User') {
      expect(completeChain.filter(({ query }) => query.includes('"User"'))).toHaveLength(2)
    } else {
      expectDirectWait(completeChain, 'User', firstWait.pid)
    }
    await blocker.query('COMMIT')
    responses = await Promise.all([first, second])
  })
  if (!responses) throw new Error('Blocked requests did not settle')
  return responses
}

async function blockedStartReplay<T>(
  userId: string,
  mutationId: string,
  request: () => PromiseLike<T>,
): Promise<T> {
  let response: T | undefined
  await withRowBlocker('ExamMutation', mutationId, async (blocker, blockerPid, track) => {
    const pending = track(request())
    let userProbe: LockProbe | undefined
    try {
      const mutationWait = expectDirectWait(
        await waitForLockWaitDetails(blockerPid, 1), 'ExamMutation', blockerPid,
      )
      userProbe = await startLockProbe('User', userId)
      expectDirectWait(await waitForLockWaitDetails(blockerPid, 2), 'User', mutationWait.pid)
      await blocker.query('COMMIT')
      response = await pending
      await userProbe.close()
    } catch (error) {
      try { await blocker.query('ROLLBACK') } catch {}
      if (userProbe) await Promise.allSettled([userProbe.close()])
      await Promise.allSettled([pending])
      throw error
    }
  })
  if (response === undefined) throw new Error('Blocked start replay did not settle')
  return response
}

async function blockedAnswerPair<T>(
  attemptId: string,
  answerId: string,
  firstRequest: () => PromiseLike<T>,
  secondRequest: () => PromiseLike<T>,
): Promise<[T, T]> {
  let responses: [T, T] | undefined
  await withRowBlocker('ExamAnswer', answerId, async (blocker, blockerPid, track) => {
    let first: Promise<T> | undefined
    let second: Promise<T> | undefined
    const probes: LockProbe[] = []
    try {
      first = track(firstRequest())
      const firstWait = expectDirectWait(
        await waitForLockWaitDetails(blockerPid, 1), 'ExamAnswer', blockerPid,
      )
      probes.push(await startLockProbe('ExamAttempt', attemptId))
      expectDirectWait(await waitForLockWaitDetails(blockerPid, 2), 'ExamAttempt', firstWait.pid)
      second = track(secondRequest())
      expectDirectWait(await waitForLockWaitDetails(blockerPid, 3), 'User', firstWait.pid)
      await blocker.query('COMMIT')
      const firstResponse = await first
      await closeLockProbes(probes)
      responses = [firstResponse, await second]
    } catch (error) {
      try { await blocker.query('ROLLBACK') } catch {}
      if (first) await Promise.allSettled([first])
      await closeLockProbes(probes)
      if (second) await Promise.allSettled([second])
      throw error
    }
  })
  if (!responses) throw new Error('Blocked answer requests did not settle')
  return responses
}

async function blockedMutationPair<T>(
  attemptId: string,
  answerId: string,
  mutationId: string,
  firstRequest: () => PromiseLike<T>,
  secondRequest: () => PromiseLike<T>,
): Promise<[T, T]> {
  let responses: [T, T] | undefined
  await withRowBlocker('ExamMutation', mutationId, async (blocker, blockerPid, track) => {
    let first: Promise<T> | undefined
    let second: Promise<T> | undefined
    const probes: LockProbe[] = []
    try {
      first = track(firstRequest())
      const firstWait = expectDirectWait(
        await waitForLockWaitDetails(blockerPid, 1), 'ExamMutation', blockerPid,
      )
      probes.push(await startLockProbe('ExamAttempt', attemptId))
      probes.push(await startLockProbe('ExamAnswer', answerId))
      const heldState = await waitForLockWaitDetails(blockerPid, 3)
      expectDirectWait(heldState, 'ExamAttempt', firstWait.pid)
      expectDirectWait(heldState, 'ExamAnswer', firstWait.pid)
      second = track(secondRequest())
      expectDirectWait(await waitForLockWaitDetails(blockerPid, 4), 'User', firstWait.pid)
      await blocker.query('COMMIT')
      const firstResponse = await first
      await closeLockProbes(probes)
      responses = [firstResponse, await second]
    } catch (error) {
      try { await blocker.query('ROLLBACK') } catch {}
      if (first) await Promise.allSettled([first])
      await closeLockProbes(probes)
      if (second) await Promise.allSettled([second])
      throw error
    }
  })
  if (!responses) throw new Error('Blocked mutation requests did not settle')
  return responses
}

type LockProbe = {
  close(): Promise<void>
}

async function startLockProbe(
  table: StudyLockTable,
  rowId: string,
  createClient: () => Client = () => new Client({ connectionString: process.env.TEST_DATABASE_URL }),
): Promise<LockProbe> {
  const client = createClient()
  let began = false
  let cleanupPromise: Promise<void> | undefined
  const cleanup = () => {
    cleanupPromise ??= (async () => {
      if (began) {
        began = false
        try { await client.query('ROLLBACK') } catch {}
      }
      try { await client.end() } catch {}
    })()
    return cleanupPromise
  }
  try {
    await client.connect()
    await client.query('BEGIN')
    began = true
    const settlement = client.query(
      `SELECT id FROM "${table}" WHERE id = $1 FOR UPDATE`, [rowId],
    ).then(
      () => ({ status: 'fulfilled' }) as const,
      async (reason: unknown) => {
        await cleanup()
        return { status: 'rejected', reason } as const
      },
    )
    let closePromise: Promise<void> | undefined
    return {
      close() {
        closePromise ??= (async () => {
          const result = await settlement
          try {
            if (result.status === 'rejected') throw result.reason
          } finally {
            await cleanup()
          }
        })()
        return closePromise
      },
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}

async function closeLockProbes(probes: LockProbe[]): Promise<void> {
  const results = await Promise.allSettled(probes.map((probe) => probe.close()))
  const failure = results.find((result) => result.status === 'rejected')
  if (failure?.status === 'rejected') throw failure.reason
}

function expectDirectWait(
  waiters: LockWaitDetail[],
  table: StudyLockTable,
  blockerPid: number,
): LockWaitDetail {
  const matches = waiters.filter(({ query, blockingPids }) => (
    query.includes(`"${table}"`) && blockingPids.includes(blockerPid)
  ))
  expect(matches, `Expected one ${table} waiter blocked by PID ${blockerPid}`).toHaveLength(1)
  return matches[0]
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

function driverAdapterError(originalCode?: string): Error {
  const error = new Error('driver transaction conflict')
  error.name = 'DriverAdapterError'
  ;(error as Error & { cause?: unknown }).cause = {
    kind: 'TransactionWriteConflict',
    ...(originalCode ? { originalCode } : {}),
  }
  return error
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
