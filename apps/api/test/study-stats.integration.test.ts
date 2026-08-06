import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'
import {
  MutableClock,
  auth,
  createAttemptFixture,
  createDeckFixture,
  createReviewState,
  createStudyApp,
  fixedNow,
  registerLearner,
} from './study-test-helpers.js'

describe('study dashboard statistics', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []
  beforeEach(async () => { await resetDatabase(prisma) })
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()))
    await prisma.$disconnect()
  })

  async function app(now: Date | string = fixedNow) {
    const instance = await createStudyApp(new MutableClock(new Date(now)))
    apps.push(instance)
    return instance
  }

  it('requires authentication and returns exactly seven Bangkok buckets with per-day minute rounding', async () => {
    const instance = await app()
    const unauthenticated = await instance.inject({ method: 'GET', url: '/api/v1/users/me/stats' })
    expect(unauthenticated.statusCode).toBe(401)
    expect(unauthenticated.json().error).toMatchObject({ code: 'AUTH_REQUIRED' })

    const learner = await registerLearner(instance, 'stats-bangkok')
    const deck = await createDeckFixture({ ownerId: learner.id, title: 'Bangkok deck' })

    await Promise.all([
      // Outside the leading and trailing boundaries.
      createAttemptFixture({ userId: learner.id, deckId: deck.id, cardId: deck.cards[0].id, answeredAt: '2026-07-30T16:59:59.999Z', isCorrect: true }),
      createAttemptFixture({ userId: learner.id, deckId: deck.id, cardId: deck.cards[0].id, answeredAt: '2026-08-06T17:00:00.000Z', isCorrect: true }),
      // In-window: 1/3 scored correct plus one unscored reveal.
      createAttemptFixture({ userId: learner.id, deckId: deck.id, cardId: deck.cards[0].id, answeredAt: '2026-07-30T17:00:00.000Z', isCorrect: true }),
      createAttemptFixture({ userId: learner.id, deckId: deck.id, cardId: deck.cards[0].id, answeredAt: '2026-08-04T17:00:00.000Z', isCorrect: false }),
      createAttemptFixture({ userId: learner.id, deckId: deck.id, cardId: deck.cards[0].id, answeredAt: '2026-08-05T16:59:59.999Z', isCorrect: false }),
      createAttemptFixture({ userId: learner.id, deckId: deck.id, cardId: deck.cards[0].id, answeredAt: '2026-08-05T17:30:00.000Z', isCorrect: null }),
    ])
    await Promise.all([
      closedSession(learner.id, deck.id, '2026-07-30T18:00:00.000Z', 29),
      closedSession(learner.id, deck.id, '2026-07-31T18:00:00.000Z', 30),
      closedSession(learner.id, deck.id, '2026-08-01T18:00:00.000Z', 20),
      closedSession(learner.id, deck.id, '2026-08-01T19:00:00.000Z', 20),
      closedSession(learner.id, deck.id, '2026-08-02T18:00:00.000Z', 29),
      closedSession(learner.id, deck.id, '2026-08-03T18:00:00.000Z', 29),
      // It starts before local midnight but belongs wholly to the endedAt date.
      prisma.studySession.create({ data: {
        userId: learner.id, deckId: deck.id, mode: 'FLASHCARD',
        startedAt: new Date('2026-08-04T16:59:00.000Z'), endedAt: new Date('2026-08-04T17:00:10.000Z'),
        durationSeconds: 70, completedItems: 1,
      } }),
      // Abandoned and exact-final-boundary sessions contribute zero.
      prisma.studySession.create({ data: {
        userId: learner.id, deckId: deck.id, mode: 'FLASHCARD',
        startedAt: new Date('2026-08-05T00:00:00.000Z'), endedAt: null, durationSeconds: null,
      } }),
      closedSession(learner.id, deck.id, '2026-08-06T17:00:00.000Z', 3_600),
    ])
    const before = await tableCounts(learner.id)

    const response = await instance.inject({ method: 'GET', url: '/api/v1/users/me/stats', headers: auth(learner.accessToken) })

    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toMatchObject({
      asOf: fixedNow.toISOString(),
      attemptsLastSevenDays: 4,
      studiedMinutesLastSevenDays: 3,
      accuracyPercent: 33,
      sevenDaySeries: [
        { date: '2026-07-31', studiedMinutes: 0, attempts: 1 },
        { date: '2026-08-01', studiedMinutes: 1, attempts: 0 },
        { date: '2026-08-02', studiedMinutes: 1, attempts: 0 },
        { date: '2026-08-03', studiedMinutes: 0, attempts: 0 },
        { date: '2026-08-04', studiedMinutes: 0, attempts: 0 },
        { date: '2026-08-05', studiedMinutes: 1, attempts: 2 },
        { date: '2026-08-06', studiedMinutes: 0, attempts: 1 },
      ],
    })
    expect(sum(response.json().sevenDaySeries, 'attempts')).toBe(response.json().attemptsLastSevenDays)
    expect(sum(response.json().sevenDaySeries, 'studiedMinutes')).toBe(response.json().studiedMinutesLastSevenDays)
    expect(await tableCounts(learner.id)).toEqual(before)
  })

  it('uses exact Los Angeles spring-forward and fall-back event boundaries', async () => {
    const springApp = await app('2026-03-10T12:00:00.000Z')
    const spring = await registerLearner(springApp, 'stats-spring', 'America/Los_Angeles')
    await Promise.all([
      createAttemptFixture({ userId: spring.id, answeredAt: '2026-03-08T07:59:59.999Z' }),
      createAttemptFixture({ userId: spring.id, answeredAt: '2026-03-08T08:00:00.000Z' }),
      createAttemptFixture({ userId: spring.id, answeredAt: '2026-03-09T06:59:59.999Z' }),
      createAttemptFixture({ userId: spring.id, answeredAt: '2026-03-09T07:00:00.000Z' }),
    ])
    const springStats = (await springApp.inject({
      method: 'GET', url: '/api/v1/users/me/stats', headers: auth(spring.accessToken),
    })).json()
    expect(springStats.sevenDaySeries).toEqual([
      { date: '2026-03-04', studiedMinutes: 0, attempts: 0 },
      { date: '2026-03-05', studiedMinutes: 0, attempts: 0 },
      { date: '2026-03-06', studiedMinutes: 0, attempts: 0 },
      { date: '2026-03-07', studiedMinutes: 0, attempts: 1 },
      { date: '2026-03-08', studiedMinutes: 0, attempts: 2 },
      { date: '2026-03-09', studiedMinutes: 0, attempts: 1 },
      { date: '2026-03-10', studiedMinutes: 0, attempts: 0 },
    ])

    await resetDatabase(prisma)
    const fallApp = await app('2026-11-03T12:00:00.000Z')
    const fall = await registerLearner(fallApp, 'stats-fall', 'America/Los_Angeles')
    await Promise.all([
      createAttemptFixture({ userId: fall.id, answeredAt: '2026-11-01T06:59:59.999Z' }),
      createAttemptFixture({ userId: fall.id, answeredAt: '2026-11-01T07:00:00.000Z' }),
      createAttemptFixture({ userId: fall.id, answeredAt: '2026-11-02T07:59:59.999Z' }),
      createAttemptFixture({ userId: fall.id, answeredAt: '2026-11-02T08:00:00.000Z' }),
    ])
    const fallStats = (await fallApp.inject({
      method: 'GET', url: '/api/v1/users/me/stats', headers: auth(fall.accessToken),
    })).json()
    expect(fallStats.sevenDaySeries).toEqual([
      { date: '2026-10-28', studiedMinutes: 0, attempts: 0 },
      { date: '2026-10-29', studiedMinutes: 0, attempts: 0 },
      { date: '2026-10-30', studiedMinutes: 0, attempts: 0 },
      { date: '2026-10-31', studiedMinutes: 0, attempts: 1 },
      { date: '2026-11-01', studiedMinutes: 0, attempts: 2 },
      { date: '2026-11-02', studiedMinutes: 0, attempts: 1 },
      { date: '2026-11-03', studiedMinutes: 0, attempts: 0 },
    ])
  })

  it('keeps due-count eligibility identical to the global due queue and computes effective streak without writes', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'stats-due-streak')
    const other = await registerLearner(instance, 'stats-due-other')
    const owned = await createDeckFixture({ ownerId: learner.id })
    const official = await createDeckFixture({ ownerId: other.id, visibility: 'PUBLIC', isOfficialSeed: true })
    const publicForeign = await createDeckFixture({ ownerId: other.id, visibility: 'PUBLIC' })
    await Promise.all([
      createReviewState({ userId: learner.id, cardId: owned.cards[0].id, dueAt: fixedNow }),
      createReviewState({ userId: learner.id, cardId: official.cards[0].id, dueAt: fixedNow }),
      createReviewState({ userId: learner.id, cardId: publicForeign.cards[0].id, dueAt: fixedNow }),
    ])
    await prisma.user.update({
      where: { id: learner.id }, data: { currentStreak: 6, lastStudyDate: new Date('2026-08-04T17:30:00.000Z') },
    })
    const before = await tableCounts(learner.id)

    const [due, stats] = await Promise.all([
      instance.inject({ method: 'GET', url: '/api/v1/review/due?limit=100', headers: auth(learner.accessToken) }),
      instance.inject({ method: 'GET', url: '/api/v1/users/me/stats', headers: auth(learner.accessToken) }),
    ])
    expect(due.statusCode).toBe(200)
    expect(stats.statusCode).toBe(200)
    expect(due.json().items).toHaveLength(2)
    expect(stats.json()).toMatchObject({ dueCount: 2, currentStreak: 6 })
    expect(await tableCounts(learner.id)).toEqual(before)

    await prisma.user.update({
      where: { id: learner.id }, data: { lastStudyDate: new Date('2026-08-03T17:30:00.000Z') },
    })
    const stale = await instance.inject({ method: 'GET', url: '/api/v1/users/me/stats', headers: auth(learner.accessToken) })
    expect(stale.json().currentStreak).toBe(0)
    await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({ currentStreak: 6 })
  })

  it('rounds quiz accuracy to nearest integer and returns null with no scored attempts', async () => {
    const instance = await app()
    const twoOfThree = await registerLearner(instance, 'stats-accuracy-two')
    const noScored = await registerLearner(instance, 'stats-accuracy-null')
    await Promise.all([
      createAttemptFixture({ userId: twoOfThree.id, answeredAt: fixedNow, isCorrect: true, mode: 'QUIZ' }),
      createAttemptFixture({ userId: twoOfThree.id, answeredAt: fixedNow, isCorrect: true, mode: 'QUIZ' }),
      createAttemptFixture({ userId: twoOfThree.id, answeredAt: fixedNow, isCorrect: false, mode: 'QUIZ' }),
      createAttemptFixture({ userId: twoOfThree.id, answeredAt: fixedNow, isCorrect: null, mode: 'FLASHCARD' }),
      createAttemptFixture({ userId: noScored.id, answeredAt: fixedNow, isCorrect: null, mode: 'FLASHCARD' }),
    ])

    const rounded = await instance.inject({ method: 'GET', url: '/api/v1/users/me/stats', headers: auth(twoOfThree.accessToken) })
    const empty = await instance.inject({ method: 'GET', url: '/api/v1/users/me/stats', headers: auth(noScored.accessToken) })
    expect(rounded.json()).toMatchObject({ attemptsLastSevenDays: 4, accuracyPercent: 67 })
    expect(empty.json()).toMatchObject({ attemptsLastSevenDays: 1, accuracyPercent: null })
  })

  it('limits recent decks to five currently accessible decks ordered by last study then ID', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'stats-recent-owner')
    const other = await registerLearner(instance, 'stats-recent-other')
    const deckIds = Array.from({ length: 6 }, (_, index) => `20000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`)
    const decks = []
    for (const [index, id] of deckIds.entries()) {
      decks.push(await createDeckFixture({ ownerId: learner.id, id, title: `Recent ${index + 1}` }))
    }
    const formerlyPublic = await createDeckFixture({ ownerId: other.id, visibility: 'PUBLIC', title: 'Formerly public' })
    const deleted = await createDeckFixture({ ownerId: learner.id, title: 'Deleted after study' })
    const times = [
      '2026-08-05T10:00:00.000Z', '2026-08-05T10:00:00.000Z', '2026-08-05T09:00:00.000Z',
      '2026-08-05T08:00:00.000Z', '2026-08-05T07:00:00.000Z', '2026-08-05T06:00:00.000Z',
    ]
    await Promise.all(decks.map((deck, index) => createAttemptFixture({
      userId: learner.id, deckId: deck.id, cardId: deck.cards[0].id, answeredAt: times[index],
    })))
    await createAttemptFixture({ userId: learner.id, deckId: formerlyPublic.id, cardId: formerlyPublic.cards[0].id, answeredAt: '2026-08-05T11:00:00.000Z' })
    await createAttemptFixture({ userId: learner.id, deckId: deleted.id, cardId: deleted.cards[0].id, answeredAt: '2026-08-05T12:00:00.000Z' })
    await createReviewState({ userId: learner.id, cardId: decks[0].cards[0].id, dueAt: fixedNow })
    await createReviewState({ userId: learner.id, cardId: decks[0].cards[1].id, dueAt: '2026-08-06T17:30:00.000Z' })
    await prisma.deck.update({ where: { id: formerlyPublic.id }, data: { visibility: 'PRIVATE' } })
    await prisma.deck.delete({ where: { id: deleted.id } })

    const response = await instance.inject({ method: 'GET', url: '/api/v1/users/me/stats', headers: auth(learner.accessToken) })

    expect(response.statusCode).toBe(200)
    expect(response.json().recentDecks).toEqual([
      { id: decks[0].id, title: 'Recent 1', cardCount: 2, dueCount: 1, lastStudiedAt: times[0] },
      { id: decks[1].id, title: 'Recent 2', cardCount: 2, dueCount: 0, lastStudiedAt: times[1] },
      { id: decks[2].id, title: 'Recent 3', cardCount: 2, dueCount: 0, lastStudiedAt: times[2] },
      { id: decks[3].id, title: 'Recent 4', cardCount: 2, dueCount: 0, lastStudiedAt: times[3] },
      { id: decks[4].id, title: 'Recent 5', cardCount: 2, dueCount: 0, lastStudiedAt: times[4] },
    ])
    expect(response.body).not.toContain('Formerly public')
    expect(response.body).not.toContain('Deleted after study')
    expect(response.body).not.toContain('Recent 6')
  })
})

function closedSession(userId: string, deckId: string, endedAt: string, durationSeconds: number) {
  return prisma.studySession.create({
    data: {
      userId, deckId, mode: 'FLASHCARD',
      startedAt: new Date(new Date(endedAt).getTime() - durationSeconds * 1_000),
      endedAt: new Date(endedAt), durationSeconds, completedItems: 1,
    },
  })
}

function sum(points: Array<Record<string, number>>, field: 'attempts' | 'studiedMinutes'): number {
  return points.reduce((total, point) => total + point[field], 0)
}

async function tableCounts(userId: string) {
  const [reviewStates, attempts, sessions, user] = await Promise.all([
    prisma.reviewState.count(), prisma.studyAttempt.count(), prisma.studySession.count(),
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { currentStreak: true, lastStudyDate: true } }),
  ])
  return { reviewStates, attempts, sessions, user }
}
