import {
  type DashboardStats,
  type DueReviewResponse,
  type RateCardInput,
  type RateCardResult,
  type RecordFlashcardAttemptInput,
  type StartStudySessionInput,
  type StudyAttemptResult,
  type StudySessionDto,
} from '@hanzi/shared'
import { createHash, randomUUID } from 'node:crypto'
import { AppError } from '../../errors.js'
import { Prisma } from '../../generated/prisma/client.js'
import {
  buildSevenDayWindow,
  calculateStreakUpdate,
  effectiveCurrentStreak,
  type Clock,
} from './clock.js'
import { scheduleReview } from './srs.js'
import {
  StudyRepository,
  type DueReviewRecord,
  type LockedStudySession,
} from './study.repository.js'

const maxSessionSeconds = 7_200
const defaultDueLimit = 100

export class StudyService {
  constructor(
    private readonly repository: StudyRepository,
    private readonly clock: Clock,
  ) {}

  async startSession(userId: string, input: StartStudySessionInput): Promise<StudySessionDto> {
    const deckId = input.deckId ?? null
    if (input.mode !== 'REVIEW' && deckId === null) validation('deckId')
    const now = this.clock.now()

    const session = await this.repository.transaction(async (transaction) => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      const deck = deckId ? await this.repository.lockDeck(transaction, deckId) : null
      if (deckId && (!deck || !isVisibleDeck(deck, userId))) deckNotFound()
      return this.repository.createSession(transaction, {
        userId,
        deckId,
        mode: input.mode,
        startedAt: now,
      })
    })
    return presentSession(session)
  }

  async completeSession(userId: string, sessionId: string, completedItems: number): Promise<StudySessionDto> {
    const hint = await this.repository.findSessionLockHint(sessionId)
    const now = this.clock.now()
    const session = await this.repository.transaction(async (transaction) => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      if (hint?.deckId) await this.repository.lockDeck(transaction, hint.deckId)
      const locked = await this.repository.lockStudySession(transaction, sessionId)
      if (!locked || locked.userId !== userId) sessionNotFound()
      if (locked.endedAt) return locked

      const durationSeconds = Math.min(
        maxSessionSeconds,
        Math.max(0, Math.floor((now.getTime() - locked.startedAt.getTime()) / 1_000)),
      )
      return this.repository.updateSession(transaction, sessionId, {
        endedAt: now,
        durationSeconds,
        completedItems,
      })
    })
    return presentSession(session)
  }

  async getDue(userId: string, input: { deckId?: string; limit?: number }): Promise<DueReviewResponse> {
    const now = this.clock.now()
    if (input.deckId && !await this.repository.findVisibleDeck(input.deckId, userId)) deckNotFound()
    const records = await this.repository.findDueReviews({
      userId,
      deckId: input.deckId,
      now,
      limit: input.limit ?? defaultDueLimit,
    })
    return { serverNow: now.toISOString(), items: records.map(presentDueReview) }
  }

  async recordFlashcardAttempt(
    userId: string,
    idempotencyKey: string,
    input: RecordFlashcardAttemptInput,
  ): Promise<StudyAttemptResult> {
    const requestHash = studyAttemptRequestHash('flashcard', input)
    const normalizedKey = normalizeIdempotencyKey(idempotencyKey)
    return this.executeIdempotentAttempt({
      userId,
      idempotencyKey: normalizedKey,
      requestHash,
      run: async (transaction, now) => {
        const deck = await this.repository.lockDeck(transaction, input.deckId)
        const session = await this.repository.lockStudySession(transaction, input.sessionId)
        const card = await this.repository.lockCard(transaction, input.cardId)
        validateOwnedSession(session, userId)
        if (session.endedAt) sessionClosed()
        if (session.mode !== 'FLASHCARD') sessionModeMismatch()
        if (!deck || !isVisibleDeck(deck, userId)) deckNotFound()
        if (session.deckId !== input.deckId) sessionDeckMismatch()
        if (!card || card.deckId !== input.deckId) cardNotFound()

        const attemptId = randomUUID()
        const result: StudyAttemptResult = { attemptId, answeredAt: now.toISOString() }
        return {
          attempt: {
            id: attemptId,
            userId,
            deckId: input.deckId,
            cardId: input.cardId,
            sessionId: input.sessionId,
            mode: 'FLASHCARD',
            rating: null,
            isCorrect: null,
            metadata: { revealed: true },
            answeredAt: now,
            idempotencyKey: normalizedKey,
            requestHash,
            resultSnapshot: result as Prisma.InputJsonObject,
          },
          result,
        }
      },
    })
  }

  async rateCard(
    userId: string,
    cardId: string,
    idempotencyKey: string,
    input: RateCardInput,
  ): Promise<RateCardResult> {
    const [cardHint, sessionHint] = await Promise.all([
      this.repository.findCardLockHint(cardId),
      this.repository.findSessionLockHint(input.sessionId),
    ])
    const deckIdHint = cardHint?.deckId ?? sessionHint?.deckId ?? null
    const requestHash = studyAttemptRequestHash('rate', { cardId, ...input })
    const normalizedKey = normalizeIdempotencyKey(idempotencyKey)

    return this.executeIdempotentAttempt({
      userId,
      idempotencyKey: normalizedKey,
      requestHash,
      run: async (transaction, now) => {
        const deck = deckIdHint ? await this.repository.lockDeck(transaction, deckIdHint) : null
        const session = await this.repository.lockStudySession(transaction, input.sessionId)
        const card = await this.repository.lockCard(transaction, cardId)
        const current = card ? await this.repository.lockReviewState(transaction, userId, cardId) : null

        validateOwnedSession(session, userId)
        if (session.endedAt) sessionClosed()
        if (session.mode !== 'FLASHCARD' && session.mode !== 'REVIEW') sessionModeMismatch()
        if (!deck) {
          if (deckIdHint) deckNotFound()
          cardNotFound()
        }
        if (!card || card.deckId !== deck.id || card.deckId !== deckIdHint) cardNotFound()

        if (session.deckId === null) {
          if (session.mode !== 'REVIEW') sessionDeckMismatch()
          if (deck.ownerId !== userId && !deck.isOfficialSeed) deckNotFound()
        } else {
          if (session.deckId !== deck.id) sessionDeckMismatch()
          if (!isVisibleDeck(deck, userId)) deckNotFound()
        }

        const scheduled = scheduleReview({
          current: current ?? { intervalDays: 0, easeFactor: 2.5, repetitions: 0, lapses: 0 },
          rating: input.rating,
          now,
        })
        await this.repository.upsertReviewState(transaction, {
          userId,
          cardId,
          ...scheduled,
        })

        const attemptId = randomUUID()
        const result: RateCardResult = {
          attemptId,
          answeredAt: now.toISOString(),
          cardId,
          rating: input.rating,
          dueAt: scheduled.dueAt.toISOString(),
          intervalDays: scheduled.intervalDays,
          easeFactor: scheduled.easeFactor,
          repetitions: scheduled.repetitions,
          lapses: scheduled.lapses,
        }
        return {
          attempt: {
            id: attemptId,
            userId,
            deckId: deck.id,
            cardId,
            sessionId: input.sessionId,
            mode: session.mode,
            rating: input.rating,
            isCorrect: null,
            answeredAt: now,
            idempotencyKey: normalizedKey,
            requestHash,
            resultSnapshot: result as Prisma.InputJsonObject,
          },
          result,
        }
      },
    })
  }

  async executeIdempotentAttempt<T extends object>(input: {
    userId: string
    idempotencyKey: string
    requestHash: string
    run: (transaction: Prisma.TransactionClient, now: Date) => Promise<{
      attempt: Prisma.StudyAttemptUncheckedCreateInput
      result: T
    }>
  }): Promise<T> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey)
    const now = this.clock.now()
    try {
      return await this.repository.transaction(async (transaction) => {
        const user = await this.repository.lockUser(transaction, input.userId)
        if (!user) authRequired()
        const existing = await this.repository.findAttemptByKey(transaction, input.userId, idempotencyKey)
        if (existing) return replayAttempt<T>(existing, input.requestHash)

        const output = await input.run(transaction, now)
        await this.repository.createAttempt(transaction, {
          ...output.attempt,
          userId: input.userId,
          idempotencyKey,
          requestHash: input.requestHash,
          resultSnapshot: output.result as Prisma.InputJsonObject,
        })
        await this.repository.updateStreak(transaction, input.userId, {
          currentStreak: calculateStreakUpdate({
            currentStreak: user.currentStreak,
            lastStudyDate: user.lastStudyDate,
            now,
            timeZone: user.timezone,
          }),
          lastStudyDate: now,
        })
        return output.result
      })
    } catch (error) {
      if (!isUniqueConstraint(error)) throw error
      return this.repository.transaction(async (transaction) => {
        const user = await this.repository.lockUser(transaction, input.userId)
        if (!user) authRequired()
        const existing = await this.repository.findAttemptByKey(transaction, input.userId, idempotencyKey)
        if (!existing) throw error
        return replayAttempt<T>(existing, input.requestHash)
      })
    }
  }

  async getStats(userId: string): Promise<DashboardStats> {
    const asOf = this.clock.now()
    const user = await this.repository.findStatsUser(userId)
    if (!user) authRequired()
    const window = buildSevenDayWindow(asOf, user.timezone)
    const start = window.boundaries[0]
    const end = window.boundaries[7]
    const [attempts, sessions, dueCount, recentDecks] = await Promise.all([
      this.repository.findAttemptsInWindow(userId, start, end),
      this.repository.findSessionsInWindow(userId, start, end),
      this.repository.countGlobalDue(userId, asOf),
      this.repository.findRecentDecks(userId, asOf),
    ])

    const attemptCounts = Array<number>(7).fill(0)
    const durationSeconds = Array<number>(7).fill(0)
    let correct = 0
    let scored = 0
    for (const attempt of attempts) {
      const bucket = bucketIndex(attempt.answeredAt, window.boundaries)
      if (bucket === -1) continue
      attemptCounts[bucket] += 1
      if (attempt.isCorrect !== null) {
        scored += 1
        if (attempt.isCorrect) correct += 1
      }
    }
    for (const session of sessions) {
      if (!session.endedAt || session.durationSeconds === null) continue
      const bucket = bucketIndex(session.endedAt, window.boundaries)
      if (bucket !== -1) durationSeconds[bucket] += session.durationSeconds
    }

    const sevenDaySeries = window.dates.map((date, index) => ({
      date,
      attempts: attemptCounts[index],
      studiedMinutes: Math.floor((durationSeconds[index] + 30) / 60),
    }))
    return {
      asOf: asOf.toISOString(),
      dueCount,
      currentStreak: effectiveCurrentStreak({
        currentStreak: user.currentStreak,
        lastStudyDate: user.lastStudyDate,
        now: asOf,
        timeZone: user.timezone,
      }),
      studiedMinutesLastSevenDays: sevenDaySeries.reduce((sum, point) => sum + point.studiedMinutes, 0),
      attemptsLastSevenDays: sevenDaySeries.reduce((sum, point) => sum + point.attempts, 0),
      accuracyPercent: scored === 0 ? null : Math.round(100 * correct / scored),
      sevenDaySeries,
      recentDecks: recentDecks.map((deck) => ({
        id: deck.id,
        title: deck.title,
        cardCount: deck.cardCount,
        dueCount: deck.dueCount,
        lastStudiedAt: deck.lastStudiedAt.toISOString(),
      })),
    }
  }
}

export function studyAttemptRequestHash(
  operation: 'flashcard' | 'rate' | 'quiz-answer',
  value: unknown,
): string {
  return createHash('sha256')
    .update(`hanzi-study-attempt:v1\0${operation}\0`)
    .update(canonicalJson(value))
    .digest('hex')
}

export function canonicalJson(value: unknown): string {
  return canonicalize(value, new Set())
}

function canonicalize(value: unknown, ancestors: Set<object>): string {
  if (value === null) return 'null'
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Canonical JSON accepts only finite numbers')
    return JSON.stringify(value)
  }
  if (typeof value !== 'object') throw new TypeError('Canonical JSON accepts only JSON values')
  if (ancestors.has(value)) throw new TypeError('Canonical JSON does not accept cycles')
  ancestors.add(value)
  try {
    if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item, ancestors)).join(',')}]`
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Canonical JSON accepts only plain objects')
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(record[key], ancestors)}`).join(',')}}`
  } finally {
    ancestors.delete(value)
  }
}

function replayAttempt<T extends object>(
  attempt: { requestHash: string; resultSnapshot: Prisma.JsonValue },
  requestHash: string,
): T {
  if (attempt.requestHash !== requestHash) idempotencyConflict()
  const result = attempt.resultSnapshot
  if (!result || Array.isArray(result) || typeof result !== 'object') throw new Error('Stored attempt result is invalid')
  return result as T
}

function normalizeIdempotencyKey(value: string): string {
  return value.toLowerCase()
}

function bucketIndex(instant: Date, boundaries: Date[]): number {
  const value = instant.getTime()
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    if (value >= boundaries[index].getTime() && value < boundaries[index + 1].getTime()) return index
  }
  return -1
}

function presentSession(session: LockedStudySession | {
  id: string
  userId: string
  deckId: string | null
  mode: 'FLASHCARD' | 'QUIZ' | 'REVIEW' | 'WRITING'
  startedAt: Date
  endedAt: Date | null
  durationSeconds: number | null
  completedItems: number
}): StudySessionDto {
  return {
    id: session.id,
    userId: session.userId,
    deckId: session.deckId,
    mode: session.mode,
    startedAt: session.startedAt.toISOString(),
    endedAt: session.endedAt?.toISOString() ?? null,
    durationSeconds: session.durationSeconds,
    completedItems: session.completedItems,
  }
}

function presentDueReview(record: DueReviewRecord) {
  const card = record.card
  return {
    deck: { id: card.deck.id, title: card.deck.title },
    card: {
      id: card.id,
      position: card.position,
      hanzi: card.hanzi,
      pinyin: card.pinyin,
      meaningVi: card.meaningVi,
      ...(card.exampleZh === null ? {} : { exampleZh: card.exampleZh }),
      ...(card.examplePinyin === null ? {} : { examplePinyin: card.examplePinyin }),
      ...(card.exampleVi === null ? {} : { exampleVi: card.exampleVi }),
    },
    dueAt: record.dueAt.toISOString(),
    intervalDays: record.intervalDays,
    easeFactor: record.easeFactor,
    repetitions: record.repetitions,
    lapses: record.lapses,
  }
}

function validateOwnedSession(session: LockedStudySession | null, userId: string): asserts session is LockedStudySession {
  if (!session || session.userId !== userId) sessionNotFound()
}

function isVisibleDeck(deck: { ownerId: string; visibility: 'PRIVATE' | 'PUBLIC' }, userId: string): boolean {
  return deck.ownerId === userId || deck.visibility === 'PUBLIC'
}

function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}

function validation(field: 'deckId'): never {
  throw new AppError(400, 'VALIDATION_FAILED', 'Request validation failed', [{ field }])
}
function authRequired(): never { throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required') }
function deckNotFound(): never { throw new AppError(404, 'DECK_NOT_FOUND', 'Deck not found') }
function cardNotFound(): never { throw new AppError(404, 'CARD_NOT_FOUND', 'Card not found') }
function sessionNotFound(): never { throw new AppError(404, 'STUDY_SESSION_NOT_FOUND', 'Study session not found') }
function sessionClosed(): never { throw new AppError(409, 'STUDY_SESSION_CLOSED', 'Study session is closed') }
function sessionModeMismatch(): never { throw new AppError(409, 'STUDY_SESSION_MODE_MISMATCH', 'Study session mode does not match') }
function sessionDeckMismatch(): never { throw new AppError(409, 'STUDY_SESSION_DECK_MISMATCH', 'Study session deck does not match') }
function idempotencyConflict(): never { throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was reused with a different request') }
