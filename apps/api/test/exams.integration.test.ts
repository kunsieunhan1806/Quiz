import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import {
  assertExamSnapshot,
  type ExamQuestionSnapshot,
} from '../src/modules/exams/exam-generator.js'
import { examRequestHash } from '../src/modules/exams/exam.service.js'
import { resetDatabase } from './database.js'
import {
  MutableClock,
  auth,
  createStudyApp,
  fixedNow,
  idempotencyHeaders,
  registerLearner,
} from './study-test-helpers.js'

const seedModuleUrl = new URL('../../../prisma/seed.ts', import.meta.url).href
const { seedDatabase } = await import(seedModuleUrl) as {
  seedDatabase(client: typeof prisma): Promise<void>
}

const examsUrl = '/api/v1/exams'
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const forbiddenPreFinalKeys = [
  'speechText',
  'sourceCardId',
  'correctOptionId',
  'explanation',
  'isCorrect',
]

type PublicQuestion = {
  id: string
  index: number
  section: 'LISTENING' | 'READING'
  kind: string
  promptVi: string
  options: Array<{ id: string; text: string }>
  selectedOptionId: string | null
  revision: number
  playCount: number
}

type AttemptResponse = {
  attemptId: string
  hskLevel: 'HSK1'
  questionCount: 10 | 20
  status: 'IN_PROGRESS'
  effectiveStatus: 'IN_PROGRESS' | 'EXPIRED'
  startedAt: string
  expiresAt: string
  finalizedAt: null
  finalizationRequired: boolean
  questions: PublicQuestion[]
  serverNow: string
}

describe('practice exam lifecycle API', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []

  beforeEach(async () => {
    await resetDatabase(prisma)
    await seedDatabase(prisma)
  })

  afterAll(async () => {
    await Promise.all(apps.map((instance) => instance.close()))
    await prisma.$disconnect()
  })

  async function app(clock = new MutableClock()) {
    const instance = await createStudyApp(clock)
    apps.push(instance)
    return instance
  }

  it('requires auth and a canonical retry key while strictly validating start and read inputs', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'exam-contract')
    const valid = { hskLevel: 'HSK1', questionCount: 10 }

    const unauthenticated = await instance.inject({
      method: 'POST', url: examsUrl, headers: { 'idempotency-key': randomUUID() }, payload: valid,
    })
    expectApiError(unauthenticated, 401, 'AUTH_REQUIRED')

    const missingKey = await instance.inject({
      method: 'POST', url: examsUrl, headers: auth(learner.accessToken), payload: valid,
    })
    expectApiError(missingKey, 400, 'IDEMPOTENCY_KEY_REQUIRED')

    for (const invalidKey of ['not-a-uuid', `${randomUUID()}, ${randomUUID()}`]) {
      const response = await instance.inject({
        method: 'POST', url: examsUrl,
        headers: { ...auth(learner.accessToken), 'idempotency-key': invalidKey },
        payload: valid,
      })
      expectApiError(response, 400, 'VALIDATION_FAILED')
      expect(response.json().error.details).toEqual([{ field: 'idempotency-key' }])
    }

    for (const invalidBody of [
      { questionCount: 10 },
      { hskLevel: 'HSK0', questionCount: 10 },
      { hskLevel: 'HSK1', questionCount: 12 },
      { ...valid, correctOptionId: randomUUID() },
    ]) {
      const response = await startExam(instance, learner.accessToken, invalidBody)
      expectApiError(response, 400, 'VALIDATION_FAILED')
    }

    const invalidRead = await instance.inject({
      method: 'GET', url: `${examsUrl}/not-a-uuid`, headers: auth(learner.accessToken),
    })
    expectApiError(invalidRead, 400, 'VALIDATION_FAILED')

    const unavailable = await startExam(instance, learner.accessToken, {
      hskLevel: 'HSK2', questionCount: 10,
    })
    expectApiError(unavailable, 422, 'EXAM_LEVEL_UNAVAILABLE')
    expect(await prisma.examAttempt.count()).toBe(0)
    expect(await prisma.examMutation.count()).toBe(0)
  })

  it.each([10, 20] as const)(
    'starts an exact %i-minute balanced exam from the public official HSK1 database deck',
    async (questionCount) => {
      const instance = await app()
      const learner = await registerLearner(instance, `exam-start-${questionCount}`)
      const officialCards = await prisma.card.findMany({
        where: {
          deck: { isOfficialSeed: true, visibility: 'PUBLIC', hskLevel: 'HSK1' },
        },
        select: { id: true },
      })
      const officialIds = new Set(officialCards.map((card) => card.id))

      const response = await startExam(instance, learner.accessToken, {
        hskLevel: 'HSK1', questionCount,
      })

      expect(response.statusCode, response.body).toBe(201)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.headers['x-ratelimit-limit']).toBe('20')
      const body = response.json<AttemptResponse>()
      expect(body).toEqual({
        attemptId: expect.stringMatching(uuidPattern),
        hskLevel: 'HSK1',
        questionCount,
        status: 'IN_PROGRESS',
        effectiveStatus: 'IN_PROGRESS',
        startedAt: fixedNow.toISOString(),
        expiresAt: new Date(fixedNow.getTime() + questionCount * 60_000).toISOString(),
        finalizedAt: null,
        finalizationRequired: false,
        questions: expect.any(Array),
        serverNow: fixedNow.toISOString(),
      })
      expect(body.questions).toHaveLength(questionCount)
      expect(body.questions.filter((question) => question.section === 'LISTENING')).toHaveLength(questionCount / 2)
      expect(body.questions.filter((question) => question.section === 'READING')).toHaveLength(questionCount / 2)
      for (const [index, question] of body.questions.entries()) {
        expect(question).toEqual({
          id: expect.stringMatching(uuidPattern),
          index,
          section: expect.stringMatching(/^(LISTENING|READING)$/),
          kind: expect.any(String),
          promptVi: expect.any(String),
          options: expect.any(Array),
          selectedOptionId: null,
          revision: 0,
          playCount: 0,
        })
        expect(question.options).toHaveLength(4)
      }
      expectPreFinalResponseSafe(body, officialIds)

      const attempt = await prisma.examAttempt.findUniqueOrThrow({ where: { id: body.attemptId } })
      assertExamSnapshot(attempt.questionSnapshot)
      const snapshot = attempt.questionSnapshot as unknown as ExamQuestionSnapshot[]
      expect(snapshot.every((question) => officialIds.has(question.sourceCardId))).toBe(true)
      expect(attempt).toMatchObject({
        userId: learner.id,
        hskLevel: 'HSK1',
        questionCount,
        status: 'IN_PROGRESS',
        startedAt: fixedNow,
        expiresAt: new Date(fixedNow.getTime() + questionCount * 60_000),
        finalizedAt: null,
      })
      expect(await prisma.examAnswer.count({ where: { attemptId: body.attemptId } })).toBe(questionCount)

      const mutation = await prisma.examMutation.findFirstOrThrow({ where: { attemptId: body.attemptId } })
      expect(mutation).toMatchObject({
        userId: learner.id,
        kind: 'START',
        questionIndex: null,
        canonicalStatus: 201,
        requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      })
      expect(JSON.stringify(mutation.canonicalOutcome)).not.toMatch(/serverNow|requestId/)
      expectPreFinalResponseSafe(mutation.canonicalOutcome, officialIds)
    },
  )

  it('replays a lost start response with fresh transport time and conflicts changed bodies before creating another attempt', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'exam-start-replay')
    const key = randomUUID()
    const payload = { hskLevel: 'HSK1', questionCount: 10 }

    const first = await startExam(instance, learner.accessToken, payload, key.toUpperCase())
    expect(first.statusCode, first.body).toBe(201)
    clock.set('2026-08-05T17:31:00.000Z')
    const replay = await startExam(instance, learner.accessToken, payload, key)
    expect(replay.statusCode, replay.body).toBe(201)
    expect(withoutServerNow(replay.json())).toEqual(withoutServerNow(first.json()))
    expect(replay.json().serverNow).toBe('2026-08-05T17:31:00.000Z')

    const conflict = await startExam(instance, learner.accessToken, {
      hskLevel: 'HSK1', questionCount: 20,
    }, key)
    expectApiError(conflict, 409, 'IDEMPOTENCY_CONFLICT')
    expect(await prisma.examAttempt.count({ where: { userId: learner.id } })).toBe(1)
    expect(await prisma.examMutation.count({ where: { userId: learner.id } })).toBe(1)
    const mutation = await prisma.examMutation.findFirstOrThrow({ where: { userId: learner.id } })
    expect(mutation.idempotencyKey).toBe(key)
    expect(JSON.stringify(mutation.canonicalOutcome)).not.toMatch(/serverNow|requestId/)
  })

  it('reads owned progress without mutation and reports effective expiry without finalizing', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'exam-read-owner')
    const other = await registerLearner(instance, 'exam-read-other')
    const started = await startExam(instance, learner.accessToken, {
      hskLevel: 'HSK1', questionCount: 10,
    })
    expect(started.statusCode, started.body).toBe(201)
    const attemptId = started.json().attemptId as string
    const before = {
      attempts: await prisma.examAttempt.count(),
      answers: await prisma.examAnswer.count(),
      mutations: await prisma.examMutation.count(),
    }

    const owned = await instance.inject({
      method: 'GET', url: `${examsUrl}/${attemptId}`, headers: auth(learner.accessToken),
    })
    expect(owned.statusCode, owned.body).toBe(200)
    expect(owned.headers['cache-control']).toBe('no-store')
    expect(owned.headers['x-ratelimit-limit']).toBe('120')
    expect(withoutServerNow(owned.json())).toEqual(withoutServerNow(started.json()))

    const foreign = await instance.inject({
      method: 'GET', url: `${examsUrl}/${attemptId}`, headers: auth(other.accessToken),
    })
    expectApiError(foreign, 404, 'EXAM_NOT_FOUND')

    clock.set(new Date(fixedNow.getTime() + 10 * 60_000))
    const expired = await instance.inject({
      method: 'GET', url: `${examsUrl}/${attemptId}`, headers: auth(learner.accessToken),
    })
    expect(expired.statusCode, expired.body).toBe(200)
    expect(expired.json()).toMatchObject({
      status: 'IN_PROGRESS',
      effectiveStatus: 'EXPIRED',
      finalizedAt: null,
      finalizationRequired: true,
      serverNow: new Date(fixedNow.getTime() + 10 * 60_000).toISOString(),
    })
    expectPreFinalResponseSafe(expired.json(), await officialSourceIds())
    expect({
      attempts: await prisma.examAttempt.count(),
      answers: await prisma.examAnswer.count(),
      mutations: await prisma.examMutation.count(),
    }).toEqual(before)
    await expect(prisma.examAttempt.findUniqueOrThrow({ where: { id: attemptId } }))
      .resolves.toMatchObject({ status: 'IN_PROGRESS', finalizedAt: null })
  })

  it('fails closed and leaks nothing when a persisted question snapshot is malformed', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'exam-corrupt-read')
    const started = await startExam(instance, learner.accessToken, {
      hskLevel: 'HSK1', questionCount: 10,
    })
    expect(started.statusCode, started.body).toBe(201)
    const attemptId = started.json().attemptId as string
    await prisma.examAttempt.update({
      where: { id: attemptId },
      data: { questionSnapshot: { sourceCardId: 'do-not-leak-this-snapshot' } },
    })

    const response = await instance.inject({
      method: 'GET', url: `${examsUrl}/${attemptId}`, headers: auth(learner.accessToken),
    })
    expectApiError(response, 500, 'INTERNAL_ERROR')
    expect(response.body).not.toContain('do-not-leak-this-snapshot')
    expect(await prisma.examMutation.count({ where: { attemptId } })).toBe(1)
  })

  it('strictly validates and authorizes every remaining lifecycle route without recording pre-domain failures', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'exam-mutation-contract')
    const other = await registerLearner(instance, 'exam-mutation-contract-other')
    const started = await startExam(instance, learner.accessToken, { hskLevel: 'HSK1', questionCount: 10 })
    const attemptId = started.json().attemptId as string
    const optionId = started.json<AttemptResponse>().questions[0].options[0].id
    const initialMutations = await prisma.examMutation.count({ where: { attemptId } })

    const unauthenticated = await instance.inject({
      method: 'PUT', url: `${examsUrl}/${attemptId}/answers/0`,
      headers: { 'idempotency-key': randomUUID() }, payload: { selectedOptionId: optionId, revision: 1 },
    })
    expectApiError(unauthenticated, 401, 'AUTH_REQUIRED')
    const missingKey = await instance.inject({
      method: 'POST', url: `${examsUrl}/${attemptId}/submit`, headers: auth(learner.accessToken), payload: {},
    })
    expectApiError(missingKey, 400, 'IDEMPOTENCY_KEY_REQUIRED')

    for (const request of [
      { method: 'PUT' as const, url: `${examsUrl}/not-a-uuid/answers/0`, payload: { selectedOptionId: optionId, revision: 1 } },
      { method: 'PUT' as const, url: `${examsUrl}/${attemptId}/answers/20`, payload: { selectedOptionId: optionId, revision: 1 } },
      { method: 'PUT' as const, url: `${examsUrl}/${attemptId}/answers/0`, payload: { selectedOptionId: optionId, revision: 0 } },
      { method: 'PUT' as const, url: `${examsUrl}/${attemptId}/answers/0`, payload: { selectedOptionId: optionId, revision: 1, isCorrect: true } },
      { method: 'POST' as const, url: `${examsUrl}/${attemptId}/questions/-1/play`, payload: {} },
      { method: 'POST' as const, url: `${examsUrl}/${attemptId}/questions/0/play`, payload: { extra: true } },
      { method: 'POST' as const, url: `${examsUrl}/${attemptId}/submit`, payload: { extra: true } },
    ]) {
      const response = await instance.inject({ ...request, headers: idempotencyHeaders(learner.accessToken) })
      expectApiError(response, 400, 'VALIDATION_FAILED')
    }

    for (const foreign of [
      await instance.inject({
        method: 'PUT', url: `${examsUrl}/${attemptId}/answers/0`,
        headers: idempotencyHeaders(other.accessToken), payload: { selectedOptionId: optionId, revision: 1 },
      }),
      await instance.inject({
        method: 'POST', url: `${examsUrl}/${attemptId}/questions/0/play`,
        headers: idempotencyHeaders(other.accessToken), payload: {},
      }),
      await instance.inject({
        method: 'POST', url: `${examsUrl}/${attemptId}/submit`,
        headers: idempotencyHeaders(other.accessToken), payload: {},
      }),
      await instance.inject({
        method: 'GET', url: `${examsUrl}/${attemptId}/result`, headers: auth(other.accessToken),
      }),
    ]) expectApiError(foreign, 404, 'EXAM_NOT_FOUND')
    expect(await prisma.examMutation.count({ where: { attemptId } })).toBe(initialMutations)
  })

  it('saves revisioned answers retry-safely, records deterministic domain errors, and never reveals correctness', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'exam-answer')
    const started = await startExam(instance, learner.accessToken, { hskLevel: 'HSK1', questionCount: 10 })
    const body = started.json<AttemptResponse>()
    const attemptId = body.attemptId
    const firstOption = body.questions[0].options[0].id
    const secondOption = body.questions[0].options[1].id
    const key = randomUUID()

    const saved = await answerExam(instance, learner.accessToken, attemptId, 0, {
      selectedOptionId: firstOption, revision: 1,
    }, key.toUpperCase())
    expect(saved.statusCode, saved.body).toBe(200)
    expect(saved.headers['cache-control']).toBe('no-store')
    expect(saved.headers['x-ratelimit-limit']).toBe('240')
    expect(saved.json()).toEqual({
      attemptId, questionIndex: 0, selectedOptionId: firstOption, revision: 1,
      answeredAt: fixedNow.toISOString(), serverNow: fixedNow.toISOString(),
    })
    expectPreFinalResponseSafe(saved.json(), await officialSourceIds())

    clock.set('2026-08-05T17:31:00.000Z')
    const replay = await answerExam(instance, learner.accessToken, attemptId, 0, {
      selectedOptionId: firstOption, revision: 1,
    }, key)
    expect(replay.statusCode, replay.body).toBe(200)
    expect(withoutServerNow(replay.json())).toEqual(withoutServerNow(saved.json()))
    expect(replay.json().serverNow).toBe('2026-08-05T17:31:00.000Z')

    const semanticReplay = await answerExam(instance, learner.accessToken, attemptId, 0, {
      selectedOptionId: firstOption, revision: 1,
    })
    expect(semanticReplay.statusCode, semanticReplay.body).toBe(200)
    expect(withoutServerNow(semanticReplay.json())).toEqual(withoutServerNow(saved.json()))

    const advanced = await answerExam(instance, learner.accessToken, attemptId, 0, {
      selectedOptionId: secondOption, revision: 3,
    })
    expect(advanced.statusCode, advanced.body).toBe(200)
    expect(advanced.json()).toMatchObject({ selectedOptionId: secondOption, revision: 3 })
    expect(JSON.stringify(advanced.json())).not.toContain('isCorrect')

    for (const stale of [
      { selectedOptionId: firstOption, revision: 3 },
      { selectedOptionId: secondOption, revision: 2 },
    ]) {
      const staleKey = randomUUID()
      const first = await answerExam(instance, learner.accessToken, attemptId, 0, stale, staleKey)
      expectApiError(first, 409, 'EXAM_ANSWER_STALE')
      const replayError = await answerExam(instance, learner.accessToken, attemptId, 0, stale, staleKey)
      expectApiError(replayError, 409, 'EXAM_ANSWER_STALE')
      expect(replayError.json().error.requestId).not.toBe(first.json().error.requestId)
    }

    const invalidKey = randomUUID()
    const invalidOption = await answerExam(instance, learner.accessToken, attemptId, 0, {
      selectedOptionId: randomUUID(), revision: 4,
    }, invalidKey)
    expectApiError(invalidOption, 400, 'EXAM_OPTION_INVALID')
    const invalidMutation = await prisma.examMutation.findUniqueOrThrow({
      where: { userId_idempotencyKey: { userId: learner.id, idempotencyKey: invalidKey } },
    })
    expect(invalidMutation).toMatchObject({ kind: 'ANSWER', questionIndex: 0, canonicalStatus: 400 })
    expect(invalidMutation.canonicalOutcome).toEqual({
      code: 'EXAM_OPTION_INVALID',
      message: 'Selected option does not belong to this question',
      details: null,
    })
    expect(JSON.stringify(invalidMutation.canonicalOutcome)).not.toMatch(/requestId|serverNow|correctOptionId/)
    await expect(prisma.examAnswer.findUniqueOrThrow({
      where: { attemptId_questionIndex: { attemptId, questionIndex: 0 } },
    })).resolves.toMatchObject({ selectedOptionId: secondOption, revision: 3, isCorrect: null })
  })

  it('plays listening prompts at most twice and replays lost responses without consuming another play', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'exam-play')
    const started = await startExam(instance, learner.accessToken, { hskLevel: 'HSK1', questionCount: 10 })
    const body = started.json<AttemptResponse>()
    const attemptId = body.attemptId
    const key = randomUUID()

    const first = await playQuestion(instance, learner.accessToken, attemptId, 0, key)
    expect(first.statusCode, first.body).toBe(200)
    expect(first.headers['cache-control']).toBe('no-store')
    expect(first.headers['x-ratelimit-limit']).toBe('120')
    expect(first.json()).toEqual({
      speechText: expect.any(String), playCount: 1, remainingPlays: 1, serverNow: fixedNow.toISOString(),
    })
    expect(first.body).not.toContain('sourceCardId')
    for (const keyName of ['correctOptionId', 'explanation', 'isCorrect']) {
      expect(first.body).not.toContain(`"${keyName}"`)
    }
    clock.set('2026-08-05T17:31:00.000Z')
    const replay = await playQuestion(instance, learner.accessToken, attemptId, 0, key)
    expect(withoutServerNow(replay.json())).toEqual(withoutServerNow(first.json()))
    expect(replay.json().serverNow).toBe('2026-08-05T17:31:00.000Z')

    const second = await playQuestion(instance, learner.accessToken, attemptId, 0)
    expect(second.json()).toMatchObject({ playCount: 2, remainingPlays: 0 })
    const thirdKey = randomUUID()
    const third = await playQuestion(instance, learner.accessToken, attemptId, 0, thirdKey)
    expectApiError(third, 409, 'EXAM_PLAY_LIMIT')
    const thirdReplay = await playQuestion(instance, learner.accessToken, attemptId, 0, thirdKey)
    expectApiError(thirdReplay, 409, 'EXAM_PLAY_LIMIT')

    const readingIndex = body.questions.find((question) => question.section === 'READING')!.index
    const reading = await playQuestion(instance, learner.accessToken, attemptId, readingIndex)
    expectApiError(reading, 409, 'EXAM_QUESTION_NOT_LISTENING')
    await expect(prisma.examAnswer.findUniqueOrThrow({
      where: { attemptId_questionIndex: { attemptId, questionIndex: 0 } },
    })).resolves.toMatchObject({ playCount: 2 })
    expect(await prisma.examMutation.count({ where: { attemptId, kind: 'PLAY' } })).toBe(4)
    const playMutations = await prisma.examMutation.findMany({ where: { attemptId, kind: 'PLAY' } })
    expect(playMutations.map((mutation) => mutation.canonicalStatus).sort()).toEqual([200, 200, 409, 409])
    for (const mutation of playMutations) {
      expect(JSON.stringify(mutation.canonicalOutcome)).not.toMatch(/requestId|serverNow|sourceCardId|correctOptionId/)
    }
  })

  it('gates results, finalizes early with integer section scores, and replays submit outcomes under old and new keys', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'exam-submit')
    const started = await startExam(instance, learner.accessToken, { hskLevel: 'HSK1', questionCount: 10 })
    const body = started.json<AttemptResponse>()
    const attempt = await prisma.examAttempt.findUniqueOrThrow({ where: { id: body.attemptId } })
    assertExamSnapshot(attempt.questionSnapshot)
    const snapshot = attempt.questionSnapshot as unknown as ExamQuestionSnapshot[]

    const unavailable = await instance.inject({
      method: 'GET', url: `${examsUrl}/${body.attemptId}/result`, headers: auth(learner.accessToken),
    })
    expectApiError(unavailable, 409, 'EXAM_RESULT_UNAVAILABLE')
    expect(unavailable.headers['x-ratelimit-limit']).toBe('120')

    for (const questionIndex of [0, 1, 5]) {
      const response = await answerExam(instance, learner.accessToken, body.attemptId, questionIndex, {
        selectedOptionId: snapshot[questionIndex].correctOptionId, revision: 1,
      })
      expect(response.statusCode, response.body).toBe(200)
    }
    const wrongIndex = 6
    const wrongOption = snapshot[wrongIndex].options.find((option) => option.id !== snapshot[wrongIndex].correctOptionId)!.id
    expect((await answerExam(instance, learner.accessToken, body.attemptId, wrongIndex, {
      selectedOptionId: wrongOption, revision: 1,
    })).statusCode).toBe(200)

    const submitKey = randomUUID()
    const submitted = await submitExam(instance, learner.accessToken, body.attemptId, submitKey)
    expect(submitted.statusCode, submitted.body).toBe(200)
    expect(submitted.headers['cache-control']).toBe('no-store')
    expect(submitted.headers['x-ratelimit-limit']).toBe('20')
    expect(submitted.json()).toMatchObject({
      attemptId: body.attemptId,
      status: 'SUBMITTED',
      finalizedAt: fixedNow.toISOString(),
      totalScore: 30,
      listeningScore: 40,
      readingScore: 20,
      questions: expect.any(Array),
      serverNow: fixedNow.toISOString(),
    })
    expectFinalResultSafeAndComplete(submitted.json(), snapshot)

    clock.set('2026-08-05T17:31:00.000Z')
    const replay = await submitExam(instance, learner.accessToken, body.attemptId, submitKey)
    expect(withoutServerNow(replay.json())).toEqual(withoutServerNow(submitted.json()))
    expect(replay.json().serverNow).toBe('2026-08-05T17:31:00.000Z')
    const newKey = await submitExam(instance, learner.accessToken, body.attemptId)
    expect(withoutServerNow(newKey.json())).toEqual(withoutServerNow(submitted.json()))

    const result = await instance.inject({
      method: 'GET', url: `${examsUrl}/${body.attemptId}/result`, headers: auth(learner.accessToken),
    })
    expect(result.statusCode, result.body).toBe(200)
    expect(result.headers['cache-control']).toBe('no-store')
    expect(withoutServerNow(result.json())).toEqual(withoutServerNow(submitted.json()))
    expectFinalResultSafeAndComplete(result.json(), snapshot)
    expect(await prisma.examMutation.count({ where: { attemptId: body.attemptId, kind: 'SUBMIT' } })).toBe(2)
    const submitMutations = await prisma.examMutation.findMany({
      where: { attemptId: body.attemptId, kind: 'SUBMIT' },
    })
    for (const mutation of submitMutations) {
      expect(mutation.canonicalStatus).toBe(200)
      expect(JSON.stringify(mutation.canonicalOutcome)).not.toMatch(/requestId|serverNow/)
      for (const question of snapshot) {
        expect(JSON.stringify(mutation.canonicalOutcome)).not.toContain(question.sourceCardId)
      }
    }
    await expect(prisma.examAttempt.findUniqueOrThrow({ where: { id: body.attemptId } })).resolves.toMatchObject({
      status: 'SUBMITTED', finalizedAt: fixedNow, totalScore: 30, listeningScore: 40, readingScore: 20,
    })
  })

  it('finalizes at the deadline as EXPIRED and checks idempotency conflicts before finalized shortcuts', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'exam-expired-submit')
    const started = await startExam(instance, learner.accessToken, { hskLevel: 'HSK1', questionCount: 10 })
    const body = started.json<AttemptResponse>()
    const answerKey = randomUUID()
    const firstOption = body.questions[0].options[0].id
    const secondOption = body.questions[0].options[1].id
    expect((await answerExam(instance, learner.accessToken, body.attemptId, 0, {
      selectedOptionId: firstOption, revision: 1,
    }, answerKey)).statusCode).toBe(200)

    clock.set(new Date(fixedNow.getTime() + 10 * 60_000))
    const submitted = await submitExam(instance, learner.accessToken, body.attemptId)
    expect(submitted.statusCode, submitted.body).toBe(200)
    expect(submitted.json()).toMatchObject({ status: 'EXPIRED', finalizedAt: clock.now().toISOString() })

    const conflict = await answerExam(instance, learner.accessToken, body.attemptId, 0, {
      selectedOptionId: secondOption, revision: 2,
    }, answerKey)
    expectApiError(conflict, 409, 'IDEMPOTENCY_CONFLICT')
    const closed = await answerExam(instance, learner.accessToken, body.attemptId, 0, {
      selectedOptionId: secondOption, revision: 2,
    })
    expectApiError(closed, 409, 'EXAM_FINALIZED')
  })

  it('fails closed when valid-looking immutable canonical outcomes are not bound to authoritative state', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'exam-corrupt-ledger')
    const payload = { hskLevel: 'HSK1' as const, questionCount: 10 as const }
    const started = await startExam(instance, learner.accessToken, payload)
    const startBody = started.json<AttemptResponse>()
    const attempt = await prisma.examAttempt.findUniqueOrThrow({ where: { id: startBody.attemptId } })
    assertExamSnapshot(attempt.questionSnapshot)
    const snapshot = attempt.questionSnapshot as unknown as ExamQuestionSnapshot[]
    const persistedSecret = snapshot[0].sourceCardId

    const forgedStartKey = randomUUID()
    await prisma.examMutation.create({ data: {
      userId: learner.id,
      attemptId: startBody.attemptId,
      kind: 'START',
      questionIndex: null,
      idempotencyKey: forgedStartKey,
      requestHash: examRequestHash('START', payload),
      canonicalStatus: 201,
      canonicalOutcome: { ...withoutServerNow(startBody), attemptId: persistedSecret },
    } })
    expectSafeCorruption(await startExam(instance, learner.accessToken, payload, forgedStartKey), persistedSecret)

    const answerInput = { selectedOptionId: startBody.questions[0].options[0].id, revision: 1 }
    const forgedAnswerKey = randomUUID()
    await prisma.examMutation.create({ data: {
      userId: learner.id,
      attemptId: startBody.attemptId,
      kind: 'ANSWER',
      questionIndex: 0,
      idempotencyKey: forgedAnswerKey,
      requestHash: examRequestHash('ANSWER', { attemptId: startBody.attemptId, questionIndex: 0, ...answerInput }),
      canonicalStatus: 200,
      canonicalOutcome: {
        attemptId: startBody.attemptId,
        questionIndex: 0,
        selectedOptionId: persistedSecret,
        revision: 1,
        answeredAt: fixedNow.toISOString(),
      },
    } })
    expectSafeCorruption(
      await answerExam(instance, learner.accessToken, startBody.attemptId, 0, answerInput, forgedAnswerKey),
      persistedSecret,
    )

    const forgedPlayKey = randomUUID()
    await prisma.examMutation.create({ data: {
      userId: learner.id,
      attemptId: startBody.attemptId,
      kind: 'PLAY',
      questionIndex: 0,
      idempotencyKey: forgedPlayKey,
      requestHash: examRequestHash('PLAY', { attemptId: startBody.attemptId, questionIndex: 0 }),
      canonicalStatus: 200,
      canonicalOutcome: { speechText: persistedSecret, playCount: 1, remainingPlays: 1 },
    } })
    expectSafeCorruption(
      await playQuestion(instance, learner.accessToken, startBody.attemptId, 0, forgedPlayKey),
      persistedSecret,
    )

    const errorInput = { selectedOptionId: startBody.questions[0].options[1].id, revision: 2 }
    for (const [canonicalStatus, canonicalOutcome] of [
      [201, { code: 'EXAM_ANSWER_STALE', message: 'Answer revision is stale', details: null }],
      [409, { code: 'PERSISTED_SECRET', message: persistedSecret, details: null }],
      [409, { code: 'EXAM_ANSWER_STALE', message: persistedSecret, details: null }],
      [409, { code: 'EXAM_ANSWER_STALE', message: 'Answer revision is stale', details: { secret: persistedSecret } }],
    ] as const) {
      const forgedErrorKey = randomUUID()
      await prisma.examMutation.create({ data: {
        userId: learner.id,
        attemptId: startBody.attemptId,
        kind: 'ANSWER',
        questionIndex: 0,
        idempotencyKey: forgedErrorKey,
        requestHash: examRequestHash('ANSWER', { attemptId: startBody.attemptId, questionIndex: 0, ...errorInput }),
        canonicalStatus,
        canonicalOutcome,
      } })
      expectSafeCorruption(
        await answerExam(instance, learner.accessToken, startBody.attemptId, 0, errorInput, forgedErrorKey),
        persistedSecret,
      )
    }

    const submitted = await submitExam(instance, learner.accessToken, startBody.attemptId)
    expect(submitted.statusCode, submitted.body).toBe(200)
    const forgedSubmitKey = randomUUID()
    const forgedResult = withoutServerNow(submitted.json()) as {
      questions: Array<Record<string, unknown>>
    } & Record<string, unknown>
    forgedResult.questions = forgedResult.questions.map((question, index) => (
      index === 0 ? { ...question, explanation: persistedSecret } : question
    ))
    await prisma.examMutation.create({ data: {
      userId: learner.id,
      attemptId: startBody.attemptId,
      kind: 'SUBMIT',
      questionIndex: null,
      idempotencyKey: forgedSubmitKey,
      requestHash: examRequestHash('SUBMIT', { attemptId: startBody.attemptId }),
      canonicalStatus: 200,
      canonicalOutcome: forgedResult,
    } })
    expectSafeCorruption(
      await submitExam(instance, learner.accessToken, startBody.attemptId, forgedSubmitKey),
      persistedSecret,
    )

    for (const mutation of await prisma.examMutation.findMany({ where: { attemptId: startBody.attemptId } })) {
      expect(JSON.stringify(mutation.canonicalOutcome)).not.toMatch(/requestId|serverNow/)
    }
  })

  it.each([
    ['non-HSK1 level', { hskLevel: 'HSK2' as const }],
    ['non-canonical duration', { expiresAt: new Date(fixedNow.getTime() + 9 * 60_000) }],
    ['submitted at the deadline', {
      status: 'SUBMITTED' as const,
      finalizedAt: new Date(fixedNow.getTime() + 10 * 60_000),
      totalScore: 0,
      listeningScore: 0,
      readingScore: 0,
    }],
    ['expired before the deadline', {
      status: 'EXPIRED' as const,
      finalizedAt: new Date(fixedNow.getTime() + 9 * 60_000),
      totalScore: 0,
      listeningScore: 0,
      readingScore: 0,
    }],
  ])('fails closed for valid-shaped persisted attempt corruption: %s', async (_label, corruption) => {
    const instance = await app()
    const learner = await registerLearner(
      instance,
      `exam-corrupt-${String(_label).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    )
    const started = await startExam(instance, learner.accessToken, { hskLevel: 'HSK1', questionCount: 10 })
    const attemptId = started.json().attemptId as string
    await prisma.examAttempt.update({ where: { id: attemptId }, data: corruption })

    const response = await instance.inject({
      method: 'GET', url: `${examsUrl}/${attemptId}`, headers: auth(learner.accessToken),
    })
    expectSafeCorruption(response, attemptId)
  })

  it('isolates route rate-limit buckets and returns a safe no-store 429 after the start bucket is exhausted', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'exam-rate-isolation')
    const key = randomUUID()
    const payload = { hskLevel: 'HSK1', questionCount: 10 }
    const started = await startExam(instance, learner.accessToken, payload, key)
    expect(started.statusCode, started.body).toBe(201)
    expect(started.headers['x-ratelimit-remaining']).toBe('19')
    let replay = started
    for (let requestNumber = 2; requestNumber <= 20; requestNumber += 1) {
      replay = await startExam(instance, learner.accessToken, payload, key)
      expect(replay.statusCode, replay.body).toBe(201)
    }
    expect(replay.headers['x-ratelimit-remaining']).toBe('0')

    const limited = await startExam(instance, learner.accessToken, payload, key)
    expectApiError(limited, 429, 'RATE_LIMITED')
    const read = await instance.inject({
      method: 'GET', url: `${examsUrl}/${started.json().attemptId as string}`, headers: auth(learner.accessToken),
    })
    expect(read.statusCode, read.body).toBe(200)
    expect(read.headers['x-ratelimit-limit']).toBe('120')
    expect(read.headers['x-ratelimit-remaining']).toBe('119')
  })
})

function startExam(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  payload: unknown,
  key = randomUUID(),
) {
  return instance.inject({
    method: 'POST',
    url: examsUrl,
    headers: idempotencyHeaders(accessToken, key),
    payload,
  })
}

function answerExam(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  attemptId: string,
  questionIndex: number,
  payload: unknown,
  key = randomUUID(),
) {
  return instance.inject({
    method: 'PUT',
    url: `${examsUrl}/${attemptId}/answers/${questionIndex}`,
    headers: idempotencyHeaders(accessToken, key),
    payload,
  })
}

function playQuestion(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  attemptId: string,
  questionIndex: number,
  key = randomUUID(),
) {
  return instance.inject({
    method: 'POST',
    url: `${examsUrl}/${attemptId}/questions/${questionIndex}/play`,
    headers: idempotencyHeaders(accessToken, key),
    payload: {},
  })
}

function submitExam(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  attemptId: string,
  key = randomUUID(),
) {
  return instance.inject({
    method: 'POST',
    url: `${examsUrl}/${attemptId}/submit`,
    headers: idempotencyHeaders(accessToken, key),
    payload: {},
  })
}

function expectApiError(
  response: Awaited<ReturnType<Awaited<ReturnType<typeof buildApp>>['inject']>>,
  statusCode: number,
  code: string,
): void {
  expect(response.statusCode, response.body).toBe(statusCode)
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.json().error).toMatchObject({
    code,
    message: expect.any(String),
    requestId: response.headers['x-request-id'],
  })
  expect(response.json().error).toHaveProperty('details')
  expect(Object.keys(response.json())).toEqual(['error'])
  expect(response.json()).not.toHaveProperty('serverNow')
}

function expectSafeCorruption(
  response: Awaited<ReturnType<Awaited<ReturnType<typeof buildApp>>['inject']>>,
  persistedSecret: string,
): void {
  expectApiError(response, 500, 'INTERNAL_ERROR')
  expect(response.body).not.toContain(persistedSecret)
}

function expectPreFinalResponseSafe(value: unknown, sourceIds: ReadonlySet<string>): void {
  const raw = JSON.stringify(value)
  for (const key of forbiddenPreFinalKeys) expect(raw).not.toContain(`"${key}"`)
  for (const sourceId of sourceIds) expect(raw).not.toContain(sourceId)
}

function withoutServerNow<T extends Record<string, unknown>>(value: T): Omit<T, 'serverNow'> {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => key !== 'serverNow'),
  ) as Omit<T, 'serverNow'>
}

async function officialSourceIds(): Promise<Set<string>> {
  const cards = await prisma.card.findMany({
    where: { deck: { isOfficialSeed: true, visibility: 'PUBLIC', hskLevel: 'HSK1' } },
    select: { id: true },
  })
  return new Set(cards.map((card) => card.id))
}

function expectFinalResultSafeAndComplete(value: unknown, snapshot: ExamQuestionSnapshot[]): void {
  const raw = JSON.stringify(value)
  for (const question of snapshot) expect(raw).not.toContain(question.sourceCardId)
  const result = value as { questions: Array<Record<string, unknown>> }
  expect(result.questions).toHaveLength(snapshot.length)
  for (const [index, question] of result.questions.entries()) {
    expect(question).toMatchObject({
      id: snapshot[index].id,
      index,
      revision: expect.any(Number),
      playCount: expect.any(Number),
      speechText: snapshot[index].speechText,
      correctOptionId: snapshot[index].correctOptionId,
      explanation: snapshot[index].explanation,
      isCorrect: expect.any(Boolean),
    })
    expect(question).toHaveProperty('selectedOptionId')
    expect(question).not.toHaveProperty('sourceCardId')
  }
}
