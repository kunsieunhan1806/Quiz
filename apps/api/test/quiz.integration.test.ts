import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'
import { waitForLockWait, withRowBlocker } from './deck-lock-harness.js'
import {
  MutableClock,
  auth,
  createDeckFixture,
  createStudyApp,
  fixedNow,
  idempotencyHeaders,
  jwtAccessSecret,
  registerLearner,
  startSession,
} from './study-test-helpers.js'

describe('deck quiz API', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []

  beforeEach(async () => { await resetDatabase(prisma) })
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()))
    await prisma.$disconnect()
  })

  async function app(clock = new MutableClock()) {
    const instance = await createStudyApp(clock)
    apps.push(instance)
    return instance
  }

  it('requires authentication, a canonical UUID retry header, and the exact bounded issuance body', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'quiz-contract')
    const deck = await distinctDeck(learner.id)
    const session = await startSession(instance, learner.accessToken, 'QUIZ', deck.id)
    const payload = { deckId: deck.id, sessionId: session.json().id, questionCount: 3 }

    const unauthenticated = await instance.inject({
      method: 'POST', url: '/api/v1/study/quiz', headers: { 'idempotency-key': randomUUID() }, payload,
    })
    expect(unauthenticated.statusCode).toBe(401)
    expect(unauthenticated.json().error).toMatchObject({ code: 'AUTH_REQUIRED' })

    const missing = await instance.inject({
      method: 'POST', url: '/api/v1/study/quiz', headers: auth(learner.accessToken), payload,
    })
    expect(missing.statusCode).toBe(400)
    expect(missing.json().error).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED', details: null })

    for (const invalid of ['not-a-uuid', `${randomUUID()}, ${randomUUID()}`]) {
      const response = await instance.inject({
        method: 'POST', url: '/api/v1/study/quiz',
        headers: { ...auth(learner.accessToken), 'idempotency-key': invalid }, payload,
      })
      expect(response.statusCode).toBe(400)
      expect(response.json().error).toMatchObject({
        code: 'VALIDATION_FAILED', details: [{ field: 'idempotency-key' }],
      })
    }

    for (const invalidPayload of [
      { ...payload, questionCount: 0 },
      { ...payload, questionCount: 51 },
      { ...payload, correctOptionId: randomUUID() },
    ]) {
      const response = await instance.inject({
        method: 'POST', url: '/api/v1/study/quiz',
        headers: idempotencyHeaders(learner.accessToken), payload: invalidPayload,
      })
      expect(response.statusCode).toBe(400)
      expect(response.json().error).toMatchObject({ code: 'VALIDATION_FAILED' })
    }
    expect(await prisma.quizIssuance.count()).toBe(0)
  })

  it('revalidates visible deck access and an owned open matching QUIZ session under locks', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'quiz-lock-matrix')
    const other = await registerLearner(instance, 'quiz-lock-matrix-other')
    const firstDeck = await distinctDeck(learner.id, 'First')
    const secondDeck = await distinctDeck(learner.id, 'Second')
    const publicForeign = await distinctDeck(other.id, 'Foreign', 'PUBLIC')

    const valid = await startSession(instance, learner.accessToken, 'QUIZ', firstDeck.id)
    const accepted = await issueQuiz(instance, learner.accessToken, randomUUID(), {
      deckId: firstDeck.id, sessionId: valid.json().id, questionCount: 2,
    })
    expect(accepted.statusCode, accepted.body).toBe(200)

    const foreignSession = await startSession(instance, other.accessToken, 'QUIZ', publicForeign.id)
    const foreign = await issueQuiz(instance, learner.accessToken, randomUUID(), {
      deckId: publicForeign.id, sessionId: foreignSession.json().id, questionCount: 2,
    })
    expect(foreign.statusCode).toBe(404)
    expect(foreign.json().error).toMatchObject({ code: 'STUDY_SESSION_NOT_FOUND', details: null })

    const closedSession = await startSession(instance, learner.accessToken, 'QUIZ', firstDeck.id)
    await prisma.studySession.update({
      where: { id: closedSession.json().id },
      data: { endedAt: fixedNow, durationSeconds: 0 },
    })
    const closed = await issueQuiz(instance, learner.accessToken, randomUUID(), {
      deckId: firstDeck.id, sessionId: closedSession.json().id, questionCount: 2,
    })
    expect(closed.statusCode).toBe(409)
    expect(closed.json().error).toMatchObject({ code: 'STUDY_SESSION_CLOSED', details: null })

    const flashcard = await startSession(instance, learner.accessToken, 'FLASHCARD', firstDeck.id)
    const wrongMode = await issueQuiz(instance, learner.accessToken, randomUUID(), {
      deckId: firstDeck.id, sessionId: flashcard.json().id, questionCount: 2,
    })
    expect(wrongMode.statusCode).toBe(409)
    expect(wrongMode.json().error).toMatchObject({ code: 'STUDY_SESSION_MODE_MISMATCH', details: null })

    const mismatchSession = await startSession(instance, learner.accessToken, 'QUIZ', firstDeck.id)
    const wrongDeck = await issueQuiz(instance, learner.accessToken, randomUUID(), {
      deckId: secondDeck.id, sessionId: mismatchSession.json().id, questionCount: 2,
    })
    expect(wrongDeck.statusCode).toBe(409)
    expect(wrongDeck.json().error).toMatchObject({ code: 'STUDY_SESSION_DECK_MISMATCH', details: null })

    const visibleSession = await startSession(instance, learner.accessToken, 'QUIZ', publicForeign.id)
    await prisma.deck.update({ where: { id: publicForeign.id }, data: { visibility: 'PRIVATE' } })
    const hidden = await issueQuiz(instance, learner.accessToken, randomUUID(), {
      deckId: publicForeign.id, sessionId: visibleSession.json().id, questionCount: 2,
    })
    expect(hidden.statusCode).toBe(404)
    expect(hidden.json().error).toMatchObject({ code: 'DECK_NOT_FOUND', details: null })
  })

  it('issues only public question fields, opaque non-JWT tokens, encrypted replay data, and exact snapshots', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'quiz-secrecy')
    const deck = await distinctDeck(learner.id)
    const session = await startSession(instance, learner.accessToken, 'QUIZ', deck.id)
    const key = randomUUID()

    const response = await issueQuiz(instance, learner.accessToken, key.toUpperCase(), {
      deckId: deck.id, sessionId: session.json().id, questionCount: 10,
    })

    expect(response.statusCode, response.body).toBe(200)
    const body = response.json<QuizResponse>()
    expect(body.questions).toHaveLength(10)
    expect(JSON.stringify(body)).not.toMatch(/correctOptionId|explanation|cardId/i)
    for (const question of body.questions) {
      expect(question).toEqual({
        questionId: expect.stringMatching(uuidPattern),
        questionToken: expect.stringMatching(base64urlTokenPattern),
        type: expect.stringMatching(/^(HANZI_TO_MEANING|MEANING_TO_HANZI|PINYIN_TO_HANZI)$/),
        prompt: expect.any(String),
        options: expect.any(Array),
      })
      expect(question.options).toHaveLength(4)
      expect(new Set(question.options.map((option) => option.label)).size).toBe(4)
      const tokenBytes = Buffer.from(question.questionToken, 'base64url')
      expect(tokenBytes).toHaveLength(32)
      expect(() => JSON.parse(tokenBytes.toString('utf8'))).toThrow()
      const cannotAuthenticate = await instance.inject({
        method: 'GET', url: '/api/v1/users/me/stats', headers: auth(question.questionToken),
      })
      expect(cannotAuthenticate.statusCode).toBe(401)
      expect(cannotAuthenticate.json().error).toMatchObject({ code: 'AUTH_REQUIRED' })
    }

    const issuance = await prisma.quizIssuance.findUniqueOrThrow({ where: { sessionId: session.json().id } })
    const snapshots = await prisma.quizQuestionSnapshot.findMany({
      where: { issuanceId: issuance.id }, orderBy: { position: 'asc' },
    })
    expect(issuance).toMatchObject({
      userId: learner.id,
      sessionId: session.json().id,
      idempotencyKey: key,
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(issuance.responseNonce).toHaveLength(12)
    expect(issuance.responseTag).toHaveLength(16)
    expect(Buffer.from(issuance.responseCiphertext).equals(Buffer.from(JSON.stringify(body), 'utf8'))).toBe(false)
    expect(snapshots).toHaveLength(10)
    for (const [position, snapshot] of snapshots.entries()) {
      const question = body.questions[position]
      expect(snapshot).toMatchObject({
        jti: question.questionId,
        userId: learner.id,
        deckId: deck.id,
        sessionId: session.json().id,
        position,
        prompt: question.prompt,
        options: question.options,
        expiresAt: new Date(fixedNow.getTime() + 15 * 60_000),
      })
      expect(snapshot.tokenHash).toBe(createHash('sha256')
        .update('hanzi-study-quiz-token:v1\0')
        .update(question.questionToken)
        .digest('hex'))
      expect(JSON.stringify(snapshot)).not.toContain(question.questionToken)
      expect(Buffer.concat([
        issuance.responseCiphertext, issuance.responseNonce, issuance.responseTag,
      ]).includes(Buffer.from(question.questionToken, 'utf8'))).toBe(false)
    }
  })

  it('returns 2–3 option fallbacks and omits ineligible question types without duplicate displays', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'quiz-small-decks')
    const fixtures = [
      {
        cards: sourceCards.slice(0, 2),
        expectedQuestions: 6,
        expectedOptions: 2,
        expectedTypes: ['HANZI_TO_MEANING', 'MEANING_TO_HANZI', 'PINYIN_TO_HANZI'],
      },
      {
        cards: sourceCards.slice(0, 3),
        expectedQuestions: 9,
        expectedOptions: 3,
        expectedTypes: ['HANZI_TO_MEANING', 'MEANING_TO_HANZI', 'PINYIN_TO_HANZI'],
      },
      {
        cards: [sourceCards[0], { ...sourceCards[0] }, sourceCards[1]],
        expectedQuestions: 6,
        expectedOptions: 2,
        expectedTypes: ['HANZI_TO_MEANING', 'MEANING_TO_HANZI', 'PINYIN_TO_HANZI'],
      },
      {
        cards: sourceCards.slice(0, 3).map((card) => ({ ...card, hanzi: '同', pinyin: 'tóng' })),
        expectedQuestions: 0,
        expectedOptions: 0,
        expectedTypes: [],
      },
      {
        cards: sourceCards.slice(0, 2).map((card) => ({ ...card, hanzi: '同', pinyin: 'tóng', meaningVi: 'giống' })),
        expectedQuestions: 0,
        expectedOptions: 0,
        expectedTypes: [],
      },
    ]

    for (const [index, fixture] of fixtures.entries()) {
      const deck = await createDeckFixture({ ownerId: learner.id, title: `Small ${index}`, cards: fixture.cards })
      const session = await startSession(instance, learner.accessToken, 'QUIZ', deck.id)
      const response = await issueQuiz(instance, learner.accessToken, randomUUID(), {
        deckId: deck.id, sessionId: session.json().id, questionCount: 50,
      })
      expect(response.statusCode, response.body).toBe(200)
      const questions = response.json<QuizResponse>().questions
      expect(questions).toHaveLength(fixture.expectedQuestions)
      expect([...new Set(questions.map((question) => question.type))].sort()).toEqual([...fixture.expectedTypes].sort())
      expect(new Set(questions.map((question) => `${question.type}\0${question.prompt}`)).size)
        .toBe(questions.length)
      for (const question of questions) {
        expect(question.options).toHaveLength(fixture.expectedOptions)
        expect(new Set(question.options.map((option) => option.label)).size).toBe(question.options.length)
      }
    }
  })

  it('exact-replays a lost response and rejects changed bodies, a second session key, and expired issuance', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'quiz-issuance-replay')
    const firstDeck = await distinctDeck(learner.id, 'Replay first')
    const secondDeck = await distinctDeck(learner.id, 'Replay second')
    const firstSession = await startSession(instance, learner.accessToken, 'QUIZ', firstDeck.id)
    const secondSession = await startSession(instance, learner.accessToken, 'QUIZ', secondDeck.id)
    const key = randomUUID()
    const payload = { deckId: firstDeck.id, sessionId: firstSession.json().id as string, questionCount: 4 }

    const first = await issueQuiz(instance, learner.accessToken, key.toUpperCase(), payload)
    const replay = await issueQuiz(instance, learner.accessToken, key, {
      questionCount: 4, sessionId: payload.sessionId, deckId: payload.deckId,
    })
    expect(first.statusCode, first.body).toBe(200)
    expect(replay.statusCode, replay.body).toBe(200)
    expect(replay.json()).toEqual(first.json())

    for (const changed of [
      { ...payload, questionCount: 5 },
      { ...payload, deckId: secondDeck.id },
      { ...payload, deckId: secondDeck.id, sessionId: secondSession.json().id as string },
    ]) {
      const conflict = await issueQuiz(instance, learner.accessToken, key, changed)
      expect(conflict.statusCode).toBe(409)
      expect(conflict.json().error).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', details: null })
    }

    const secondKey = await issueQuiz(instance, learner.accessToken, randomUUID(), payload)
    expect(secondKey.statusCode).toBe(409)
    expect(secondKey.json().error).toMatchObject({ code: 'QUIZ_ALREADY_ISSUED', details: null })

    clock.set(new Date(fixedNow.getTime() + 15 * 60_000))
    const expired = await issueQuiz(instance, learner.accessToken, key, payload)
    expect(expired.statusCode).toBe(409)
    expect(expired.json().error).toMatchObject({ code: 'QUIZ_ISSUANCE_EXPIRED', details: null })
  })

  it('scopes issuance retry keys by tenant and collapses concurrent same-key requests to one question set', async () => {
    const instance = await app()
    const firstUser = await registerLearner(instance, 'quiz-issuance-tenant-a')
    const secondUser = await registerLearner(instance, 'quiz-issuance-tenant-b')
    const firstDeck = await distinctDeck(firstUser.id)
    const secondDeck = await distinctDeck(secondUser.id)
    const firstSession = await startSession(instance, firstUser.accessToken, 'QUIZ', firstDeck.id)
    const secondSession = await startSession(instance, secondUser.accessToken, 'QUIZ', secondDeck.id)
    const key = randomUUID()
    const firstPayload = { deckId: firstDeck.id, sessionId: firstSession.json().id as string, questionCount: 5 }
    const request = () => issueQuiz(instance, firstUser.accessToken, key, firstPayload)

    const [first, duplicate] = await Promise.all([request(), request()])
    const otherTenant = await issueQuiz(instance, secondUser.accessToken, key, {
      deckId: secondDeck.id, sessionId: secondSession.json().id, questionCount: 5,
    })

    expect([first.statusCode, duplicate.statusCode]).toEqual([200, 200])
    expect(first.json()).toEqual(duplicate.json())
    expect(otherTenant.statusCode, otherTenant.body).toBe(200)
    expect(await prisma.quizIssuance.count({ where: { idempotencyKey: key } })).toBe(2)
    expect(await prisma.quizIssuance.count({ where: { userId: firstUser.id } })).toBe(1)
    expect(await prisma.quizQuestionSnapshot.count({ where: { userId: firstUser.id } })).toBe(5)
  })

  it('returns only a sanitized INTERNAL_ERROR when encrypted replay authentication fails', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'quiz-cipher-tamper')
    const deck = await distinctDeck(learner.id)
    const session = await startSession(instance, learner.accessToken, 'QUIZ', deck.id)
    const key = randomUUID()
    const payload = { deckId: deck.id, sessionId: session.json().id as string, questionCount: 2 }
    const first = await issueQuiz(instance, learner.accessToken, key, payload)
    expect(first.statusCode, first.body).toBe(200)
    const token = first.json<QuizResponse>().questions[0].questionToken
    const issuance = await prisma.quizIssuance.findUniqueOrThrow({ where: { sessionId: payload.sessionId } })
    const changed = Buffer.from(issuance.responseCiphertext)
    changed[0] ^= 1
    await prisma.quizIssuance.update({ where: { id: issuance.id }, data: { responseCiphertext: changed } })

    const replay = await issueQuiz(instance, learner.accessToken, key, payload)

    expect(replay.statusCode).toBe(500)
    expect(replay.json().error).toMatchObject({ code: 'INTERNAL_ERROR', details: null })
    expect(replay.body).not.toContain(token)
    expect(replay.body).not.toMatch(/cipher|gcm|auth|hkdf|decrypt/i)
  })

  it.each([
    ['11-byte nonce', 'responseNonce', 11],
    ['13-byte nonce', 'responseNonce', 13],
    ['4-byte tag', 'responseTag', 4],
    ['8-byte tag', 'responseTag', 8],
    ['12-byte tag', 'responseTag', 12],
    ['15-byte tag', 'responseTag', 15],
    ['17-byte tag', 'responseTag', 17],
  ] as const)(
    'maps a persisted %s to a sanitized INTERNAL_ERROR without crypto detail',
    async (_description, field, length) => {
      const clock = new MutableClock()
      const instance = await app(clock)
      const learner = await registerLearner(instance, `quiz-invalid-${field}-${length}`)
      const deck = await distinctDeck(learner.id)
      const session = await startSession(instance, learner.accessToken, 'QUIZ', deck.id)
      const key = randomUUID()
      const payload = { deckId: deck.id, sessionId: session.json().id as string, questionCount: 2 }
      const first = await issueQuiz(instance, learner.accessToken, key, payload)
      expect(first.statusCode, first.body).toBe(200)
      const token = first.json<QuizResponse>().questions[0].questionToken
      const issuance = await prisma.quizIssuance.findUniqueOrThrow({ where: { sessionId: payload.sessionId } })
      const current = Buffer.from(issuance[field])
      const resized = length <= current.length
        ? Buffer.from(current.subarray(0, length))
        : Buffer.concat([current, Buffer.alloc(length - current.length)])
      const data = field === 'responseNonce'
        ? { responseNonce: resized }
        : { responseTag: resized }
      await prisma.quizIssuance.update({ where: { id: issuance.id }, data })

      const replay = await issueQuiz(instance, learner.accessToken, key, payload)

      expect(replay.statusCode).toBe(500)
      expect(replay.json().error).toMatchObject({ code: 'INTERNAL_ERROR', details: null })
      expect(replay.body).not.toContain(token)
      expect(replay.body).not.toMatch(/nonce|tag|cipher|gcm|auth|hkdf|decrypt/i)
    },
    10_000,
  )

  it('never writes plaintext question tokens, answers, responses, or secrets to captured logs', async () => {
    const messages: string[] = []
    const clock = new MutableClock()
    const loggingApp = await buildApp({
      logger: { stream: { write: (message: string) => { messages.push(message) } } },
      jwtAccessSecret,
      nodeEnv: 'test',
      clock,
    })
    apps.push(loggingApp)
    const fixture = await issuedFixture(loggingApp, 'quiz-log-secrecy')
    const plaintextResponse = JSON.stringify(fixture.body)
    const tokens = fixture.body.questions.map((question) => question.questionToken)
    const issuance = await prisma.quizIssuance.findUniqueOrThrow({ where: { sessionId: fixture.sessionId } })
    const changedTag = Buffer.from(issuance.responseTag)
    changedTag[0] ^= 1
    await prisma.quizIssuance.update({ where: { id: issuance.id }, data: { responseTag: changedTag } })

    const replay = await issueQuiz(loggingApp, fixture.learner.accessToken, issuance.idempotencyKey, {
      deckId: fixture.deck.id,
      sessionId: fixture.sessionId,
      questionCount: 3,
    })

    expect(replay.statusCode).toBe(500)
    const logs = messages.join('')
    expect(messages.length).toBeGreaterThan(0)
    expect(logs).not.toContain(jwtAccessSecret)
    expect(logs).not.toContain(plaintextResponse)
    expect(logs).not.toMatch(/correctOptionId|explanation/)
    for (const token of tokens) expect(logs).not.toContain(token)
  })

  it('binds encrypted replay to the configured JWT secret without accepting the old app token as quiz material', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const suffix = 'quiz-wrong-secret'
    const learner = await registerLearner(instance, suffix)
    const deck = await distinctDeck(learner.id)
    const session = await startSession(instance, learner.accessToken, 'QUIZ', deck.id)
    const key = randomUUID()
    const payload = { deckId: deck.id, sessionId: session.json().id as string, questionCount: 2 }
    expect((await issueQuiz(instance, learner.accessToken, key, payload)).statusCode).toBe(200)

    const wrongSecretApp = await buildApp({
      logger: false,
      jwtAccessSecret: `${jwtAccessSecret}-different`,
      nodeEnv: 'test',
      clock,
    })
    apps.push(wrongSecretApp)
    const login = await wrongSecretApp.inject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { email: `${suffix}@example.com`, password: 'correct horse battery staple' },
    })
    expect(login.statusCode, login.body).toBe(200)
    const wrongSecretToken = login.json<{ accessToken: string }>().accessToken

    const replay = await issueQuiz(wrongSecretApp, wrongSecretToken, key, payload)

    expect(replay.statusCode).toBe(500)
    expect(replay.json().error).toMatchObject({ code: 'INTERNAL_ERROR', details: null })
  })

  it('requires answer authentication and idempotency while rejecting invalid, foreign, and non-option values', async () => {
    const instance = await app()
    const fixture = await issuedFixture(instance, 'quiz-answer-contract')
    const question = fixture.body.questions[0]
    const snapshot = await snapshotFor(question.questionId)
    const valid = {
      sessionId: fixture.sessionId,
      questionToken: question.questionToken,
      selectedOptionId: snapshot.correctOptionId,
    }

    const unauthenticated = await instance.inject({
      method: 'POST', url: '/api/v1/study/quiz/answer',
      headers: { 'idempotency-key': randomUUID() }, payload: valid,
    })
    expect(unauthenticated.statusCode).toBe(401)
    expect(unauthenticated.json().error).toMatchObject({ code: 'AUTH_REQUIRED' })

    const missing = await instance.inject({
      method: 'POST', url: '/api/v1/study/quiz/answer',
      headers: auth(fixture.learner.accessToken), payload: valid,
    })
    expect(missing.statusCode).toBe(400)
    expect(missing.json().error).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED', details: null })

    const malformedKey = await instance.inject({
      method: 'POST', url: '/api/v1/study/quiz/answer',
      headers: { ...auth(fixture.learner.accessToken), 'idempotency-key': 'not-a-uuid' }, payload: valid,
    })
    expect(malformedKey.statusCode).toBe(400)
    expect(malformedKey.json().error).toMatchObject({
      code: 'VALIDATION_FAILED', details: [{ field: 'idempotency-key' }],
    })

    for (const questionToken of ['short', `${'A'.repeat(42)}+`, randomQuestionToken(), tamperToken(question.questionToken)]) {
      const invalid = await answerQuiz(instance, fixture.learner.accessToken, randomUUID(), {
        ...valid, questionToken,
      })
      expect(invalid.statusCode).toBe(400)
      expect(invalid.json().error).toMatchObject({ code: 'QUIZ_QUESTION_INVALID', details: null })
    }

    const other = await registerLearner(instance, 'quiz-answer-contract-other')
    const foreign = await answerQuiz(instance, other.accessToken, randomUUID(), valid)
    expect(foreign.statusCode).toBe(400)
    expect(foreign.json().error).toMatchObject({ code: 'QUIZ_QUESTION_INVALID', details: null })

    const invalidOption = await answerQuiz(instance, fixture.learner.accessToken, randomUUID(), {
      ...valid, selectedOptionId: randomUUID(),
    })
    expect(invalidOption.statusCode).toBe(400)
    expect(invalidOption.json().error).toMatchObject({
      code: 'VALIDATION_FAILED', details: [{ field: 'selectedOptionId' }],
    })
    expect(await prisma.studyAttempt.count()).toBe(0)
  })

  it('scores correct and incorrect selections from snapshots with immediate Vietnamese feedback and one streak update', async () => {
    const instance = await app()
    const fixture = await issuedFixture(instance, 'quiz-score', { questionCount: 2 })
    const [correctQuestion, incorrectQuestion] = fixture.body.questions
    const correctSnapshot = await snapshotFor(correctQuestion.questionId)
    const incorrectSnapshot = await snapshotFor(incorrectQuestion.questionId)
    const incorrectOption = snapshotOptions(incorrectSnapshot)
      .find((option) => option.id !== incorrectSnapshot.correctOptionId)!

    const correct = await answerQuiz(instance, fixture.learner.accessToken, randomUUID(), {
      sessionId: fixture.sessionId,
      questionToken: correctQuestion.questionToken,
      selectedOptionId: correctSnapshot.correctOptionId,
    })
    const incorrect = await answerQuiz(instance, fixture.learner.accessToken, randomUUID(), {
      sessionId: fixture.sessionId,
      questionToken: incorrectQuestion.questionToken,
      selectedOptionId: incorrectOption.id,
    })

    expect(correct.statusCode, correct.body).toBe(200)
    expect(correct.json()).toEqual({
      attemptId: expect.stringMatching(uuidPattern),
      answeredAt: fixedNow.toISOString(),
      questionId: correctSnapshot.jti,
      isCorrect: true,
      correctOptionId: correctSnapshot.correctOptionId,
      explanation: correctSnapshot.explanation,
    })
    expect(incorrect.statusCode, incorrect.body).toBe(200)
    expect(incorrect.json()).toEqual({
      attemptId: expect.stringMatching(uuidPattern),
      answeredAt: fixedNow.toISOString(),
      questionId: incorrectSnapshot.jti,
      isCorrect: false,
      correctOptionId: incorrectSnapshot.correctOptionId,
      explanation: incorrectSnapshot.explanation,
    })
    expect(correctSnapshot.explanation).toMatch(/nghĩa|Hán tự|Pinyin/)

    const attempts = await prisma.studyAttempt.findMany({ orderBy: { id: 'asc' } })
    expect(attempts).toHaveLength(2)
    expect(attempts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: correct.json().attemptId,
        userId: fixture.learner.id,
        deckId: fixture.deck.id,
        sessionId: fixture.sessionId,
        mode: 'QUIZ',
        rating: null,
        isCorrect: true,
        answeredAt: fixedNow,
        quizQuestionJti: correctSnapshot.jti,
        resultSnapshot: correct.json(),
      }),
      expect.objectContaining({
        id: incorrect.json().attemptId,
        isCorrect: false,
        quizQuestionJti: incorrectSnapshot.jti,
        resultSnapshot: incorrect.json(),
      }),
    ]))
    expect(JSON.stringify(attempts)).not.toContain(correctQuestion.questionToken)
    expect(JSON.stringify(attempts)).not.toContain(incorrectQuestion.questionToken)
    await expect(prisma.user.findUniqueOrThrow({ where: { id: fixture.learner.id } })).resolves.toMatchObject({
      currentStreak: 1,
      lastStudyDate: fixedNow,
    })
  })

  it('exact-replays one answer key, conflicts changed bodies, and resolves a second key by stable JTI', async () => {
    const instance = await app()
    const fixture = await issuedFixture(instance, 'quiz-answer-replay', { questionCount: 2 })
    const [question, otherQuestion] = fixture.body.questions
    const snapshot = await snapshotFor(question.questionId)
    const options = snapshotOptions(snapshot)
    const selected = options.find((option) => option.id === snapshot.correctOptionId)!
    const changed = options.find((option) => option.id !== snapshot.correctOptionId)!
    const key = randomUUID()
    const payload = {
      sessionId: fixture.sessionId,
      questionToken: question.questionToken,
      selectedOptionId: selected.id,
    }

    const first = await answerQuiz(instance, fixture.learner.accessToken, key.toUpperCase(), payload)
    const replay = await answerQuiz(instance, fixture.learner.accessToken, key, {
      selectedOptionId: selected.id,
      questionToken: question.questionToken,
      sessionId: fixture.sessionId,
    })
    expect(first.statusCode, first.body).toBe(200)
    expect(replay.statusCode, replay.body).toBe(200)
    expect(replay.json()).toEqual(first.json())

    for (const conflictBody of [
      { ...payload, selectedOptionId: changed.id },
      { ...payload, questionToken: otherQuestion.questionToken },
    ]) {
      const conflict = await answerQuiz(instance, fixture.learner.accessToken, key, conflictBody)
      expect(conflict.statusCode).toBe(409)
      expect(conflict.json().error).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', details: null })
    }

    const secondKeyReplay = await answerQuiz(instance, fixture.learner.accessToken, randomUUID(), payload)
    expect(secondKeyReplay.statusCode, secondKeyReplay.body).toBe(200)
    expect(secondKeyReplay.json()).toEqual(first.json())

    const answerConflict = await answerQuiz(instance, fixture.learner.accessToken, randomUUID(), {
      ...payload, selectedOptionId: changed.id,
    })
    expect(answerConflict.statusCode).toBe(409)
    expect(answerConflict.json().error).toMatchObject({ code: 'QUIZ_ANSWER_CONFLICT', details: null })
    expect(await prisma.studyAttempt.count()).toBe(1)
  })

  it('revalidates the issued session and expiry on both first answer and same-key replay', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const expiredFixture = await issuedFixture(instance, 'quiz-answer-expired')
    const expiredQuestion = expiredFixture.body.questions[0]
    const expiredSnapshot = await snapshotFor(expiredQuestion.questionId)
    clock.set(expiredSnapshot.expiresAt)
    const expired = await answerQuiz(instance, expiredFixture.learner.accessToken, randomUUID(), {
      sessionId: expiredFixture.sessionId,
      questionToken: expiredQuestion.questionToken,
      selectedOptionId: expiredSnapshot.correctOptionId,
    })
    expect(expired.statusCode).toBe(409)
    expect(expired.json().error).toMatchObject({ code: 'QUIZ_QUESTION_EXPIRED', details: null })

    clock.set(fixedNow)
    const replayFixture = await issuedFixture(instance, 'quiz-answer-replay-validation')
    const replayQuestion = replayFixture.body.questions[0]
    const replaySnapshot = await snapshotFor(replayQuestion.questionId)
    const key = randomUUID()
    const payload = {
      sessionId: replayFixture.sessionId,
      questionToken: replayQuestion.questionToken,
      selectedOptionId: replaySnapshot.correctOptionId,
    }
    const first = await answerQuiz(instance, replayFixture.learner.accessToken, key, payload)
    expect(first.statusCode, first.body).toBe(200)

    await prisma.studySession.update({
      where: { id: replayFixture.sessionId }, data: { endedAt: fixedNow, durationSeconds: 0 },
    })
    const closedReplay = await answerQuiz(instance, replayFixture.learner.accessToken, key, payload)
    expect(closedReplay.statusCode).toBe(409)
    expect(closedReplay.json().error).toMatchObject({ code: 'STUDY_SESSION_CLOSED', details: null })

    await prisma.studySession.update({
      where: { id: replayFixture.sessionId }, data: { endedAt: null, durationSeconds: null },
    })
    clock.set(replaySnapshot.expiresAt)
    const expiredReplay = await answerQuiz(instance, replayFixture.learner.accessToken, key, payload)
    expect(expiredReplay.statusCode).toBe(409)
    expect(expiredReplay.json().error).toMatchObject({ code: 'QUIZ_QUESTION_EXPIRED', details: null })
  })

  it.each(['private', 'edit', 'move', 'card-delete', 'deck-delete'] as const)(
    'scores and replays from the snapshot after source %s',
    async (mutation) => {
      const instance = await app()
      const fixture = await issuedFixture(instance, `quiz-snapshot-${mutation}`, { foreignPublic: true })
      const question = fixture.body.questions[0]
      const snapshotBefore = await snapshotFor(question.questionId)
      const payload = {
        sessionId: fixture.sessionId,
        questionToken: question.questionToken,
        selectedOptionId: snapshotBefore.correctOptionId,
      }

      if (mutation === 'private') {
        await prisma.deck.update({ where: { id: fixture.deck.id }, data: { visibility: 'PRIVATE' } })
      } else if (mutation === 'edit') {
        await prisma.card.update({
          where: { id: snapshotBefore.cardId! },
          data: { hanzi: '已改', pinyin: 'yǐ gǎi', meaningVi: 'đã thay đổi' },
        })
      } else if (mutation === 'move') {
        const destination = await createDeckFixture({
          ownerId: fixture.owner.id, title: 'Moved destination', cards: [],
        })
        await prisma.card.update({
          where: { id: snapshotBefore.cardId! }, data: { deckId: destination.id, position: 1 },
        })
      } else if (mutation === 'card-delete') {
        await prisma.card.delete({ where: { id: snapshotBefore.cardId! } })
      } else {
        await prisma.deck.delete({ where: { id: fixture.deck.id } })
      }

      const key = randomUUID()
      const first = await answerQuiz(instance, fixture.learner.accessToken, key, payload)
      const replay = await answerQuiz(instance, fixture.learner.accessToken, key, payload)

      expect(first.statusCode, first.body).toBe(200)
      expect(first.json()).toMatchObject({
        questionId: snapshotBefore.jti,
        isCorrect: true,
        correctOptionId: snapshotBefore.correctOptionId,
        explanation: snapshotBefore.explanation,
      })
      expect(replay.statusCode, replay.body).toBe(200)
      expect(replay.json()).toEqual(first.json())
      expect(await prisma.studyAttempt.count()).toBe(1)
      const snapshotAfter = await snapshotFor(question.questionId)
      if (mutation === 'card-delete') expect(snapshotAfter.cardId).toBeNull()
      if (mutation === 'deck-delete') {
        expect(snapshotAfter.deckId).toBeNull()
        expect(snapshotAfter.cardId).toBeNull()
        await expect(prisma.studySession.findUniqueOrThrow({ where: { id: fixture.sessionId } }))
          .resolves.toMatchObject({ deckId: null, endedAt: null, mode: 'QUIZ' })
      }
    },
    10_000,
  )

  it('collapses simultaneous duplicate answers to one attempt and one streak transition', async () => {
    const instance = await app()
    const fixture = await issuedFixture(instance, 'quiz-answer-concurrent')
    const question = fixture.body.questions[0]
    const snapshot = await snapshotFor(question.questionId)
    const key = randomUUID()
    const request = () => answerQuiz(instance, fixture.learner.accessToken, key, {
      sessionId: fixture.sessionId,
      questionToken: question.questionToken,
      selectedOptionId: snapshot.correctOptionId,
    })

    const [first, duplicate] = await Promise.all([request(), request()])

    expect([first.statusCode, duplicate.statusCode]).toEqual([200, 200])
    expect(first.json()).toEqual(duplicate.json())
    expect(await prisma.studyAttempt.count()).toBe(1)
    await expect(prisma.user.findUniqueOrThrow({ where: { id: fixture.learner.id } })).resolves.toMatchObject({
      currentStreak: 1,
      lastStudyDate: fixedNow,
    })
  })

  it.each(['answer-first', 'delete-first'] as const)(
    'avoids deadlock and snapshot-scores when quiz answer/deck delete race with %s winning',
    async (order) => {
      const instance = await app()
      const fixture = await issuedFixture(instance, `quiz-answer-delete-${order}`, { foreignPublic: true })
      const question = fixture.body.questions[0]
      const snapshot = await snapshotFor(question.questionId)
      const key = randomUUID()
      const answer = () => answerQuiz(instance, fixture.learner.accessToken, key, {
        sessionId: fixture.sessionId,
        questionToken: question.questionToken,
        selectedOptionId: snapshot.correctOptionId,
      })
      const deletion = () => instance.inject({
        method: 'DELETE', url: `/api/v1/decks/${fixture.deck.id}`,
        headers: auth(fixture.owner.accessToken),
      })

      if (order === 'answer-first') {
        await withRowBlocker('QuizQuestionSnapshot', snapshot.id, async (blocker, blockerPid, track) => {
          const answerRequest = track(answer())
          await waitForLockWait(blockerPid, 1)
          const deleteRequest = track(deletion())
          await waitForLockWait(blockerPid, 2)
          await blocker.query('COMMIT')
          expect((await answerRequest).statusCode).toBe(200)
          expect((await deleteRequest).statusCode).toBe(204)
        })
      } else {
        await withRowBlocker('Deck', fixture.deck.id, async (blocker, blockerPid, track) => {
          const deleteRequest = track(deletion())
          await waitForLockWait(blockerPid, 1)
          const answerRequest = track(answer())
          await waitForLockWait(blockerPid, 2)
          await blocker.query('COMMIT')
          expect((await deleteRequest).statusCode).toBe(204)
          expect((await answerRequest).statusCode).toBe(200)
        })
      }

      expect(await prisma.deck.findUnique({ where: { id: fixture.deck.id } })).toBeNull()
      await expect(prisma.studyAttempt.findMany()).resolves.toEqual([
        expect.objectContaining({
          deckId: null,
          cardId: null,
          sessionId: fixture.sessionId,
          quizQuestionJti: snapshot.jti,
          isCorrect: true,
        }),
      ])
    },
    15_000,
  )
})

type QuizOption = { id: string; label: string }
type QuizQuestion = {
  questionId: string
  questionToken: string
  type: 'HANZI_TO_MEANING' | 'MEANING_TO_HANZI' | 'PINYIN_TO_HANZI'
  prompt: string
  options: QuizOption[]
}
type QuizResponse = { questions: QuizQuestion[] }
type QuizAnswerPayload = { sessionId: string; questionToken: string; selectedOptionId: string }

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const base64urlTokenPattern = /^[A-Za-z0-9_-]{43}$/
const sourceCards = [
  { hanzi: '你', pinyin: 'nǐ', meaningVi: 'bạn' },
  { hanzi: '我', pinyin: 'wǒ', meaningVi: 'tôi' },
  { hanzi: '他', pinyin: 'tā', meaningVi: 'anh ấy' },
  { hanzi: '好', pinyin: 'hǎo', meaningVi: 'tốt' },
  { hanzi: '学', pinyin: 'xué', meaningVi: 'học' },
]

function distinctDeck(ownerId: string, title = 'Distinct quiz deck', visibility: 'PRIVATE' | 'PUBLIC' = 'PRIVATE') {
  return createDeckFixture({ ownerId, title, visibility, cards: sourceCards })
}

function issueQuiz(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  key: string,
  payload: { deckId: string; sessionId: string; questionCount: number },
) {
  return instance.inject({
    method: 'POST', url: '/api/v1/study/quiz',
    headers: idempotencyHeaders(accessToken, key), payload,
  })
}

function answerQuiz(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  key: string,
  payload: QuizAnswerPayload,
) {
  return instance.inject({
    method: 'POST', url: '/api/v1/study/quiz/answer',
    headers: idempotencyHeaders(accessToken, key), payload,
  })
}

async function issuedFixture(
  instance: Awaited<ReturnType<typeof buildApp>>,
  suffix: string,
  options: { questionCount?: number; foreignPublic?: boolean } = {},
) {
  const learner = await registerLearner(instance, `${suffix}-learner`)
  const owner = options.foreignPublic
    ? await registerLearner(instance, `${suffix}-owner`)
    : learner
  const deck = await distinctDeck(owner.id, `${suffix} deck`, options.foreignPublic ? 'PUBLIC' : 'PRIVATE')
  const session = await startSession(instance, learner.accessToken, 'QUIZ', deck.id)
  expect(session.statusCode, session.body).toBe(201)
  const sessionId = session.json().id as string
  const issued = await issueQuiz(instance, learner.accessToken, randomUUID(), {
    deckId: deck.id,
    sessionId,
    questionCount: options.questionCount ?? 3,
  })
  expect(issued.statusCode, issued.body).toBe(200)
  return { learner, owner, deck, sessionId, body: issued.json<QuizResponse>() }
}

function snapshotFor(jti: string) {
  return prisma.quizQuestionSnapshot.findUniqueOrThrow({ where: { jti } })
}

function snapshotOptions(snapshot: { options: unknown }): QuizOption[] {
  if (!Array.isArray(snapshot.options)) throw new Error('Snapshot options are not an array')
  return snapshot.options as QuizOption[]
}

function randomQuestionToken(): string {
  return randomBytes(32).toString('base64url')
}

function tamperToken(token: string): string {
  return `${token[0] === 'A' ? 'B' : 'A'}${token.slice(1)}`
}
