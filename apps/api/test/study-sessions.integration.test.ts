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
  registerLearner,
  startSession,
} from './study-test-helpers.js'

describe('study session API', () => {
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

  it('requires authentication and enforces the mode/deck and current-visibility matrix', async () => {
    const instance = await app()
    const unauthenticated = await instance.inject({
      method: 'POST', url: '/api/v1/study/sessions', payload: { mode: 'REVIEW', deckId: null },
    })
    expect(unauthenticated.statusCode).toBe(401)
    expect(unauthenticated.json().error).toMatchObject({ code: 'AUTH_REQUIRED' })

    const learner = await registerLearner(instance, 'session-owner')
    const other = await registerLearner(instance, 'session-other')
    const owned = await createDeckFixture({ ownerId: learner.id, title: 'Owned' })
    const source = await createDeckFixture({ ownerId: other.id, title: 'Source', visibility: 'PUBLIC' })
    const copied = await createDeckFixture({ ownerId: learner.id, title: 'Copy', sourceDeckId: source.id })
    const official = await createDeckFixture({ ownerId: other.id, title: 'Official', visibility: 'PUBLIC', isOfficialSeed: true })
    const publicForeign = await createDeckFixture({ ownerId: other.id, title: 'Public foreign', visibility: 'PUBLIC' })
    const privateForeign = await createDeckFixture({ ownerId: other.id, title: 'Private foreign' })

    for (const mode of ['FLASHCARD', 'QUIZ', 'WRITING'] as const) {
      const missing = await startSession(instance, learner.accessToken, mode, undefined)
      expect(missing.statusCode).toBe(400)
      expect(missing.json().error).toMatchObject({
        code: 'VALIDATION_FAILED', details: [{ field: 'deckId' }],
      })
      const nullDeck = await startSession(instance, learner.accessToken, mode, null)
      expect(nullDeck.statusCode).toBe(400)
      expect(nullDeck.json().error).toMatchObject({ code: 'VALIDATION_FAILED' })
    }

    for (const deck of [owned, copied, official, publicForeign]) {
      const response = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
      expect(response.statusCode, response.body).toBe(201)
      expect(response.json()).toEqual({
        id: expect.any(String), userId: learner.id, deckId: deck.id, mode: 'FLASHCARD',
        startedAt: fixedNow.toISOString(), endedAt: null, durationSeconds: null, completedItems: 0,
      })
    }

    for (const deckId of [undefined, null, owned.id, publicForeign.id]) {
      const response = await startSession(instance, learner.accessToken, 'REVIEW', deckId)
      expect(response.statusCode, response.body).toBe(201)
      expect(response.json()).toMatchObject({ mode: 'REVIEW', deckId: deckId ?? null })
    }

    for (const deckId of [undefined, null]) {
      const response = await startSession(instance, learner.accessToken, 'COURSE', deckId)
      expect(response.statusCode, response.body).toBe(201)
      expect(response.json()).toMatchObject({ mode: 'COURSE', deckId: null })
      const complete = await instance.inject({
        method: 'POST', url: `/api/v1/study/sessions/${response.json().id as string}/complete`,
        headers: auth(learner.accessToken), payload: { completedItems: 1 },
      })
      expect(complete.statusCode, complete.body).toBe(200)
      expect(complete.json()).toMatchObject({ mode: 'COURSE', deckId: null, completedItems: 1 })
    }

    const hidden = await startSession(instance, learner.accessToken, 'FLASHCARD', privateForeign.id)
    expect(hidden.statusCode).toBe(404)
    expect(hidden.json().error).toMatchObject({ code: 'DECK_NOT_FOUND', details: null })
  })

  it('uses one injected server instant, clamps duration, and preserves the first completion', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'complete-owner')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const started = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    const sessionId = started.json().id as string

    clock.set('2026-08-05T17:31:40.999Z')
    const clientTime = await instance.inject({
      method: 'POST', url: `/api/v1/study/sessions/${sessionId}/complete`, headers: auth(learner.accessToken),
      payload: { completedItems: 4, endedAt: '1999-01-01T00:00:00.000Z' },
    })
    expect(clientTime.statusCode).toBe(400)
    expect(clientTime.json().error).toMatchObject({ code: 'VALIDATION_FAILED' })

    const first = await instance.inject({
      method: 'POST', url: `/api/v1/study/sessions/${sessionId}/complete`, headers: auth(learner.accessToken),
      payload: { completedItems: 4 },
    })
    expect(first.statusCode).toBe(200)
    expect(first.json()).toMatchObject({
      id: sessionId,
      endedAt: '2026-08-05T17:31:40.999Z',
      durationSeconds: 100,
      completedItems: 4,
    })

    clock.set('2026-08-06T20:00:00.000Z')
    const duplicate = await instance.inject({
      method: 'POST', url: `/api/v1/study/sessions/${sessionId}/complete`, headers: auth(learner.accessToken),
      payload: { completedItems: 499 },
    })
    expect(duplicate.json()).toEqual(first.json())

    clock.set(fixedNow)
    const long = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    clock.set('2026-08-05T20:30:01.000Z')
    const capped = await instance.inject({
      method: 'POST', url: `/api/v1/study/sessions/${long.json().id as string}/complete`, headers: auth(learner.accessToken),
      payload: { completedItems: 1 },
    })
    expect(capped.json().durationSeconds).toBe(7_200)

    clock.set(fixedNow)
    const future = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    clock.set('2026-08-05T17:29:00.000Z')
    const nonnegative = await instance.inject({
      method: 'POST', url: `/api/v1/study/sessions/${future.json().id as string}/complete`, headers: auth(learner.accessToken),
      payload: { completedItems: 1 },
    })
    expect(nonnegative.json().durationSeconds).toBe(0)
  })

  it('hides foreign sessions and can close a session after its source deck is deleted', async () => {
    const instance = await app()
    const owner = await registerLearner(instance, 'complete-owner-hidden')
    const other = await registerLearner(instance, 'complete-other-hidden')
    const deck = await createDeckFixture({ ownerId: owner.id })
    const started = await startSession(instance, owner.accessToken, 'FLASHCARD', deck.id)
    const sessionId = started.json().id as string

    const foreign = await instance.inject({
      method: 'POST', url: `/api/v1/study/sessions/${sessionId}/complete`, headers: auth(other.accessToken),
      payload: { completedItems: 1 },
    })
    expect(foreign.statusCode).toBe(404)
    expect(foreign.json().error).toMatchObject({ code: 'STUDY_SESSION_NOT_FOUND', details: null })

    await prisma.deck.delete({ where: { id: deck.id } })
    const completed = await instance.inject({
      method: 'POST', url: `/api/v1/study/sessions/${sessionId}/complete`, headers: auth(owner.accessToken),
      payload: { completedItems: 1 },
    })
    expect(completed.statusCode, completed.body).toBe(200)
    expect(completed.json()).toMatchObject({ id: sessionId, deckId: null, completedItems: 1 })
  })

  it('closes once under simultaneous completion calls and returns one stored DTO to both callers', async () => {
    const clock = new MutableClock()
    const instance = await app(clock)
    const learner = await registerLearner(instance, 'complete-race')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const started = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    const sessionId = started.json().id as string
    clock.set('2026-08-05T17:32:00.000Z')

    const responses = await Promise.all([1, 2].map((completedItems) => instance.inject({
      method: 'POST', url: `/api/v1/study/sessions/${sessionId}/complete`, headers: auth(learner.accessToken),
      payload: { completedItems },
    })))

    expect(responses.map((response) => response.statusCode)).toEqual([200, 200])
    expect(responses[0].json()).toEqual(responses[1].json())
    expect([1, 2]).toContain(responses[0].json().completedItems)
    await expect(prisma.studySession.findUniqueOrThrow({ where: { id: sessionId } })).resolves.toMatchObject({
      completedItems: responses[0].json().completedItems,
      endedAt: new Date('2026-08-05T17:32:00.000Z'),
      durationSeconds: 120,
    })
  })
})
