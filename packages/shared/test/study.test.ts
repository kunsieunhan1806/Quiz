import { Value } from '@sinclair/typebox/value'
import { FormatRegistry } from '@sinclair/typebox'
import { describe, expect, it } from 'vitest'
import {
  AnswerDeckQuizInput,
  CompleteStudySessionInput,
  CreateDeckQuizInput,
  CreateDeckQuizResult,
  DashboardStats,
  DueReviewQuery,
  DueReviewResponse,
  IdempotencyHeaders,
  QuizAnswerResult,
  QuizQuestionPublic,
  QuizQuestionType,
  RateCardInput,
  RateCardResult,
  RecordFlashcardAttemptInput,
  StartStudySessionInput,
  StudyAttemptResult,
  StudySessionDto,
} from '../src/study.js'

FormatRegistry.Set('uuid', (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
FormatRegistry.Set('date-time', (value) => /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)))

const session = {
  id: '00000000-0000-4000-8000-000000000001',
  userId: '00000000-0000-4000-8000-000000000002',
  deckId: null,
  mode: 'REVIEW',
  startedAt: '2026-08-05T17:30:00.000Z',
  endedAt: null,
  durationSeconds: null,
  completedItems: 0,
}

describe('study request contracts', () => {
  it.each([
    [StartStudySessionInput, { mode: 'REVIEW', deckId: null }],
    [StartStudySessionInput, { mode: 'COURSE', deckId: null }],
    [CompleteStudySessionInput, { completedItems: 500 }],
    [RecordFlashcardAttemptInput, {
      sessionId: '00000000-0000-4000-8000-000000000001',
      deckId: '00000000-0000-4000-8000-000000000002',
      cardId: '00000000-0000-4000-8000-000000000003',
    }],
    [RateCardInput, { sessionId: '00000000-0000-4000-8000-000000000001', rating: 'GOOD' }],
    [DueReviewQuery, { limit: 100 }],
  ] as const)('accepts the documented shape and rejects undeclared properties', (schema, value) => {
    expect(Value.Check(schema, value)).toBe(true)
    expect(Value.Check(schema, { ...value, retryId: crypto.randomUUID() })).toBe(false)
  })

  it('enforces request bounds and rejects unsupported modes and ratings', () => {
    expect(Value.Check(CompleteStudySessionInput, { completedItems: 501 })).toBe(false)
    expect(Value.Check(DueReviewQuery, { limit: 0 })).toBe(false)
    expect(Value.Check(StartStudySessionInput, { mode: 'EXAM' })).toBe(false)
    expect(Value.Check(RateCardInput, { sessionId: crypto.randomUUID(), rating: 'SKIP' })).toBe(false)
  })

  it('requires a UUID idempotency header while permitting unrelated HTTP headers', () => {
    expect(Value.Check(IdempotencyHeaders, {
      'idempotency-key': '00000000-0000-4000-8000-000000000001',
      authorization: 'Bearer token',
    })).toBe(true)
    expect(Value.Check(IdempotencyHeaders, {})).toBe(false)
    expect(Value.Check(IdempotencyHeaders, { 'idempotency-key': 'not-a-uuid' })).toBe(false)
  })

  it('accepts only bounded exact quiz issuance and answer bodies', () => {
    const issuance = {
      deckId: '00000000-0000-4000-8000-000000000001',
      sessionId: '00000000-0000-4000-8000-000000000002',
      questionCount: 10,
    }
    const answer = {
      sessionId: issuance.sessionId,
      questionToken: 'A'.repeat(43),
      selectedOptionId: '00000000-0000-4000-8000-000000000003',
    }

    expect(Value.Check(CreateDeckQuizInput, issuance)).toBe(true)
    expect(Value.Check(CreateDeckQuizInput, { ...issuance, questionCount: 0 })).toBe(false)
    expect(Value.Check(CreateDeckQuizInput, { ...issuance, questionCount: 51 })).toBe(false)
    expect(Value.Check(CreateDeckQuizInput, { ...issuance, answer: 'leak' })).toBe(false)
    expect(Value.Check(AnswerDeckQuizInput, answer)).toBe(true)
    expect(Value.Check(AnswerDeckQuizInput, { ...answer, questionToken: 'A'.repeat(42) })).toBe(false)
    expect(Value.Check(AnswerDeckQuizInput, { ...answer, questionToken: `${'A'.repeat(42)}+` })).toBe(false)
    expect(Value.Check(AnswerDeckQuizInput, { ...answer, correctOptionId: answer.selectedOptionId })).toBe(false)
  })
})

describe('study response contracts', () => {
  it('serializes only the exact session and attempt fields', () => {
    expect(Value.Check(StudySessionDto, session)).toBe(true)
    expect(Value.Check(StudySessionDto, { ...session, secret: 'hidden' })).toBe(false)
    expect(Value.Check(StudyAttemptResult, {
      attemptId: '00000000-0000-4000-8000-000000000003',
      answeredAt: '2026-08-05T17:30:00.000Z',
    })).toBe(true)
  })

  it('enforces exact rate and due response numeric bounds', () => {
    const rate = {
      attemptId: '00000000-0000-4000-8000-000000000003',
      answeredAt: '2026-08-05T17:30:00.000Z',
      cardId: '00000000-0000-4000-8000-000000000004',
      rating: 'GOOD',
      dueAt: '2026-08-06T17:30:00.000Z',
      intervalDays: 1,
      easeFactor: 2.5,
      repetitions: 1,
      lapses: 0,
    }
    expect(Value.Check(RateCardResult, rate)).toBe(true)
    expect(Value.Check(RateCardResult, { ...rate, intervalDays: -1 })).toBe(false)
    expect(Value.Check(DueReviewResponse, { serverNow: rate.answeredAt, items: [] })).toBe(true)
  })

  it('requires exactly seven ordered-capable integer dashboard points and bounded accuracy', () => {
    const stats = {
      asOf: '2026-08-05T17:30:00.000Z',
      dueCount: 0,
      currentStreak: 0,
      studiedMinutesLastSevenDays: 0,
      attemptsLastSevenDays: 0,
      accuracyPercent: null,
      sevenDaySeries: [
        '2026-07-31', '2026-08-01', '2026-08-02', '2026-08-03',
        '2026-08-04', '2026-08-05', '2026-08-06',
      ].map((date) => ({ date, studiedMinutes: 0, attempts: 0 })),
      recentDecks: [],
    }
    expect(Value.Check(DashboardStats, stats)).toBe(true)
    expect(Value.Check(DashboardStats, { ...stats, sevenDaySeries: stats.sevenDaySeries.slice(1) })).toBe(false)
    expect(Value.Check(DashboardStats, { ...stats, accuracyPercent: 101 })).toBe(false)
    expect(Value.Check(DashboardStats, {
      ...stats,
      sevenDaySeries: stats.sevenDaySeries.map((point, index) => index ? point : { ...point, studiedMinutes: 0.5 }),
    })).toBe(false)
  })

  it('keeps quiz issuance public while allowing the answer response to reveal feedback', () => {
    const question = {
      questionId: '00000000-0000-4000-8000-000000000001',
      questionToken: 'A'.repeat(43),
      type: 'HANZI_TO_MEANING',
      prompt: '“你” có nghĩa là gì?',
      options: [
        { id: '00000000-0000-4000-8000-000000000002', label: 'bạn' },
        { id: '00000000-0000-4000-8000-000000000003', label: 'tôi' },
      ],
    }
    const response = { questions: [question] }
    const answer = {
      attemptId: '00000000-0000-4000-8000-000000000004',
      answeredAt: '2026-08-05T17:30:00.000Z',
      questionId: question.questionId,
      isCorrect: true,
      correctOptionId: question.options[0].id,
      explanation: '“你” có nghĩa là “bạn”.',
    }

    expect(Value.Check(QuizQuestionType, 'HANZI_TO_MEANING')).toBe(true)
    expect(Value.Check(QuizQuestionType, 'LISTENING')).toBe(false)
    expect(Value.Check(QuizQuestionPublic, question)).toBe(true)
    expect(Value.Check(CreateDeckQuizResult, response)).toBe(true)
    expect(Value.Check(CreateDeckQuizResult, {
      questions: [{ ...question, correctOptionId: question.options[0].id }],
    })).toBe(false)
    expect(Value.Check(CreateDeckQuizResult, { questions: Array(51).fill(question) })).toBe(false)
    expect(Value.Check(QuizAnswerResult, answer)).toBe(true)
    expect(Value.Check(QuizAnswerResult, { ...answer, sourceCardId: crypto.randomUUID() })).toBe(false)
  })
})
