import { type Static, Type } from '@sinclair/typebox'
import { CardInput } from './decks.js'

export const StudyMode = Type.Union([
  Type.Literal('FLASHCARD'),
  Type.Literal('QUIZ'),
  Type.Literal('REVIEW'),
  Type.Literal('WRITING'),
])

export const ReviewRating = Type.Union([
  Type.Literal('AGAIN'),
  Type.Literal('HARD'),
  Type.Literal('GOOD'),
  Type.Literal('EASY'),
])

export const Uuid = Type.String({ format: 'uuid' })
export const Instant = Type.String({ format: 'date-time' })

export const StartStudySessionInput = Type.Object({
  mode: StudyMode,
  deckId: Type.Optional(Type.Union([Uuid, Type.Null()])),
}, { additionalProperties: false })

export const CompleteStudySessionInput = Type.Object({
  completedItems: Type.Integer({ minimum: 0, maximum: 500 }),
}, { additionalProperties: false })

export const RecordFlashcardAttemptInput = Type.Object({
  sessionId: Uuid,
  deckId: Uuid,
  cardId: Uuid,
}, { additionalProperties: false })

export const RateCardInput = Type.Object({
  sessionId: Uuid,
  rating: ReviewRating,
}, { additionalProperties: false })

export const DueReviewQuery = Type.Object({
  deckId: Type.Optional(Uuid),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
}, { additionalProperties: false })

export const IdempotencyHeaders = Type.Object({
  'idempotency-key': Uuid,
}, { additionalProperties: true })

export const StudySessionDto = Type.Object({
  id: Uuid,
  userId: Uuid,
  deckId: Type.Union([Uuid, Type.Null()]),
  mode: StudyMode,
  startedAt: Instant,
  endedAt: Type.Union([Instant, Type.Null()]),
  durationSeconds: Type.Union([Type.Integer({ minimum: 0, maximum: 7_200 }), Type.Null()]),
  completedItems: Type.Integer({ minimum: 0, maximum: 500 }),
}, { additionalProperties: false })

export const StudyAttemptResult = Type.Object({
  attemptId: Uuid,
  answeredAt: Instant,
}, { additionalProperties: false })

export const RateCardResult = Type.Object({
  ...StudyAttemptResult.properties,
  cardId: Uuid,
  rating: ReviewRating,
  dueAt: Instant,
  intervalDays: Type.Integer({ minimum: 0 }),
  easeFactor: Type.Number({ minimum: 1.3, maximum: 2.8 }),
  repetitions: Type.Integer({ minimum: 0 }),
  lapses: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false })

const DeckCardDto = Type.Object({
  id: Uuid,
  position: Type.Integer({ minimum: 1 }),
  ...CardInput.properties,
}, { additionalProperties: false })

export const DueReviewItem = Type.Object({
  deck: Type.Object({
    id: Uuid,
    title: Type.String(),
  }, { additionalProperties: false }),
  card: DeckCardDto,
  dueAt: Instant,
  intervalDays: Type.Integer({ minimum: 0 }),
  easeFactor: Type.Number({ minimum: 1.3, maximum: 2.8 }),
  repetitions: Type.Integer({ minimum: 0 }),
  lapses: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false })

export const DueReviewResponse = Type.Object({
  serverNow: Instant,
  items: Type.Array(DueReviewItem, { maxItems: 100 }),
}, { additionalProperties: false })

export const SevenDayPoint = Type.Object({
  date: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
  studiedMinutes: Type.Integer({ minimum: 0 }),
  attempts: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false })

const RecentDeck = Type.Object({
  id: Uuid,
  title: Type.String(),
  cardCount: Type.Integer({ minimum: 0 }),
  dueCount: Type.Integer({ minimum: 0 }),
  lastStudiedAt: Instant,
}, { additionalProperties: false })

export const DashboardStats = Type.Object({
  asOf: Instant,
  dueCount: Type.Integer({ minimum: 0 }),
  currentStreak: Type.Integer({ minimum: 0 }),
  studiedMinutesLastSevenDays: Type.Integer({ minimum: 0 }),
  attemptsLastSevenDays: Type.Integer({ minimum: 0 }),
  accuracyPercent: Type.Union([Type.Integer({ minimum: 0, maximum: 100 }), Type.Null()]),
  sevenDaySeries: Type.Array(SevenDayPoint, { minItems: 7, maxItems: 7 }),
  recentDecks: Type.Array(RecentDeck, { maxItems: 5 }),
}, { additionalProperties: false })

export type StudyMode = Static<typeof StudyMode>
export type ReviewRating = Static<typeof ReviewRating>
export type StartStudySessionInput = Static<typeof StartStudySessionInput>
export type CompleteStudySessionInput = Static<typeof CompleteStudySessionInput>
export type RecordFlashcardAttemptInput = Static<typeof RecordFlashcardAttemptInput>
export type RateCardInput = Static<typeof RateCardInput>
export type DueReviewQuery = Static<typeof DueReviewQuery>
export type IdempotencyHeaders = Static<typeof IdempotencyHeaders>
export type StudySessionDto = Static<typeof StudySessionDto>
export type StudyAttemptResult = Static<typeof StudyAttemptResult>
export type RateCardResult = Static<typeof RateCardResult>
export type DueReviewItem = Static<typeof DueReviewItem>
export type DueReviewResponse = Static<typeof DueReviewResponse>
export type SevenDayPoint = Static<typeof SevenDayPoint>
export type DashboardStats = Static<typeof DashboardStats>
