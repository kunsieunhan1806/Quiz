import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'
import {
  MutableClock,
  auth,
  createDeckFixture,
  createStudyApp,
  fixedNow,
  idempotencyHeaders,
  registerLearner,
  startSession,
} from './study-test-helpers.js'

describe('plain flashcard attempt API', () => {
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

  it('requires authentication and a single valid Idempotency-Key header', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'attempt-header')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    const payload = { sessionId: session.json().id, deckId: deck.id, cardId: deck.cards[0].id }

    const unauthenticated = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: { 'idempotency-key': randomUUID() }, payload,
    })
    expect(unauthenticated.statusCode).toBe(401)
    expect(unauthenticated.json().error).toMatchObject({ code: 'AUTH_REQUIRED' })

    const missing = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: auth(learner.accessToken), payload,
    })
    expect(missing.statusCode).toBe(400)
    expect(missing.json().error).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED', details: null })

    for (const invalid of ['not-a-uuid', `${randomUUID()}, ${randomUUID()}`]) {
      const response = await instance.inject({
        method: 'POST', url: '/api/v1/study/attempts',
        headers: { ...auth(learner.accessToken), 'idempotency-key': invalid }, payload,
      })
      expect(response.statusCode).toBe(400)
      expect(response.json().error).toMatchObject({
        code: 'VALIDATION_FAILED', details: [{ field: 'idempotency-key' }],
      })
    }
    expect(await prisma.studyAttempt.count()).toBe(0)
  })

  it('records one unrated reveal and exact-replays a canonical tenant request', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'attempt-replay')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    const sessionId = session.json().id as string
    const key = randomUUID()
    const payload = { sessionId, deckId: deck.id, cardId: deck.cards[0].id }

    const first = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts',
      headers: idempotencyHeaders(learner.accessToken, key.toUpperCase()), payload,
    })
    const replay = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts',
      headers: idempotencyHeaders(learner.accessToken, key),
      payload: { cardId: payload.cardId, sessionId: payload.sessionId, deckId: payload.deckId },
    })

    expect(first.statusCode, first.body).toBe(200)
    expect(first.json()).toEqual({ attemptId: expect.any(String), answeredAt: fixedNow.toISOString() })
    expect(replay.statusCode).toBe(200)
    expect(replay.json()).toEqual(first.json())

    const attempts = await prisma.studyAttempt.findMany()
    expect(attempts).toHaveLength(1)
    expect(attempts[0]).toMatchObject({
      id: first.json().attemptId,
      userId: learner.id,
      deckId: deck.id,
      cardId: deck.cards[0].id,
      sessionId,
      mode: 'FLASHCARD',
      rating: null,
      isCorrect: null,
      metadata: { revealed: true },
      answeredAt: fixedNow,
      idempotencyKey: key,
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      resultSnapshot: first.json(),
    })
    await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
      currentStreak: 1, lastStudyDate: fixedNow,
    })
  })

  it('conflicts on a changed payload but scopes the same key to each user', async () => {
    const instance = await app()
    const firstUser = await registerLearner(instance, 'attempt-tenant-a')
    const secondUser = await registerLearner(instance, 'attempt-tenant-b')
    const firstDeck = await createDeckFixture({ ownerId: firstUser.id })
    const secondDeck = await createDeckFixture({ ownerId: secondUser.id })
    const firstSession = await startSession(instance, firstUser.accessToken, 'FLASHCARD', firstDeck.id)
    const secondSession = await startSession(instance, secondUser.accessToken, 'FLASHCARD', secondDeck.id)
    const key = randomUUID()

    const accepted = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(firstUser.accessToken, key),
      payload: { sessionId: firstSession.json().id, deckId: firstDeck.id, cardId: firstDeck.cards[0].id },
    })
    const conflict = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(firstUser.accessToken, key),
      payload: { sessionId: firstSession.json().id, deckId: firstDeck.id, cardId: firstDeck.cards[1].id },
    })
    const otherTenant = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(secondUser.accessToken, key),
      payload: { sessionId: secondSession.json().id, deckId: secondDeck.id, cardId: secondDeck.cards[0].id },
    })

    expect(accepted.statusCode).toBe(200)
    expect(conflict.statusCode).toBe(409)
    expect(conflict.json().error).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', details: null })
    expect(otherTenant.statusCode, otherTenant.body).toBe(200)
    expect(await prisma.studyAttempt.count({ where: { idempotencyKey: key } })).toBe(2)
  })

  it('revalidates session owner, open state, mode, deck, card, and visibility before writing', async () => {
    const instance = await app()
    const owner = await registerLearner(instance, 'attempt-matrix-owner')
    const other = await registerLearner(instance, 'attempt-matrix-other')
    const deck = await createDeckFixture({ ownerId: owner.id })
    const otherDeck = await createDeckFixture({ ownerId: owner.id })
    const flashcard = await startSession(instance, owner.accessToken, 'FLASHCARD', deck.id)
    const foreign = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(other.accessToken),
      payload: { sessionId: flashcard.json().id, deckId: deck.id, cardId: deck.cards[0].id },
    })
    expect(foreign.statusCode).toBe(404)
    expect(foreign.json().error).toMatchObject({ code: 'STUDY_SESSION_NOT_FOUND' })

    await prisma.studySession.update({ where: { id: flashcard.json().id }, data: { endedAt: fixedNow, durationSeconds: 0 } })
    const closed = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(owner.accessToken),
      payload: { sessionId: flashcard.json().id, deckId: deck.id, cardId: deck.cards[0].id },
    })
    expect(closed.statusCode).toBe(409)
    expect(closed.json().error).toMatchObject({ code: 'STUDY_SESSION_CLOSED' })

    const review = await startSession(instance, owner.accessToken, 'REVIEW', deck.id)
    const wrongMode = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(owner.accessToken),
      payload: { sessionId: review.json().id, deckId: deck.id, cardId: deck.cards[0].id },
    })
    expect(wrongMode.statusCode).toBe(409)
    expect(wrongMode.json().error).toMatchObject({ code: 'STUDY_SESSION_MODE_MISMATCH' })

    const fresh = await startSession(instance, owner.accessToken, 'FLASHCARD', deck.id)
    const wrongDeck = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(owner.accessToken),
      payload: { sessionId: fresh.json().id, deckId: otherDeck.id, cardId: otherDeck.cards[0].id },
    })
    expect(wrongDeck.statusCode).toBe(409)
    expect(wrongDeck.json().error).toMatchObject({ code: 'STUDY_SESSION_DECK_MISMATCH' })

    const wrongCard = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(owner.accessToken),
      payload: { sessionId: fresh.json().id, deckId: deck.id, cardId: otherDeck.cards[0].id },
    })
    expect(wrongCard.statusCode).toBe(404)
    expect(wrongCard.json().error).toMatchObject({ code: 'CARD_NOT_FOUND' })

    const publicForeign = await createDeckFixture({ ownerId: other.id, visibility: 'PUBLIC' })
    const visibleSession = await startSession(instance, owner.accessToken, 'FLASHCARD', publicForeign.id)
    await prisma.deck.update({ where: { id: publicForeign.id }, data: { visibility: 'PRIVATE' } })
    const hidden = await instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(owner.accessToken),
      payload: { sessionId: visibleSession.json().id, deckId: publicForeign.id, cardId: publicForeign.cards[0].id },
    })
    expect(hidden.statusCode).toBe(404)
    expect(hidden.json().error).toMatchObject({ code: 'DECK_NOT_FOUND' })
    expect(await prisma.studyAttempt.count()).toBe(0)
  })
})
