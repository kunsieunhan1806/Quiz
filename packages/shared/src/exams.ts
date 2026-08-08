import { type Static, Type } from '@sinclair/typebox'
import { HskLevel } from './decks.js'
import { Instant, Uuid } from './study.js'

export const ExamSection = Type.Union([
  Type.Literal('LISTENING'),
  Type.Literal('READING'),
])

export const ExamQuestionKind = Type.Union([
  Type.Literal('LISTENING_WORD'),
  Type.Literal('LISTENING_SENTENCE'),
  Type.Literal('READING_MEANING'),
  Type.Literal('READING_HANZI'),
  Type.Literal('READING_PINYIN'),
])

export const ExamQuestionOption = Type.Object({
  id: Uuid,
  text: Type.String({ minLength: 1 }),
}, { additionalProperties: false })

export const ExamQuestionPublic = Type.Object({
  id: Uuid,
  index: Type.Integer({ minimum: 0, maximum: 19 }),
  section: ExamSection,
  kind: ExamQuestionKind,
  promptVi: Type.String({ minLength: 1 }),
  options: Type.Array(ExamQuestionOption, { minItems: 4, maxItems: 4 }),
  selectedOptionId: Type.Union([Uuid, Type.Null()]),
  revision: Type.Integer({ minimum: 0 }),
  playCount: Type.Integer({ minimum: 0, maximum: 2 }),
}, { additionalProperties: false })

export const ExamStatus = Type.Union([
  Type.Literal('IN_PROGRESS'),
  Type.Literal('SUBMITTED'),
  Type.Literal('EXPIRED'),
])

export const StartExamInput = Type.Object({
  hskLevel: HskLevel,
  questionCount: Type.Union([Type.Literal(10), Type.Literal(20)]),
}, { additionalProperties: false })

export const ExamAttemptResponse = Type.Object({
  attemptId: Uuid,
  hskLevel: HskLevel,
  questionCount: Type.Union([Type.Literal(10), Type.Literal(20)]),
  status: ExamStatus,
  effectiveStatus: ExamStatus,
  startedAt: Instant,
  expiresAt: Instant,
  finalizedAt: Type.Union([Instant, Type.Null()]),
  finalizationRequired: Type.Boolean(),
  questions: Type.Array(ExamQuestionPublic, { minItems: 10, maxItems: 20 }),
  serverNow: Instant,
}, { additionalProperties: false })

export const SaveExamAnswerInput = Type.Object({
  selectedOptionId: Uuid,
  revision: Type.Integer({ minimum: 1 }),
}, { additionalProperties: false })

export const ExamAnswerResponse = Type.Object({
  attemptId: Uuid,
  questionIndex: Type.Integer({ minimum: 0, maximum: 19 }),
  selectedOptionId: Uuid,
  revision: Type.Integer({ minimum: 1 }),
  answeredAt: Instant,
  serverNow: Instant,
}, { additionalProperties: false })

export const ExamPlayResponse = Type.Object({
  speechText: Type.String({ minLength: 1 }),
  playCount: Type.Integer({ minimum: 1, maximum: 2 }),
  remainingPlays: Type.Integer({ minimum: 0, maximum: 1 }),
  serverNow: Instant,
}, { additionalProperties: false })

export const ExamResultQuestion = Type.Object({
  id: Uuid,
  index: Type.Integer({ minimum: 0, maximum: 19 }),
  section: ExamSection,
  kind: ExamQuestionKind,
  promptVi: Type.String({ minLength: 1 }),
  options: Type.Array(ExamQuestionOption, { minItems: 4, maxItems: 4 }),
  selectedOptionId: Type.Union([Uuid, Type.Null()]),
  revision: Type.Integer({ minimum: 0 }),
  playCount: Type.Integer({ minimum: 0, maximum: 2 }),
  speechText: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  correctOptionId: Uuid,
  explanation: Type.String({ minLength: 1 }),
  isCorrect: Type.Boolean(),
}, { additionalProperties: false })

export const ExamResultResponse = Type.Object({
  attemptId: Uuid,
  status: Type.Union([Type.Literal('SUBMITTED'), Type.Literal('EXPIRED')]),
  finalizedAt: Instant,
  totalScore: Type.Integer({ minimum: 0, maximum: 100 }),
  listeningScore: Type.Integer({ minimum: 0, maximum: 100 }),
  readingScore: Type.Integer({ minimum: 0, maximum: 100 }),
  questions: Type.Array(ExamResultQuestion, { minItems: 10, maxItems: 20 }),
  serverNow: Instant,
}, { additionalProperties: false })

export type ExamSection = Static<typeof ExamSection>
export type ExamQuestionKind = Static<typeof ExamQuestionKind>
export type ExamQuestionOption = Static<typeof ExamQuestionOption>
export type ExamQuestionPublic = Static<typeof ExamQuestionPublic>
export type ExamStatus = Static<typeof ExamStatus>
export type StartExamInput = Static<typeof StartExamInput>
export type ExamAttemptResponse = Static<typeof ExamAttemptResponse>
export type SaveExamAnswerInput = Static<typeof SaveExamAnswerInput>
export type ExamAnswerResponse = Static<typeof ExamAnswerResponse>
export type ExamPlayResponse = Static<typeof ExamPlayResponse>
export type ExamResultQuestion = Static<typeof ExamResultQuestion>
export type ExamResultResponse = Static<typeof ExamResultResponse>
