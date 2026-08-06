import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { StudyRepository } from '../src/modules/study/study.repository.js'
import { resetDatabase } from './database.js'
import {
  MutableClock,
  auth,
  createDeckFixture,
  createReviewState,
  createStudyApp,
  fixedNow,
  idempotencyHeaders,
  registerLearner,
  startSession,
} from './study-test-helpers.js'

describe('review due queue and ratings', () => {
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

  it('uses owned/copied-or-official global membership, stable order, a hard limit, and no GET writes', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'due-owner')
    const other = await registerLearner(instance, 'due-other')
    const source = await createDeckFixture({ ownerId: other.id, visibility: 'PUBLIC', title: 'Source' })
    const owned = await createDeckFixture({
      ownerId: learner.id, title: 'Owned',
      cards: [{ id: '10000000-0000-4000-8000-000000000002' }, { id: '10000000-0000-4000-8000-000000000020' }],
    })
    const copied = await createDeckFixture({
      ownerId: learner.id, sourceDeckId: source.id, title: 'Copied',
      cards: [{ id: '10000000-0000-4000-8000-000000000003' }],
    })
    const official = await createDeckFixture({
      ownerId: other.id, visibility: 'PUBLIC', isOfficialSeed: true, title: 'Official',
      cards: [{ id: '10000000-0000-4000-8000-000000000001' }],
    })
    const arbitraryPublic = await createDeckFixture({
      ownerId: other.id, visibility: 'PUBLIC', title: 'Public only',
      cards: [{ id: '10000000-0000-4000-8000-000000000004' }],
    })

    await Promise.all([
      createReviewState({ userId: learner.id, cardId: owned.cards[0].id, dueAt: '2026-08-05T17:00:00.000Z' }),
      createReviewState({ userId: learner.id, cardId: copied.cards[0].id, dueAt: '2026-08-05T17:00:00.000Z' }),
      createReviewState({ userId: learner.id, cardId: official.cards[0].id, dueAt: '2026-08-05T16:00:00.000Z' }),
      createReviewState({ userId: learner.id, cardId: arbitraryPublic.cards[0].id, dueAt: '2026-08-05T15:00:00.000Z' }),
      createReviewState({ userId: learner.id, cardId: owned.cards[1].id, dueAt: '2026-08-05T17:30:00.001Z' }),
    ])
    const before = await tableCounts()

    const response = await instance.inject({
      method: 'GET', url: '/api/v1/review/due?limit=2', headers: auth(learner.accessToken),
    })

    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toEqual({
      serverNow: fixedNow.toISOString(),
      items: [
        expect.objectContaining({
          deck: { id: official.id, title: 'Official' },
          card: expect.objectContaining({ id: official.cards[0].id }),
          dueAt: '2026-08-05T16:00:00.000Z',
        }),
        expect.objectContaining({
          deck: { id: owned.id, title: 'Owned' },
          card: expect.objectContaining({ id: owned.cards[0].id }),
          dueAt: '2026-08-05T17:00:00.000Z',
        }),
      ],
    })
    const full = await instance.inject({ method: 'GET', url: '/api/v1/review/due', headers: auth(learner.accessToken) })
    expect(full.json().items.map((item: { card: { id: string } }) => item.card.id)).toEqual([
      official.cards[0].id, owned.cards[0].id, copied.cards[0].id,
    ])
    expect(full.body).not.toContain(arbitraryPublic.cards[0].id)
    expect(full.body).not.toContain(owned.cards[1].id)
    expect(await tableCounts()).toEqual(before)
  })

  it('allows a currently visible deck-specific read without granting arbitrary public global membership', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'due-deck-owner')
    const other = await registerLearner(instance, 'due-deck-other')
    const publicDeck = await createDeckFixture({ ownerId: other.id, visibility: 'PUBLIC', title: 'Visible public' })
    const privateDeck = await createDeckFixture({ ownerId: other.id, title: 'Hidden private' })
    await createReviewState({ userId: learner.id, cardId: publicDeck.cards[0].id, dueAt: fixedNow })
    await createReviewState({ userId: learner.id, cardId: privateDeck.cards[0].id, dueAt: fixedNow })

    const global = await instance.inject({ method: 'GET', url: '/api/v1/review/due', headers: auth(learner.accessToken) })
    expect(global.statusCode).toBe(200)
    expect(global.json().items).toEqual([])

    const visible = await instance.inject({
      method: 'GET', url: `/api/v1/review/due?deckId=${publicDeck.id}`, headers: auth(learner.accessToken),
    })
    expect(visible.statusCode).toBe(200)
    expect(visible.json().items).toEqual([
      expect.objectContaining({ card: expect.objectContaining({ id: publicDeck.cards[0].id }) }),
    ])

    const hidden = await instance.inject({
      method: 'GET', url: `/api/v1/review/due?deckId=${privateDeck.id}`, headers: auth(learner.accessToken),
    })
    expect(hidden.statusCode).toBe(404)
    expect(hidden.json().error).toMatchObject({ code: 'DECK_NOT_FOUND', details: null })

    for (const query of ['limit=101', 'limit=0', `deckId=${publicDeck.id}&deckId=${privateDeck.id}`]) {
      const invalid = await instance.inject({ method: 'GET', url: `/api/v1/review/due?${query}`, headers: auth(learner.accessToken) })
      expect(invalid.statusCode).toBe(400)
      expect(invalid.json().error).toMatchObject({ code: 'VALIDATION_FAILED' })
    }
  })

  it('rechecks deck visibility inside the due-card query after an earlier visibility decision', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'due-privacy-race-reader')
    const owner = await registerLearner(instance, 'due-privacy-race-owner')
    const deck = await createDeckFixture({ ownerId: owner.id, visibility: 'PUBLIC' })
    await createReviewState({ userId: learner.id, cardId: deck.cards[0].id, dueAt: fixedNow })
    const repository = new StudyRepository(prisma)

    expect(await repository.findVisibleDeck(deck.id, learner.id)).toEqual({ id: deck.id })
    await prisma.deck.update({ where: { id: deck.id }, data: { visibility: 'PRIVATE' } })

    await expect(repository.findDueReviews({
      userId: learner.id, deckId: deck.id, now: fixedNow, limit: 100,
    })).resolves.toEqual([])
  })

  it('rates from an open flashcard session atomically and exact-replays without a second schedule or streak', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'rate-fresh')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    const key = randomUUID()
    const payload = { sessionId: session.json().id as string, rating: 'GOOD' as const }

    const first = await instance.inject({
      method: 'POST', url: `/api/v1/review/${deck.cards[0].id}/rate`,
      headers: idempotencyHeaders(learner.accessToken, key), payload,
    })
    const replay = await instance.inject({
      method: 'POST', url: `/api/v1/review/${deck.cards[0].id}/rate`,
      headers: idempotencyHeaders(learner.accessToken, key), payload: { rating: 'GOOD', sessionId: payload.sessionId },
    })

    expect(first.statusCode, first.body).toBe(200)
    expect(first.json()).toEqual({
      attemptId: expect.any(String), answeredAt: fixedNow.toISOString(),
      cardId: deck.cards[0].id, rating: 'GOOD', dueAt: '2026-08-06T17:30:00.000Z',
      intervalDays: 1, easeFactor: 2.5, repetitions: 1, lapses: 0,
    })
    expect(replay.json()).toEqual(first.json())
    await expect(prisma.reviewState.findUniqueOrThrow({
      where: { userId_cardId: { userId: learner.id, cardId: deck.cards[0].id } },
    })).resolves.toMatchObject({
      dueAt: new Date('2026-08-06T17:30:00.000Z'), intervalDays: 1,
      easeFactor: 2.5, repetitions: 1, lapses: 0,
    })
    await expect(prisma.studyAttempt.findMany()).resolves.toEqual([
      expect.objectContaining({
        id: first.json().attemptId, userId: learner.id, deckId: deck.id,
        cardId: deck.cards[0].id, sessionId: payload.sessionId, mode: 'FLASHCARD',
        rating: 'GOOD', isCorrect: null, resultSnapshot: first.json(),
      }),
    ])
    await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
      currentStreak: 1, lastStudyDate: fixedNow,
    })

    const changed = await instance.inject({
      method: 'POST', url: `/api/v1/review/${deck.cards[0].id}/rate`,
      headers: idempotencyHeaders(learner.accessToken, key),
      payload: { sessionId: payload.sessionId, rating: 'EASY' },
    })
    expect(changed.statusCode).toBe(409)
    expect(changed.json().error).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
  })

  it('enforces rating session ownership, open/mode/deck/card rules and global membership', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'rate-matrix-owner')
    const other = await registerLearner(instance, 'rate-matrix-other')
    const owned = await createDeckFixture({ ownerId: learner.id, title: 'Owned' })
    const secondOwned = await createDeckFixture({ ownerId: learner.id, title: 'Second' })
    const official = await createDeckFixture({ ownerId: other.id, visibility: 'PUBLIC', isOfficialSeed: true, title: 'Official' })
    const publicForeign = await createDeckFixture({ ownerId: other.id, visibility: 'PUBLIC', title: 'Foreign' })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', owned.id)
    const rate = (accessToken: string, cardId: string, sessionId: string, rating = 'GOOD') => instance.inject({
      method: 'POST', url: `/api/v1/review/${cardId}/rate`, headers: idempotencyHeaders(accessToken),
      payload: { sessionId, rating },
    })

    const foreign = await rate(other.accessToken, owned.cards[0].id, session.json().id)
    expect(foreign.statusCode).toBe(404)
    expect(foreign.json().error).toMatchObject({ code: 'STUDY_SESSION_NOT_FOUND' })

    const mismatch = await rate(learner.accessToken, secondOwned.cards[0].id, session.json().id)
    expect(mismatch.statusCode).toBe(409)
    expect(mismatch.json().error).toMatchObject({ code: 'STUDY_SESSION_DECK_MISMATCH' })

    const quiz = await startSession(instance, learner.accessToken, 'QUIZ', owned.id)
    const wrongMode = await rate(learner.accessToken, owned.cards[0].id, quiz.json().id)
    expect(wrongMode.statusCode).toBe(409)
    expect(wrongMode.json().error).toMatchObject({ code: 'STUDY_SESSION_MODE_MISMATCH' })

    await prisma.studySession.update({ where: { id: session.json().id }, data: { endedAt: fixedNow, durationSeconds: 0 } })
    const closed = await rate(learner.accessToken, owned.cards[0].id, session.json().id)
    expect(closed.statusCode).toBe(409)
    expect(closed.json().error).toMatchObject({ code: 'STUDY_SESSION_CLOSED' })

    const globalReview = await startSession(instance, learner.accessToken, 'REVIEW', null)
    expect((await rate(learner.accessToken, owned.cards[0].id, globalReview.json().id)).statusCode).toBe(200)
    expect((await rate(learner.accessToken, official.cards[0].id, globalReview.json().id)).statusCode).toBe(200)
    const publicOnly = await rate(learner.accessToken, publicForeign.cards[0].id, globalReview.json().id)
    expect(publicOnly.statusCode).toBe(404)
    expect(publicOnly.json().error).toMatchObject({ code: 'DECK_NOT_FOUND' })

    const visibleReview = await startSession(instance, learner.accessToken, 'REVIEW', publicForeign.id)
    expect((await rate(learner.accessToken, publicForeign.cards[0].id, visibleReview.json().id)).statusCode).toBe(200)
    const nextVisibleReview = await startSession(instance, learner.accessToken, 'REVIEW', publicForeign.id)
    await prisma.deck.update({ where: { id: publicForeign.id }, data: { visibility: 'PRIVATE' } })
    const nowHidden = await rate(learner.accessToken, publicForeign.cards[1].id, nextVisibleReview.json().id)
    expect(nowHidden.statusCode).toBe(404)
    expect(nowHidden.json().error).toMatchObject({ code: 'DECK_NOT_FOUND' })
  })
})

async function tableCounts() {
  const [reviewStates, attempts, sessions, users] = await Promise.all([
    prisma.reviewState.count(), prisma.studyAttempt.count(), prisma.studySession.count(),
    prisma.user.findMany({ select: { id: true, currentStreak: true, lastStudyDate: true }, orderBy: { id: 'asc' } }),
  ])
  return { reviewStates, attempts, sessions, users }
}
