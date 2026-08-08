import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { StudyRepository } from '../src/modules/study/study.repository.js'
import { resetDatabase } from './database.js'
import { waitForLockWait, withRowBlocker } from './deck-lock-harness.js'
import {
  MutableClock,
  auth,
  createDeckFixture,
  createStudyApp,
  idempotencyHeaders,
  registerLearner,
  startSession,
} from './study-test-helpers.js'

describe('study and deck mutation lock ordering', () => {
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

  it('lets a rating commit before a waiting delete without deadlock or broken foreign keys', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'race-rating-delete-first')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)

    await withRowBlocker('Card', deck.cards[0].id, async (blocker, blockerPid, track) => {
      const rating = track(rate(instance, learner.accessToken, session.json().id, deck.cards[0].id))
      await waitForLockWait(blockerPid, 1)
      const deletion = track(instance.inject({
        method: 'DELETE', url: `/api/v1/decks/${deck.id}`, headers: auth(learner.accessToken),
      }))
      await waitForLockWait(blockerPid, 2)
      await blocker.query('COMMIT')

      expect((await rating).statusCode).toBe(200)
      expect((await deletion).statusCode).toBe(204)
    })

    expect(await prisma.deck.findUnique({ where: { id: deck.id } })).toBeNull()
    expect(await prisma.reviewState.count()).toBe(0)
    await expect(prisma.studyAttempt.findMany()).resolves.toEqual([
      expect.objectContaining({ deckId: null, cardId: null, rating: 'GOOD' }),
    ])
  }, 10_000)

  it('lets delete commit first so the waiting rating revalidates to DECK_NOT_FOUND with no write', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'race-delete-rating-first')
    const deck = await createDeckFixture({ ownerId: learner.id })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)

    await withRowBlocker('Deck', deck.id, async (blocker, blockerPid, track) => {
      const deletion = track(instance.inject({
        method: 'DELETE', url: `/api/v1/decks/${deck.id}`, headers: auth(learner.accessToken),
      }))
      await waitForLockWait(blockerPid, 1)
      const rating = track(rate(instance, learner.accessToken, session.json().id, deck.cards[0].id))
      await waitForLockWait(blockerPid, 2)
      await blocker.query('COMMIT')

      expect((await deletion).statusCode).toBe(204)
      const response = await rating
      expect(response.statusCode).toBe(404)
      expect(response.json().error).toMatchObject({ code: 'DECK_NOT_FOUND' })
    })

    expect(await prisma.studyAttempt.count()).toBe(0)
    expect(await prisma.reviewState.count()).toBe(0)
  }, 10_000)

  it('lets a rating commit before aggregate card replacement and preserves the committed attempt', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'race-rating-aggregate-first')
    const deck = await createDeckFixture({ ownerId: learner.id, title: 'Before rating' })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)

    await withRowBlocker('Card', deck.cards[0].id, async (blocker, blockerPid, track) => {
      const rating = track(rate(instance, learner.accessToken, session.json().id, deck.cards[0].id))
      await waitForLockWait(blockerPid, 1)
      const replacement = track(replaceWithoutRatedCard(instance, learner.accessToken, deck))
      await waitForLockWait(blockerPid, 2)
      await blocker.query('COMMIT')

      expect((await rating).statusCode).toBe(200)
      expect((await replacement).statusCode).toBe(200)
    })

    expect(await prisma.card.findUnique({ where: { id: deck.cards[0].id } })).toBeNull()
    expect(await prisma.reviewState.count()).toBe(0)
    await expect(prisma.studyAttempt.findMany()).resolves.toEqual([
      expect.objectContaining({ cardId: null, deckId: deck.id, rating: 'GOOD' }),
    ])
  }, 10_000)

  it('lets aggregate replacement commit first so rating revalidates to CARD_NOT_FOUND with no attempt', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'race-aggregate-rating-first')
    const deck = await createDeckFixture({ ownerId: learner.id, title: 'Before replacement' })
    const session = await startSession(instance, learner.accessToken, 'FLASHCARD', deck.id)

    await withRowBlocker('Deck', deck.id, async (blocker, blockerPid, track) => {
      const replacement = track(replaceWithoutRatedCard(instance, learner.accessToken, deck))
      await waitForLockWait(blockerPid, 1)
      const rating = track(rate(instance, learner.accessToken, session.json().id, deck.cards[0].id))
      await waitForLockWait(blockerPid, 2)
      await blocker.query('COMMIT')

      expect((await replacement).statusCode).toBe(200)
      const response = await rating
      expect(response.statusCode).toBe(404)
      expect(response.json().error).toMatchObject({ code: 'CARD_NOT_FOUND' })
    })

    expect(await prisma.studyAttempt.count()).toBe(0)
    expect(await prisma.reviewState.count()).toBe(0)
  }, 10_000)

  it.each(['snapshot-first', 'delete-first'] as const)(
    'keeps an issued snapshot lockable after deck deletion when %s wins',
    async (order) => {
      const instance = await app()
      const learner = await registerLearner(instance, `snapshot-learner-${order}`)
      const owner = await registerLearner(instance, `snapshot-owner-${order}`)
      const deck = await createDeckFixture({ ownerId: owner.id, visibility: 'PUBLIC' })
      const sessionResponse = await startSession(instance, learner.accessToken, 'QUIZ', deck.id)
      const sessionId = sessionResponse.json().id as string
      const snapshot = await createSnapshot(learner.id, deck.id, deck.cards[0].id, sessionId)
      const repository = new StudyRepository(prisma)

      if (order === 'snapshot-first') {
        await withRowBlocker('QuizQuestionSnapshot', snapshot.id, async (blocker, blockerPid, track) => {
          const read = track(readSnapshotUnderGlobalLocks(repository, learner.id, snapshot.jti))
          await waitForLockWait(blockerPid, 1)
          const deletion = track(instance.inject({
            method: 'DELETE', url: `/api/v1/decks/${deck.id}`, headers: auth(owner.accessToken),
          }))
          await waitForLockWait(blockerPid, 2)
          await blocker.query('COMMIT')
          expect(await read).toEqual({ prompt: 'Snapshot prompt', deckId: deck.id, cardId: deck.cards[0].id })
          expect((await deletion).statusCode).toBe(204)
        })
      } else {
        await withRowBlocker('Deck', deck.id, async (blocker, blockerPid, track) => {
          const deletion = track(instance.inject({
            method: 'DELETE', url: `/api/v1/decks/${deck.id}`, headers: auth(owner.accessToken),
          }))
          await waitForLockWait(blockerPid, 1)
          const read = track(readSnapshotUnderGlobalLocks(repository, learner.id, snapshot.jti))
          await waitForLockWait(blockerPid, 2)
          await blocker.query('COMMIT')
          expect((await deletion).statusCode).toBe(204)
          expect(await read).toEqual({ prompt: 'Snapshot prompt', deckId: null, cardId: null })
        })
      }

      await expect(prisma.quizQuestionSnapshot.findUniqueOrThrow({ where: { id: snapshot.id } })).resolves.toMatchObject({
        prompt: 'Snapshot prompt', deckId: null, cardId: null, sessionId,
      })
    },
    10_000,
  )
})

function rate(instance: Awaited<ReturnType<typeof buildApp>>, accessToken: string, sessionId: string, cardId: string) {
  return instance.inject({
    method: 'POST', url: `/api/v1/review/${cardId}/rate`, headers: idempotencyHeaders(accessToken),
    payload: { sessionId, rating: 'GOOD' },
  })
}

function replaceWithoutRatedCard(
  instance: Awaited<ReturnType<typeof buildApp>>,
  accessToken: string,
  deck: Awaited<ReturnType<typeof createDeckFixture>>,
) {
  return instance.inject({
    method: 'PUT', url: `/api/v1/decks/${deck.id}/aggregate`, headers: auth(accessToken),
    payload: {
      version: 1, title: 'After replacement', visibility: 'PRIVATE',
      cards: [{
        id: deck.cards[1].id, hanzi: deck.cards[1].hanzi,
        pinyin: deck.cards[1].pinyin, meaningVi: deck.cards[1].meaningVi,
      }],
    },
  })
}

async function createSnapshot(userId: string, deckId: string, cardId: string, sessionId: string) {
  const issuance = await prisma.quizIssuance.create({
    data: {
      userId, sessionId, idempotencyKey: randomUUID(), requestHash: 'b'.repeat(64),
      responseCiphertext: Buffer.from('ciphertext'), responseNonce: Buffer.alloc(12), responseTag: Buffer.alloc(16),
    },
  })
  return prisma.quizQuestionSnapshot.create({
    data: {
      jti: randomUUID(), tokenHash: 'c'.repeat(64), issuanceId: issuance.id,
      userId, deckId, cardId, sessionId, position: 0, type: 'HANZI_TO_MEANING',
      prompt: 'Snapshot prompt', options: [{ id: randomUUID(), label: 'Snapshot answer' }],
      correctOptionId: randomUUID(), explanation: 'Snapshot explanation',
      expiresAt: new Date('2026-08-05T18:00:00.000Z'),
    },
  })
}

async function readSnapshotUnderGlobalLocks(repository: StudyRepository, userId: string, jti: string) {
  const hint = await repository.findQuizQuestionLockHint(jti)
  if (!hint) throw new Error('Snapshot hint not found')
  return repository.transaction(async (transaction) => {
    await repository.lockUser(transaction, userId)
    if (hint.deckId) await repository.lockDeck(transaction, hint.deckId)
    await repository.lockStudySession(transaction, hint.sessionId)
    const snapshot = await repository.lockQuizQuestionSnapshot(transaction, hint.id)
    if (!snapshot) throw new Error('Snapshot disappeared')
    return { prompt: snapshot.prompt, deckId: snapshot.deckId, cardId: snapshot.cardId }
  })
}
