import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'

export const jwtAccessSecret = 'test-secret-that-is-at-least-thirty-two-characters-long'
export const fixedNow = new Date('2026-08-05T17:30:00.000Z')

export class MutableClock {
  constructor(private instant = fixedNow) {}
  now(): Date { return new Date(this.instant) }
  set(instant: Date | string): void { this.instant = new Date(instant) }
}

export async function createStudyApp(clock = new MutableClock()): Promise<FastifyInstance> {
  return buildApp({ logger: false, jwtAccessSecret, nodeEnv: 'test', clock })
}

export const auth = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` })

export async function registerLearner(
  app: FastifyInstance,
  suffix: string,
  timezone = 'Asia/Bangkok',
): Promise<{ id: string; accessToken: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      email: `${suffix}@example.com`,
      password: 'correct horse battery staple',
      displayName: `Learner ${suffix}`,
    },
  })
  if (response.statusCode !== 201) throw new Error(`Registration failed: ${response.body}`)
  const body = response.json<{ accessToken: string; user: { id: string } }>()
  if (timezone !== 'Asia/Bangkok') {
    const updated = await app.inject({
      method: 'PATCH', url: '/api/v1/users/me', headers: auth(body.accessToken), payload: { timezone },
    })
    if (updated.statusCode !== 200) throw new Error(`Timezone update failed: ${updated.body}`)
  }
  return { id: body.user.id, accessToken: body.accessToken }
}

export type CardFixture = {
  id?: string
  hanzi?: string
  pinyin?: string
  meaningVi?: string
}

export async function createDeckFixture(input: {
  ownerId: string
  id?: string
  title?: string
  visibility?: 'PRIVATE' | 'PUBLIC'
  isOfficialSeed?: boolean
  sourceDeckId?: string | null
  cards?: CardFixture[]
}) {
  const cards = input.cards ?? [{}, {}]
  return prisma.deck.create({
    data: {
      id: input.id,
      ownerId: input.ownerId,
      title: input.title ?? `Deck ${randomUUID()}`,
      visibility: input.visibility ?? 'PRIVATE',
      isOfficialSeed: input.isOfficialSeed ?? false,
      sourceDeckId: input.sourceDeckId,
      cards: {
        create: cards.map((card, index) => ({
          id: card.id,
          hanzi: card.hanzi ?? `字${index + 1}`,
          pinyin: card.pinyin ?? `zi${index + 1}`,
          meaningVi: card.meaningVi ?? `nghĩa ${index + 1}`,
          position: index + 1,
        })),
      },
    },
    include: { cards: { orderBy: { position: 'asc' } } },
  })
}

export async function startSession(
  app: FastifyInstance,
  accessToken: string,
  mode: 'FLASHCARD' | 'QUIZ' | 'REVIEW' | 'WRITING' | 'COURSE',
  deckId: string | null | undefined,
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/study/sessions',
    headers: auth(accessToken),
    payload: deckId === undefined ? { mode } : { mode, deckId },
  })
}

export async function createReviewState(input: {
  userId: string
  cardId: string
  dueAt: Date | string
  intervalDays?: number
  easeFactor?: number
  repetitions?: number
  lapses?: number
}) {
  return prisma.reviewState.create({
    data: {
      ...input,
      dueAt: new Date(input.dueAt),
      intervalDays: input.intervalDays ?? 0,
      easeFactor: input.easeFactor ?? 2.5,
      repetitions: input.repetitions ?? 0,
      lapses: input.lapses ?? 0,
    },
  })
}

export function idempotencyHeaders(accessToken: string, key = randomUUID()) {
  return { ...auth(accessToken), 'idempotency-key': key }
}

export async function createAttemptFixture(input: {
  userId: string
  deckId?: string | null
  cardId?: string | null
  sessionId?: string | null
  answeredAt: Date | string
  isCorrect?: boolean | null
  mode?: 'FLASHCARD' | 'QUIZ' | 'REVIEW' | 'WRITING'
}) {
  return prisma.studyAttempt.create({
    data: {
      userId: input.userId,
      deckId: input.deckId,
      cardId: input.cardId,
      sessionId: input.sessionId,
      mode: input.mode ?? 'FLASHCARD',
      isCorrect: input.isCorrect,
      answeredAt: new Date(input.answeredAt),
      idempotencyKey: randomUUID(),
      requestHash: 'a'.repeat(64),
      resultSnapshot: {},
    },
  })
}
