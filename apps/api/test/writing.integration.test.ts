import type { RecordWritingAttemptInput } from '@hanzi/shared'
import { randomUUID } from 'node:crypto'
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

const writingAttemptsUrl = '/api/v1/writing/attempts'
const requestClockSecret = 'writing-request-clock-secret-at-least-32-characters'
const scopedNow = new Date('2026-08-07T03:04:05.006Z')

describe('writing attempt API', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []

  beforeEach(async () => { await resetDatabase(prisma) })
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()))
    await prisma.$disconnect()
  })

  async function app(options: { clock?: MutableClock; requestClock?: boolean } = {}) {
    const clock = options.clock ?? new MutableClock()
    const instance = options.requestClock
      ? await buildApp({
          logger: false,
          jwtAccessSecret,
          nodeEnv: 'test',
          clock,
          studyTestClockSecret: requestClockSecret,
        })
      : await createStudyApp(clock)
    apps.push(instance)
    return instance
  }

  it('requires authentication and one valid Idempotency-Key', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'writing-header')
    const deck = await createDeckFixture({ ownerId: learner.id, cards: [{ hanzi: '你' }] })
    const session = await startSession(instance, learner.accessToken, 'WRITING', deck.id)
    const payload = completedPayload(session.json().id, deck.id, deck.cards[0].id)

    const unauthenticated = await instance.inject({
      method: 'POST',
      url: writingAttemptsUrl,
      headers: { 'idempotency-key': randomUUID() },
      payload,
    })
    expectApiError(unauthenticated, 401, 'AUTH_REQUIRED')

    const missing = await instance.inject({
      method: 'POST',
      url: writingAttemptsUrl,
      headers: auth(learner.accessToken),
      payload,
    })
    expectApiError(missing, 400, 'IDEMPOTENCY_KEY_REQUIRED')
    expect(missing.json().error.details).toBeNull()

    for (const key of ['not-a-uuid', `${randomUUID()}, ${randomUUID()}`]) {
      const invalid = await instance.inject({
        method: 'POST',
        url: writingAttemptsUrl,
        headers: { ...auth(learner.accessToken), 'idempotency-key': key },
        payload,
      })
      expectApiError(invalid, 400, 'VALIDATION_FAILED')
      expect(invalid.json().error.details).toEqual([{ field: 'idempotency-key' }])
    }
    expect(await prisma.studyAttempt.count()).toBe(0)
  })

  it('rejects non-exact bodies, conditional zero strokes, invalid counters, and invalid source characters', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'writing-validation')
    const deck = await createDeckFixture({
      ownerId: learner.id,
      cards: [{ hanzi: '你好龘' }, { hanzi: '谢' }],
    })
    const session = await startSession(instance, learner.accessToken, 'WRITING', deck.id)
    const payload = completedPayload(session.json().id, deck.id, deck.cards[0].id)
    const missingHints = {
      sessionId: payload.sessionId,
      deckId: payload.deckId,
      cardId: payload.cardId,
      character: payload.character,
      strokeCount: payload.strokeCount,
      mistakes: payload.mistakes,
      completed: payload.completed,
    }
    const cases: Array<{ value: unknown; field?: string; secret?: string }> = [
      { value: { ...payload, strokeCount: 0 }, field: 'strokeCount' },
      { value: { ...payload, strokeCount: 65 }, field: 'strokeCount' },
      { value: { ...payload, strokeCount: 1.5 }, field: 'strokeCount' },
      { value: { ...payload, mistakes: -1 }, field: 'mistakes' },
      { value: { ...payload, mistakes: 201 }, field: 'mistakes' },
      { value: { ...payload, mistakes: 1.5 }, field: 'mistakes' },
      { value: { ...payload, hints: -1 }, field: 'hints' },
      { value: { ...payload, hints: 51 }, field: 'hints' },
      { value: { ...payload, hints: 1.5 }, field: 'hints' },
      { value: { ...payload, character: '' }, field: 'character' },
      { value: { ...payload, character: '谢' }, field: 'character' },
      { value: missingHints, field: 'hints' },
      {
        value: { ...payload, clientTime: 'private-client-value' },
        secret: 'private-client-value',
      },
    ]

    for (const testCase of cases) {
      const response = await recordWritingAttempt(
        instance,
        learner.accessToken,
        testCase.value,
      )
      expectApiError(response, 400, 'VALIDATION_FAILED')
      if (testCase.field) {
        expect(response.json().error.details).toEqual(expect.arrayContaining([
          { field: testCase.field },
        ]))
      }
      if (testCase.secret) expect(response.body).not.toContain(testCase.secret)
    }

    for (const character of [
      'A',
      '\u4F60\u597D',
      '\u4F60\uFE00',
      '\u{20000}\u{E0100}',
      '\uD840',
      '\uDC00',
    ]) {
      const response = await recordWritingAttempt(instance, learner.accessToken, {
        ...payload,
        sessionId: randomUUID(),
        character,
      })
      expectApiError(response, 400, 'VALIDATION_FAILED')
      expect(response.json().error.details).toEqual(expect.arrayContaining([
        { field: 'character' },
      ]))
    }
    expect(await prisma.studyAttempt.count()).toBe(0)
  })

  it('records a completed owned attempt with the request-scoped instant and no completed-item mutation', async () => {
    const fallback = new MutableClock()
    fallback.set('1999-01-01T00:00:00.000Z')
    const instance = await app({ clock: fallback, requestClock: true })
    const learner = await registerLearner(instance, 'writing-owned')
    const deck = await createDeckFixture({
      ownerId: learner.id,
      cards: [{ hanzi: '你，好' }, { hanzi: '谢' }],
    })
    const session = await startSession(instance, learner.accessToken, 'WRITING', deck.id)
    const sessionId = session.json().id as string
    await prisma.studySession.update({ where: { id: sessionId }, data: { completedItems: 4 } })
    await prisma.user.update({
      where: { id: learner.id },
      data: { currentStreak: 4, lastStudyDate: new Date('2026-08-06T03:04:05.006Z') },
    })
    const payload = completedPayload(sessionId, deck.id, deck.cards[0].id, {
      character: '好', strokeCount: 6, mistakes: 3, hints: 2,
    })

    const response = await recordWritingAttempt(instance, learner.accessToken, payload, randomUUID(), {
      'x-hanzi-test-now': scopedNow.toISOString(),
      'x-hanzi-test-clock-secret': requestClockSecret,
    })

    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toEqual({
      attemptId: expect.any(String),
      answeredAt: scopedNow.toISOString(),
    })
    await expect(prisma.studyAttempt.findUniqueOrThrow({
      where: { id: response.json().attemptId },
    })).resolves.toMatchObject({
      userId: learner.id,
      deckId: deck.id,
      cardId: deck.cards[0].id,
      sessionId,
      mode: 'WRITING',
      rating: null,
      isCorrect: true,
      metadata: { character: '好', strokeCount: 6, mistakes: 3, hints: 2, completed: true },
      answeredAt: scopedNow,
      requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      resultSnapshot: response.json(),
    })
    await expect(prisma.studySession.findUniqueOrThrow({ where: { id: sessionId } })).resolves.toMatchObject({
      completedItems: 4,
    })
    await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
      currentStreak: 5,
      lastStudyDate: scopedNow,
    })
  })

  it('allows a completed public-foreign attempt and a zero-stroke missing-data skip', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'writing-public-learner')
    const owner = await registerLearner(instance, 'writing-public-owner')
    const publicDeck = await createDeckFixture({
      ownerId: owner.id,
      visibility: 'PUBLIC',
      cards: [{ hanzi: '你' }, { hanzi: '好' }],
    })
    const foreignSession = await startSession(instance, learner.accessToken, 'WRITING', publicDeck.id)
    const completed = await recordWritingAttempt(
      instance,
      learner.accessToken,
      completedPayload(foreignSession.json().id, publicDeck.id, publicDeck.cards[0].id),
    )
    expect(completed.statusCode, completed.body).toBe(200)

    const missingDataDeck = await createDeckFixture({
      ownerId: learner.id,
      cards: [{ hanzi: '龘' }, { hanzi: '谢' }],
    })
    const skipSession = await startSession(instance, learner.accessToken, 'WRITING', missingDataDeck.id)
    const skipPayload: RecordWritingAttemptInput = {
      sessionId: skipSession.json().id,
      deckId: missingDataDeck.id,
      cardId: missingDataDeck.cards[0].id,
      character: '龘',
      strokeCount: 0,
      mistakes: 0,
      hints: 0,
      completed: false,
    }
    const skipped = await recordWritingAttempt(instance, learner.accessToken, skipPayload)
    expect(skipped.statusCode, skipped.body).toBe(200)

    await expect(prisma.studyAttempt.findUniqueOrThrow({
      where: { id: completed.json().attemptId },
    })).resolves.toMatchObject({
      userId: learner.id,
      deckId: publicDeck.id,
      mode: 'WRITING',
      isCorrect: true,
    })
    await expect(prisma.studyAttempt.findUniqueOrThrow({
      where: { id: skipped.json().attemptId },
    })).resolves.toMatchObject({
      isCorrect: false,
      metadata: { character: '龘', strokeCount: 0, mistakes: 0, hints: 0, completed: false },
    })
    expect(await prisma.studySession.findMany({
      where: { id: { in: [foreignSession.json().id, skipSession.json().id] } },
      select: { completedItems: true },
    })).toEqual([{ completedItems: 0 }, { completedItems: 0 }])
  })

  it('hides missing and foreign sessions and rejects closed or non-WRITING sessions', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'writing-session-owner')
    const other = await registerLearner(instance, 'writing-session-other')
    const deck = await createDeckFixture({ ownerId: learner.id, cards: [{ hanzi: '你' }] })
    const writing = await startSession(instance, learner.accessToken, 'WRITING', deck.id)
    const base = completedPayload(writing.json().id, deck.id, deck.cards[0].id)

    const missing = await recordWritingAttempt(instance, learner.accessToken, {
      ...base, sessionId: randomUUID(),
    })
    expectApiError(missing, 404, 'STUDY_SESSION_NOT_FOUND')

    const foreign = await recordWritingAttempt(instance, other.accessToken, base)
    expectApiError(foreign, 404, 'STUDY_SESSION_NOT_FOUND')
    expect(foreign.statusCode).not.toBe(403)
    expect(foreign.body).not.toContain(writing.json().id)

    await prisma.studySession.update({
      where: { id: writing.json().id },
      data: { endedAt: fixedNow, durationSeconds: 0 },
    })
    const closed = await recordWritingAttempt(instance, learner.accessToken, base)
    expectApiError(closed, 409, 'STUDY_SESSION_CLOSED')

    const flashcard = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)
    const wrongMode = await recordWritingAttempt(instance, learner.accessToken, {
      ...base, sessionId: flashcard.json().id,
    })
    expectApiError(wrongMode, 409, 'STUDY_SESSION_MODE_MISMATCH')
    expect(await prisma.studyAttempt.count()).toBe(0)
  })

  it('revalidates deck visibility, deck/session identity, and current card membership before first insert', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'writing-source-learner')
    const owner = await registerLearner(instance, 'writing-source-owner')
    const deck = await createDeckFixture({
      ownerId: learner.id,
      cards: [{ hanzi: '你' }, { hanzi: '好' }],
    })
    const otherDeck = await createDeckFixture({
      ownerId: learner.id,
      cards: [{ hanzi: '谢' }, { hanzi: '再' }],
    })
    const session = await startSession(instance, learner.accessToken, 'WRITING', deck.id)
    const base = completedPayload(session.json().id, deck.id, deck.cards[0].id)

    const missingDeckId = randomUUID()
    const missingDeck = await recordWritingAttempt(instance, learner.accessToken, {
      ...base, deckId: missingDeckId,
    })
    expectApiError(missingDeck, 404, 'DECK_NOT_FOUND')

    const missingCard = await recordWritingAttempt(instance, learner.accessToken, {
      ...base, cardId: randomUUID(),
    })
    expectApiError(missingCard, 404, 'CARD_NOT_FOUND')

    const foreignCard = await recordWritingAttempt(instance, learner.accessToken, {
      ...base, cardId: otherDeck.cards[0].id,
    })
    expectApiError(foreignCard, 404, 'CARD_NOT_FOUND')

    const sessionDeckMismatch = await recordWritingAttempt(instance, learner.accessToken, {
      ...base,
      deckId: otherDeck.id,
      cardId: otherDeck.cards[0].id,
      character: '谢',
    })
    expectApiError(sessionDeckMismatch, 409, 'STUDY_SESSION_DECK_MISMATCH')

    const hiddenDeck = await createDeckFixture({
      ownerId: owner.id,
      visibility: 'PUBLIC',
      cards: [{ hanzi: '你' }, { hanzi: '好' }],
    })
    const hiddenSession = await startSession(instance, learner.accessToken, 'WRITING', hiddenDeck.id)
    await prisma.deck.update({ where: { id: hiddenDeck.id }, data: { visibility: 'PRIVATE' } })
    const hidden = await recordWritingAttempt(
      instance,
      learner.accessToken,
      completedPayload(hiddenSession.json().id, hiddenDeck.id, hiddenDeck.cards[0].id),
    )
    expectApiError(hidden, 404, 'DECK_NOT_FOUND')
    expect(hidden.statusCode).not.toBe(403)
    expect(hidden.body).not.toContain(hiddenDeck.id)
    expect(hidden.body).not.toContain(hiddenDeck.cards[0].id)

    const replacedDeck = await createDeckFixture({
      ownerId: learner.id,
      title: 'Before replacement',
      cards: [{ hanzi: '你' }, { hanzi: '好' }],
    })
    const replacedSession = await startSession(instance, learner.accessToken, 'WRITING', replacedDeck.id)
    const replaced = await replaceWithoutFirstCard(instance, learner.accessToken, replacedDeck)
    expect(replaced.statusCode, replaced.body).toBe(200)
    const replacedCard = await recordWritingAttempt(
      instance,
      learner.accessToken,
      completedPayload(replacedSession.json().id, replacedDeck.id, replacedDeck.cards[0].id),
    )
    expectApiError(replacedCard, 404, 'CARD_NOT_FOUND')

    const deletedDeck = await createDeckFixture({ ownerId: learner.id, cards: [{ hanzi: '你' }] })
    const deletedSession = await startSession(instance, learner.accessToken, 'WRITING', deletedDeck.id)
    const deletion = await instance.inject({
      method: 'DELETE', url: `/api/v1/decks/${deletedDeck.id}`, headers: auth(learner.accessToken),
    })
    expect(deletion.statusCode).toBe(204)
    const deleted = await recordWritingAttempt(
      instance,
      learner.accessToken,
      completedPayload(deletedSession.json().id, deletedDeck.id, deletedDeck.cards[0].id),
    )
    expectApiError(deleted, 404, 'DECK_NOT_FOUND')
    expect(await prisma.studyAttempt.count()).toBe(0)
  })

  it('exact-replays canonical bodies and conflicts when any body field changes', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'writing-replay')
    const deck = await createDeckFixture({
      ownerId: learner.id,
      cards: [{ hanzi: '你好' }, { hanzi: '谢' }],
    })
    const session = await startSession(instance, learner.accessToken, 'WRITING', deck.id)
    const payload = completedPayload(session.json().id, deck.id, deck.cards[0].id)
    const replayKey = randomUUID()

    const first = await recordWritingAttempt(instance, learner.accessToken, payload, replayKey.toUpperCase())
    const replay = await recordWritingAttempt(instance, learner.accessToken, {
      completed: payload.completed,
      hints: payload.hints,
      mistakes: payload.mistakes,
      strokeCount: payload.strokeCount,
      character: payload.character,
      cardId: payload.cardId,
      deckId: payload.deckId,
      sessionId: payload.sessionId,
    }, replayKey)
    expect(first.statusCode, first.body).toBe(200)
    expect(replay.statusCode, replay.body).toBe(200)
    expect(replay.json()).toEqual(first.json())

    const changes: Array<Record<string, unknown>> = [
      { sessionId: randomUUID() },
      { deckId: randomUUID() },
      { cardId: randomUUID() },
      { character: '好' },
      { strokeCount: payload.strokeCount + 1 },
      { mistakes: payload.mistakes + 1 },
      { hints: payload.hints + 1 },
      { completed: false },
    ]
    for (const change of changes) {
      const key = randomUUID()
      const accepted = await recordWritingAttempt(instance, learner.accessToken, payload, key)
      expect(accepted.statusCode, accepted.body).toBe(200)
      const conflict = await recordWritingAttempt(instance, learner.accessToken, {
        ...payload,
        ...change,
      }, key)
      expectApiError(conflict, 409, 'IDEMPOTENCY_CONFLICT')
    }
    expect(await prisma.studyAttempt.count()).toBe(1 + changes.length)
    await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
      currentStreak: 1,
      lastStudyDate: fixedNow,
    })
  })

  it('returns the stored snapshot after source deletion without revalidating deck, session, or card', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'writing-lost-response')
    const deck = await createDeckFixture({ ownerId: learner.id, cards: [{ hanzi: '你' }] })
    const session = await startSession(instance, learner.accessToken, 'WRITING', deck.id)
    const payload = completedPayload(session.json().id, deck.id, deck.cards[0].id)
    const key = randomUUID()
    const first = await recordWritingAttempt(instance, learner.accessToken, payload, key)
    expect(first.statusCode, first.body).toBe(200)

    const deletion = await instance.inject({
      method: 'DELETE', url: `/api/v1/decks/${deck.id}`, headers: auth(learner.accessToken),
    })
    expect(deletion.statusCode).toBe(204)
    const replay = await recordWritingAttempt(instance, learner.accessToken, payload, key)

    expect(replay.statusCode, replay.body).toBe(200)
    expect(replay.json()).toEqual(first.json())
    await expect(prisma.studyAttempt.findMany()).resolves.toEqual([
      expect.objectContaining({
        id: first.json().attemptId,
        deckId: null,
        cardId: null,
        resultSnapshot: first.json(),
      }),
    ])
  })

  it('collapses concurrent same-key attempts to one deep-equal result and one streak transition', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'writing-concurrent')
    const deck = await createDeckFixture({ ownerId: learner.id, cards: [{ hanzi: '你' }] })
    const session = await startSession(instance, learner.accessToken, 'WRITING', deck.id)
    const payload = completedPayload(session.json().id, deck.id, deck.cards[0].id)
    const key = randomUUID()
    await prisma.user.update({
      where: { id: learner.id },
      data: { currentStreak: 4, lastStudyDate: new Date('2026-08-04T17:30:00.000Z') },
    })

    await withRowBlocker('Deck', deck.id, async (blocker, blockerPid, track) => {
      const first = track(recordWritingAttempt(instance, learner.accessToken, payload, key))
      const firstWaiters = await waitForLockWait(blockerPid, 1)
      expect(firstWaiters).toHaveLength(1)
      const firstPid = firstWaiters[0]

      const second = track(recordWritingAttempt(instance, learner.accessToken, payload, key))
      const waiterChain = await waitForLockWait(blockerPid, 2)
      expect(waiterChain).toHaveLength(2)
      expect(waiterChain).toContain(firstPid)
      const secondPid = waiterChain.find((pid) => pid !== firstPid)
      if (secondPid === undefined) throw new Error('Expected a second API backend in the lock chain')
      const secondWait = (await blocker.query<{
        blockingPids: number[]
        query: string
      }>(`
        SELECT query, pg_blocking_pids(pid) AS "blockingPids"
        FROM pg_stat_activity
        WHERE pid = $1
      `, [secondPid])).rows[0]
      expect(secondWait.blockingPids).toContain(firstPid)
      expect(secondWait.query).toMatch(/FROM "User"[\s\S]*FOR UPDATE/)

      await blocker.query('COMMIT')
      const [firstResponse, secondResponse] = await Promise.all([first, second])
      expect([firstResponse.statusCode, secondResponse.statusCode]).toEqual([200, 200])
      expect(firstResponse.json()).toEqual(secondResponse.json())
    })

    expect(await prisma.studyAttempt.count()).toBe(1)
    await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
      currentStreak: 5,
      lastStudyDate: fixedNow,
    })
    await expect(prisma.studySession.findUniqueOrThrow({ where: { id: session.json().id } })).resolves.toMatchObject({
      completedItems: 0,
    })
  }, 15_000)

  it.each([
    ['delete', 'attempt-first'],
    ['delete', 'mutation-first'],
    ['private', 'attempt-first'],
    ['private', 'mutation-first'],
    ['replace-card', 'attempt-first'],
    ['replace-card', 'mutation-first'],
  ] as const)(
    'serializes writing against %s when %s commits without deadlock and revalidates the loser',
    async (mutationKind, commitOrder) => {
      const instance = await app()
      const raceSuffix = `${mutationKind === 'replace-card' ? 'r' : mutationKind[0]}-${commitOrder === 'attempt-first' ? 'a' : 'm'}`
      const learner = await registerLearner(
        instance,
        `writing-race-${raceSuffix}`,
      )
      const owner = mutationKind === 'private'
        ? await registerLearner(instance, `writing-owner-${raceSuffix}`)
        : learner
      const deck = await createDeckFixture({
        ownerId: owner.id,
        visibility: mutationKind === 'private' ? 'PUBLIC' : 'PRIVATE',
        title: `Race ${mutationKind}`,
        cards: [{ hanzi: '你' }, { hanzi: '好' }],
      })
      const session = await startSession(instance, learner.accessToken, 'WRITING', deck.id)
      const payload = completedPayload(session.json().id, deck.id, deck.cards[0].id)
      const mutate = () => mutationKind === 'delete'
        ? instance.inject({
            method: 'DELETE',
            url: `/api/v1/decks/${deck.id}`,
            headers: auth(owner.accessToken),
          })
        : mutationKind === 'private'
          ? instance.inject({
              method: 'PATCH',
              url: `/api/v1/decks/${deck.id}`,
              headers: auth(owner.accessToken),
              payload: { visibility: 'PRIVATE' },
            })
          : replaceWithoutFirstCard(instance, owner.accessToken, deck)
      const mutationStatus = mutationKind === 'delete' ? 204 : 200

      if (commitOrder === 'attempt-first') {
        await withRowBlocker('Card', deck.cards[0].id, async (blocker, blockerPid, track) => {
          const attempt = track(recordWritingAttempt(instance, learner.accessToken, payload))
          await waitForLockWait(blockerPid, 1)
          const mutation = track(mutate())
          await waitForLockWait(blockerPid, 2)
          await blocker.query('COMMIT')

          const attemptResponse = await attempt
          expect(attemptResponse.statusCode, attemptResponse.body).toBe(200)
          const mutationResponse = await mutation
          expect(mutationResponse.statusCode, mutationResponse.body).toBe(mutationStatus)
        })

        expect(await prisma.studyAttempt.count()).toBe(1)
        await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
          currentStreak: 1,
          lastStudyDate: fixedNow,
        })
      } else {
        await withRowBlocker('Deck', deck.id, async (blocker, blockerPid, track) => {
          const mutation = track(mutate())
          await waitForLockWait(blockerPid, 1)
          const attempt = track(recordWritingAttempt(instance, learner.accessToken, payload))
          await waitForLockWait(blockerPid, 2)
          await blocker.query('COMMIT')

          const mutationResponse = await mutation
          expect(mutationResponse.statusCode, mutationResponse.body).toBe(mutationStatus)
          const attemptResponse = await attempt
          expectApiError(
            attemptResponse,
            404,
            mutationKind === 'replace-card' ? 'CARD_NOT_FOUND' : 'DECK_NOT_FOUND',
          )
        })

        expect(await prisma.studyAttempt.count()).toBe(0)
        await expect(prisma.user.findUniqueOrThrow({ where: { id: learner.id } })).resolves.toMatchObject({
          currentStreak: 0,
          lastStudyDate: null,
        })
      }

      await expect(prisma.studySession.findUniqueOrThrow({
        where: { id: session.json().id },
      })).resolves.toMatchObject({ completedItems: 0 })
    },
    15_000,
  )
})

function completedPayload(
  sessionId: string,
  deckId: string,
  cardId: string,
  overrides: Partial<Pick<RecordWritingAttemptInput, 'character' | 'strokeCount' | 'mistakes' | 'hints'>> = {},
): RecordWritingAttemptInput {
  return {
    sessionId,
    deckId,
    cardId,
    character: '你',
    strokeCount: 7,
    mistakes: 2,
    hints: 1,
    completed: true,
    ...overrides,
  }
}

function recordWritingAttempt(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  payload: unknown,
  key = randomUUID(),
  headers: Record<string, string> = {},
) {
  return instance.inject({
    method: 'POST',
    url: writingAttemptsUrl,
    headers: { ...idempotencyHeaders(accessToken, key), ...headers },
    payload,
  })
}

function expectApiError(
  response: Awaited<ReturnType<Awaited<ReturnType<typeof buildApp>>['inject']>>,
  statusCode: number,
  code: string,
) {
  expect(response.statusCode, response.body).toBe(statusCode)
  expect(response.json().error).toMatchObject({ code })
  expect(response.json().error).toHaveProperty('details')
}

function replaceWithoutFirstCard(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  deck: Awaited<ReturnType<typeof createDeckFixture>>,
) {
  const retained = deck.cards[1]
  return instance.inject({
    method: 'PUT',
    url: `/api/v1/decks/${deck.id}/aggregate`,
    headers: auth(accessToken),
    payload: {
      version: deck.version,
      title: 'After replacement',
      visibility: 'PRIVATE',
      cards: [{
        id: retained.id,
        hanzi: retained.hanzi,
        pinyin: retained.pinyin,
        meaningVi: retained.meaningVi,
      }],
    },
  })
}
