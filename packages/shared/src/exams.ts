import { type Static, Type } from '@sinclair/typebox'
import { Uuid } from './study.js'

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

export type ExamSection = Static<typeof ExamSection>
export type ExamQuestionKind = Static<typeof ExamQuestionKind>
export type ExamQuestionOption = Static<typeof ExamQuestionOption>
export type ExamQuestionPublic = Static<typeof ExamQuestionPublic>
