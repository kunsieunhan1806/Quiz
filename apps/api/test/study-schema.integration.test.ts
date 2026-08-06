import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'

const NOW = new Date('2026-08-05T10:00:00.000Z')

describe('study persistence schema', () => {
  beforeEach(async () => {
    await resetDatabase(prisma)
  })

  afterAll(() => prisma.$disconnect())

  it('stores one review state per user and card with scheduling defaults', async () => {
    const fixture = await createFixture()
    const state = await prisma.reviewState.create({
      data: {
        userId: fixture.userA.id,
        cardId: fixture.cardA.id,
        dueAt: NOW,
      },
    })

    expect(state).toMatchObject({
      intervalDays: 0,
      easeFactor: 2.5,
      repetitions: 0,
      lapses: 0,
    })
    await expect(prisma.reviewState.create({
      data: { userId: fixture.userA.id, cardId: fixture.cardA.id, dueAt: NOW },
    })).rejects.toMatchObject({ code: 'P2002' })
    await expect(prisma.reviewState.create({
      data: { userId: fixture.userB.id, cardId: fixture.cardA.id, dueAt: NOW },
    })).resolves.toBeDefined()
  })

  it('scopes attempt and quiz-issuance retry UUIDs to a user', async () => {
    const fixture = await createFixture()
    const key = randomUUID()
    const first = await createAttemptFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionA.id,
      deckId: fixture.deckA.id,
      cardId: fixture.cardA.id,
      idempotencyKey: key,
    })

    await expect(createAttemptFixture({
      userId: fixture.userB.id,
      sessionId: fixture.sessionB.id,
      deckId: fixture.deckB.id,
      cardId: fixture.cardB.id,
      idempotencyKey: key,
    })).resolves.toBeDefined()
    await expect(createAttemptFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionC.id,
      deckId: fixture.deckA.id,
      cardId: fixture.cardA.id,
      idempotencyKey: key,
    })).rejects.toMatchObject({ code: 'P2002' })
    expect(first.idempotencyKey).toBe(key)

    await createQuizIssuanceFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionA.id,
      idempotencyKey: key,
    })
    await expect(createQuizIssuanceFixture({
      userId: fixture.userB.id,
      sessionId: fixture.sessionB.id,
      idempotencyKey: key,
    })).resolves.toBeDefined()
    await expect(createQuizIssuanceFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionC.id,
      idempotencyKey: key,
    })).rejects.toMatchObject({ code: 'P2002' })
  })

  it('enforces stable quiz-answer and issuance question identities', async () => {
    const fixture = await createFixture()
    const quizQuestionJti = randomUUID()

    await createAttemptFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionA.id,
      deckId: fixture.deckA.id,
      cardId: fixture.cardA.id,
      idempotencyKey: randomUUID(),
      quizQuestionJti,
    })
    await expect(createAttemptFixture({
      userId: fixture.userB.id,
      sessionId: fixture.sessionB.id,
      deckId: fixture.deckB.id,
      cardId: fixture.cardB.id,
      idempotencyKey: randomUUID(),
      quizQuestionJti,
    })).resolves.toBeDefined()
    await expect(createAttemptFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionC.id,
      deckId: fixture.deckA.id,
      cardId: fixture.cardA.id,
      idempotencyKey: randomUUID(),
      quizQuestionJti,
    })).rejects.toMatchObject({ code: 'P2002' })

    const issuanceA = await createQuizIssuanceFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionA.id,
      idempotencyKey: randomUUID(),
    })
    const issuanceB = await createQuizIssuanceFixture({
      userId: fixture.userB.id,
      sessionId: fixture.sessionB.id,
      idempotencyKey: randomUUID(),
    })
    await expect(createQuizIssuanceFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionA.id,
      idempotencyKey: randomUUID(),
    })).rejects.toMatchObject({ code: 'P2002' })

    const jti = randomUUID()
    const tokenHash = 'a'.repeat(64)
    await createQuizQuestionFixture({
      issuanceId: issuanceA.id,
      userId: fixture.userA.id,
      deckId: fixture.deckA.id,
      cardId: fixture.cardA.id,
      sessionId: fixture.sessionA.id,
      position: 0,
      jti,
      tokenHash,
    })
    await expect(createQuizQuestionFixture({
      issuanceId: issuanceA.id,
      userId: fixture.userA.id,
      deckId: fixture.deckA.id,
      cardId: fixture.cardA.id,
      sessionId: fixture.sessionA.id,
      position: 0,
      jti: randomUUID(),
      tokenHash: 'b'.repeat(64),
    })).rejects.toMatchObject({ code: 'P2002' })
    await expect(createQuizQuestionFixture({
      issuanceId: issuanceB.id,
      userId: fixture.userB.id,
      deckId: fixture.deckB.id,
      cardId: fixture.cardB.id,
      sessionId: fixture.sessionB.id,
      position: 0,
      jti,
      tokenHash: 'c'.repeat(64),
    })).rejects.toMatchObject({ code: 'P2002' })
    await expect(createQuizQuestionFixture({
      issuanceId: issuanceB.id,
      userId: fixture.userB.id,
      deckId: fixture.deckB.id,
      cardId: fixture.cardB.id,
      sessionId: fixture.sessionB.id,
      position: 1,
      jti: randomUUID(),
      tokenHash,
    })).rejects.toMatchObject({ code: 'P2002' })
  })

  it('cascades owned study rows while retaining nullable provenance', async () => {
    const fixture = await createFixture()
    await prisma.reviewState.create({
      data: { userId: fixture.userA.id, cardId: fixture.cardA.id, dueAt: NOW },
    })
    const attempt = await createAttemptFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionA.id,
      deckId: fixture.deckA.id,
      cardId: fixture.cardA.id,
      idempotencyKey: randomUUID(),
    })
    const issuance = await createQuizIssuanceFixture({
      userId: fixture.userA.id,
      sessionId: fixture.sessionA.id,
      idempotencyKey: randomUUID(),
    })
    const question = await createQuizQuestionFixture({
      issuanceId: issuance.id,
      userId: fixture.userA.id,
      deckId: fixture.deckA.id,
      cardId: fixture.cardA.id,
      sessionId: fixture.sessionA.id,
      position: 0,
      jti: randomUUID(),
      tokenHash: 'd'.repeat(64),
    })

    await prisma.card.delete({ where: { id: fixture.cardA.id } })
    await expect(prisma.reviewState.count({ where: { userId: fixture.userA.id } })).resolves.toBe(0)
    await expect(prisma.studyAttempt.findUniqueOrThrow({ where: { id: attempt.id } }))
      .resolves.toMatchObject({ cardId: null })
    await expect(prisma.quizQuestionSnapshot.findUniqueOrThrow({ where: { id: question.id } }))
      .resolves.toMatchObject({ cardId: null })

    await prisma.deck.delete({ where: { id: fixture.deckA.id } })
    await expect(prisma.studySession.findUniqueOrThrow({ where: { id: fixture.sessionA.id } }))
      .resolves.toMatchObject({ deckId: null })
    await expect(prisma.studyAttempt.findUniqueOrThrow({ where: { id: attempt.id } }))
      .resolves.toMatchObject({ deckId: null })
    await expect(prisma.quizQuestionSnapshot.findUniqueOrThrow({ where: { id: question.id } }))
      .resolves.toMatchObject({ deckId: null })

    await prisma.studySession.delete({ where: { id: fixture.sessionA.id } })
    await expect(prisma.studyAttempt.findUniqueOrThrow({ where: { id: attempt.id } }))
      .resolves.toMatchObject({ sessionId: null })
    await expect(prisma.quizIssuance.count({ where: { id: issuance.id } })).resolves.toBe(0)
    await expect(prisma.quizQuestionSnapshot.count({ where: { id: question.id } })).resolves.toBe(0)

    await prisma.user.delete({ where: { id: fixture.userB.id } })
    await expect(prisma.studySession.count({ where: { userId: fixture.userB.id } })).resolves.toBe(0)
    await expect(prisma.studyAttempt.count({ where: { userId: fixture.userB.id } })).resolves.toBe(0)
  })
})

async function createFixture() {
  const userA = await prisma.user.create({
    data: {
      email: `${randomUUID()}@example.com`,
      passwordHash: 'hash',
      displayName: 'Learner A',
    },
  })
  const userB = await prisma.user.create({
    data: {
      email: `${randomUUID()}@example.com`,
      passwordHash: 'hash',
      displayName: 'Learner B',
    },
  })
  const deckA = await prisma.deck.create({
    data: { ownerId: userA.id, title: 'Deck A' },
  })
  const deckB = await prisma.deck.create({
    data: { ownerId: userB.id, title: 'Deck B' },
  })
  const cardA = await prisma.card.create({
    data: {
      deckId: deckA.id,
      hanzi: '一',
      pinyin: 'yī',
      meaningVi: 'một',
      position: 1,
    },
  })
  const cardB = await prisma.card.create({
    data: {
      deckId: deckB.id,
      hanzi: '二',
      pinyin: 'èr',
      meaningVi: 'hai',
      position: 1,
    },
  })
  const sessionA = await prisma.studySession.create({
    data: { userId: userA.id, deckId: deckA.id, mode: 'QUIZ', startedAt: NOW },
  })
  const sessionB = await prisma.studySession.create({
    data: { userId: userB.id, deckId: deckB.id, mode: 'QUIZ', startedAt: NOW },
  })
  const sessionC = await prisma.studySession.create({
    data: { userId: userA.id, deckId: deckA.id, mode: 'QUIZ', startedAt: NOW },
  })

  return { userA, userB, deckA, deckB, cardA, cardB, sessionA, sessionB, sessionC }
}

async function createAttemptFixture(input: {
  userId: string
  deckId: string
  cardId: string
  sessionId: string
  idempotencyKey: string
  quizQuestionJti?: string
}) {
  return prisma.studyAttempt.create({
    data: {
      ...input,
      mode: 'QUIZ',
      isCorrect: true,
      answeredAt: NOW,
      requestHash: '1'.repeat(64),
      resultSnapshot: { isCorrect: true },
    },
  })
}

async function createQuizIssuanceFixture(input: {
  userId: string
  sessionId: string
  idempotencyKey: string
}) {
  return prisma.quizIssuance.create({
    data: {
      ...input,
      requestHash: '2'.repeat(64),
      responseCiphertext: Buffer.from('ciphertext'),
      responseNonce: Buffer.alloc(12, 1),
      responseTag: Buffer.alloc(16, 2),
    },
  })
}

async function createQuizQuestionFixture(input: {
  issuanceId: string
  userId: string
  deckId: string
  cardId: string
  sessionId: string
  position: number
  jti: string
  tokenHash: string
}) {
  return prisma.quizQuestionSnapshot.create({
    data: {
      ...input,
      type: 'HANZI_TO_MEANING',
      prompt: '一',
      options: [{ id: randomUUID(), label: 'một' }],
      correctOptionId: randomUUID(),
      explanation: 'Giải thích',
      expiresAt: new Date('2026-08-05T10:15:00.000Z'),
    },
  })
}
