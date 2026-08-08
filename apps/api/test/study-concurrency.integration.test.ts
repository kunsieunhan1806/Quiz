import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'
import { waitForLockWait, withRowBlocker } from './deck-lock-harness.js'
import {
  MutableClock,
  createDeckFixture,
  createStudyApp,
  fixedNow,
  idempotencyHeaders,
  registerLearner,
  startSession,
} from './study-test-helpers.js'

describe('study attempt concurrency', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []
  beforeEach(async () => { await resetDatabase(prisma) })
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()))
    await prisma.$disconnect()
  })

  async function app() {
    const instance = await createStudyApp(new MutableClock())
    apps.push(instance)
    return instance
  }

  it('collapses simultaneous identical flashcard retries to one exact result', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'concurrent-attempt')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    const key = randomUUID()
    const request = () => instance.inject({
      method: 'POST', url: '/api/v1/study/attempts', headers: idempotencyHeaders(learner.accessToken, key),
      payload: { sessionId: session.json().id, deckId: deck.id, cardId: deck.cards[0].id },
    })

    const [first, second] = await Promise.all([request(), request()])

    expect([first.statusCode, second.statusCode]).toEqual([200, 200])
    expect(first.json()).toEqual(second.json())
    expect(await prisma.studyAttempt.count()).toBe(1)
    await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
      currentStreak: 1, lastStudyDate: fixedNow,
    })
  })

  it('collapses simultaneous identical ratings to one schedule transition', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'concurrent-rate-retry')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    const key = randomUUID()
    const request = () => instance.inject({
      method: 'POST', url: `/api/v1/review/${deck.cards[0].id}/rate`,
      headers: idempotencyHeaders(learner.accessToken, key),
      payload: { sessionId: session.json().id, rating: 'GOOD' },
    })

    const [first, second] = await Promise.all([request(), request()])

    expect([first.statusCode, second.statusCode]).toEqual([200, 200])
    expect(first.json()).toEqual(second.json())
    expect(await prisma.studyAttempt.count()).toBe(1)
    await expect(prisma.reviewState.findUniqueOrThrow({
      where: { userId_cardId: { userId: learner.id, cardId: deck.cards[0].id } },
    })).resolves.toMatchObject({ intervalDays: 1, repetitions: 1, dueAt: new Date('2026-08-06T17:30:00.000Z') })
  })

  it('serializes two same-card ratings without a lost update or duplicate streak transition', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'concurrent-same-card')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    await prisma.user.update({
      where: { id: learner.id },
      data: { currentStreak: 4, lastStudyDate: new Date('2026-08-04T17:30:00.000Z') },
    })

    await withRowBlocker('Deck', deck.id, async (blocker, blockerPid, track) => {
      const good = track(rate(instance, learner.accessToken, session.json().id, deck.cards[0].id, 'GOOD'))
      await waitForLockWait(blockerPid, 1)
      const easy = track(rate(instance, learner.accessToken, session.json().id, deck.cards[0].id, 'EASY'))
      await waitForLockWait(blockerPid, 2)
      await blocker.query('COMMIT')

      expect((await good).statusCode).toBe(200)
      expect((await easy).statusCode).toBe(200)
    })

    expect(await prisma.studyAttempt.count()).toBe(2)
    await expect(prisma.reviewState.findUniqueOrThrow({
      where: { userId_cardId: { userId: learner.id, cardId: deck.cards[0].id } },
    })).resolves.toMatchObject({
      intervalDays: 7, easeFactor: 2.65, repetitions: 2, lapses: 0,
      dueAt: new Date('2026-08-12T17:30:00.000Z'),
    })
    await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
      currentStreak: 5, lastStudyDate: fixedNow,
    })
  }, 10_000)

  it('serializes different-card ratings while preserving both states and one daily streak increment', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'concurrent-cross-card')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    await prisma.user.update({
      where: { id: learner.id },
      data: { currentStreak: 4, lastStudyDate: new Date('2026-08-04T17:30:00.000Z') },
    })

    await withRowBlocker('Deck', deck.id, async (blocker, blockerPid, track) => {
      const first = track(rate(instance, learner.accessToken, session.json().id, deck.cards[0].id, 'GOOD'))
      await waitForLockWait(blockerPid, 1)
      const second = track(rate(instance, learner.accessToken, session.json().id, deck.cards[1].id, 'GOOD'))
      await waitForLockWait(blockerPid, 2)
      await blocker.query('COMMIT')
      expect((await first).statusCode).toBe(200)
      expect((await second).statusCode).toBe(200)
    })

    expect(await prisma.studyAttempt.count()).toBe(2)
    expect(await prisma.reviewState.count({ where: { userId: learner.id } })).toBe(2)
    expect(await prisma.reviewState.findMany({
      where: { userId: learner.id }, orderBy: { cardId: 'asc' },
      select: { intervalDays: true, repetitions: true, dueAt: true },
    })).toEqual([
      { intervalDays: 1, repetitions: 1, dueAt: new Date('2026-08-06T17:30:00.000Z') },
      { intervalDays: 1, repetitions: 1, dueAt: new Date('2026-08-06T17:30:00.000Z') },
    ])
    await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
      currentStreak: 5, lastStudyDate: fixedNow,
    })
  }, 10_000)
})

function rate(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  sessionId: string,
  cardId: string,
  rating: 'GOOD' | 'EASY',
) {
  return instance.inject({
    method: 'POST', url: `/api/v1/review/${cardId}/rate`, headers: idempotencyHeaders(accessToken),
    payload: { sessionId, rating },
  })
}
