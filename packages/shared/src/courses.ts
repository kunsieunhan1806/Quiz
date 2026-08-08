import { type Static, Type } from '@sinclair/typebox'
import { Instant, Uuid } from './study.js'

export const ContentId = Type.String({
  minLength: 2,
  maxLength: 80,
  pattern: '^[a-z0-9][a-z0-9-]{1,79}$',
})

export const JsonScalar = Type.Union([
  Type.Null(),
  Type.Boolean(),
  Type.Number(),
  Type.String({ maxLength: 2_000 }),
])

const JsonState = Type.Record(Type.String({ maxLength: 80, pattern: '^.{1,80}$' }), JsonScalar, {
  additionalProperties: false,
  maxProperties: 50,
})

export const LessonProgressStatus = Type.Union([
  Type.Literal('NOT_STARTED'),
  Type.Literal('IN_PROGRESS'),
  Type.Literal('NEEDS_REVIEW'),
  Type.Literal('COMPLETED'),
  Type.Literal('MASTERED'),
])

export const CourseEnrollmentStatus = Type.Union([
  Type.Literal('NOT_STARTED'),
  Type.Literal('IN_PROGRESS'),
  Type.Literal('COMPLETED'),
])

export const CourseAssessmentKind = Type.Union([
  Type.Literal('LESSON'),
  Type.Literal('CHECKPOINT'),
])

export const CourseAssessmentStatus = Type.Union([
  Type.Literal('IN_PROGRESS'),
  Type.Literal('SUBMITTED'),
])

export const CourseAssessmentQuestionKind = Type.Union([
  Type.Literal('LISTENING'),
  Type.Literal('READING'),
  Type.Literal('VOCABULARY'),
  Type.Literal('GRAMMAR'),
])

const CourseCard = Type.Object({
  id: Uuid,
  hanzi: Type.String({ minLength: 1, maxLength: 30 }),
  pinyin: Type.String({ minLength: 1, maxLength: 100 }),
  meaningVi: Type.String({ minLength: 1, maxLength: 200 }),
  exampleZh: Type.String({ minLength: 1, maxLength: 300 }),
  examplePinyin: Type.String({ minLength: 1, maxLength: 300 }),
  exampleVi: Type.String({ minLength: 1, maxLength: 300 }),
}, { additionalProperties: false })

const CourseDeck = Type.Object({
  id: Uuid,
  title: Type.String({ minLength: 1, maxLength: 120 }),
  description: Type.String({ minLength: 1, maxLength: 1_000 }),
  cards: Type.Array(CourseCard, { maxItems: 500 }),
}, { additionalProperties: false })

const CourseAudio = Type.Object({
  id: ContentId,
  url: Type.String({ minLength: 1, maxLength: 500, pattern: '^/course-media/[a-z0-9][a-z0-9/_-]*\\.mp3$' }),
}, { additionalProperties: false })
const Audio = Type.Array(CourseAudio, { maxItems: 20 })

const OverviewStep = Type.Object({
  id: ContentId,
  type: Type.Literal('OVERVIEW'),
  title: Type.String({ minLength: 1, maxLength: 300 }),
  body: Type.String({ minLength: 1, maxLength: 10_000 }),
  audio: Audio,
}, { additionalProperties: false })

const VocabularyStep = Type.Object({
  id: ContentId,
  type: Type.Literal('VOCABULARY'),
  title: Type.String({ minLength: 1, maxLength: 300 }),
  cardIds: Type.Array(Uuid, { minItems: 1, maxItems: 500 }),
  audio: Audio,
}, { additionalProperties: false })

const DialogueLine = Type.Object({
  speaker: Type.String({ minLength: 1, maxLength: 80 }),
  hanzi: Type.String({ minLength: 1, maxLength: 1_000 }),
  pinyin: Type.String({ minLength: 1, maxLength: 1_000 }),
  vietnamese: Type.String({ minLength: 1, maxLength: 1_000 }),
}, { additionalProperties: false })

const DialogueStep = Type.Object({
  id: ContentId,
  type: Type.Literal('DIALOGUE'),
  title: Type.String({ minLength: 1, maxLength: 300 }),
  lines: Type.Array(DialogueLine, { minItems: 1, maxItems: 100 }),
  audio: Audio,
}, { additionalProperties: false })

const GrammarStep = Type.Object({
  id: ContentId,
  type: Type.Literal('GRAMMAR'),
  title: Type.String({ minLength: 1, maxLength: 300 }),
  explanation: Type.String({ minLength: 1, maxLength: 10_000 }),
  audio: Audio,
}, { additionalProperties: false })

const PronunciationWritingStep = Type.Object({
  id: ContentId,
  type: Type.Literal('PRONUNCIATION_WRITING'),
  title: Type.String({ minLength: 1, maxLength: 300 }),
  prompts: Type.Array(Type.String({ minLength: 1, maxLength: 1_000 }), { minItems: 1, maxItems: 50 }),
  writingTargets: Type.Array(Type.String({ minLength: 1, maxLength: 4 }), { minItems: 1, maxItems: 50 }),
  audio: Audio,
}, { additionalProperties: false })

const AssessmentStep = Type.Object({
  id: ContentId,
  type: Type.Literal('ASSESSMENT'),
  title: Type.String({ minLength: 1, maxLength: 300 }),
  audio: Audio,
}, { additionalProperties: false })

export const CourseLessonStep = Type.Union([
  OverviewStep,
  VocabularyStep,
  DialogueStep,
  GrammarStep,
  PronunciationWritingStep,
  AssessmentStep,
])

const CourseLessonSummary = Type.Object({
  id: ContentId,
  order: Type.Integer({ minimum: 1 }),
  titleZh: Type.String({ minLength: 1, maxLength: 300 }),
  titleVi: Type.String({ minLength: 1, maxLength: 300 }),
  description: Type.String({ minLength: 1, maxLength: 2_000 }),
}, { additionalProperties: false })

const CourseAssessmentSummary = Type.Object({
  questionCount: Type.Integer({ minimum: 1, maximum: 50 }),
  kinds: Type.Array(CourseAssessmentQuestionKind, { minItems: 1, maxItems: 50 }),
}, { additionalProperties: false })

const CourseCheckpointSummary = Type.Object({
  id: ContentId,
  order: Type.Integer({ minimum: 1 }),
  titleVi: Type.String({ minLength: 1, maxLength: 300 }),
  description: Type.String({ minLength: 1, maxLength: 2_000 }),
  lessonIds: Type.Array(ContentId, { minItems: 1, maxItems: 50, uniqueItems: true }),
  questionCount: Type.Integer({ minimum: 1, maximum: 50 }),
  kinds: Type.Array(CourseAssessmentQuestionKind, { minItems: 1, maxItems: 4, uniqueItems: true }),
}, { additionalProperties: false })

const CourseRoadmapLesson = Type.Object({
  id: ContentId,
  order: Type.Integer({ minimum: 1 }),
  titleZh: Type.String({ minLength: 1, maxLength: 300 }),
  titleVi: Type.String({ minLength: 1, maxLength: 300 }),
  available: Type.Boolean(),
}, { additionalProperties: false })

const CourseRoadmapStage = Type.Object({
  id: ContentId,
  order: Type.Integer({ minimum: 1 }),
  titleVi: Type.String({ minLength: 1, maxLength: 300 }),
  lessons: Type.Array(CourseRoadmapLesson, { minItems: 1, maxItems: 500 }),
}, { additionalProperties: false })

const CourseLesson = Type.Object({
  ...CourseLessonSummary.properties,
  deck: CourseDeck,
  steps: Type.Array(CourseLessonStep, { minItems: 1, maxItems: 100 }),
  assessment: CourseAssessmentSummary,
}, { additionalProperties: false })

export const CourseCatalogResponse = Type.Object({
  courses: Type.Array(Type.Object({
    id: ContentId,
    version: Type.Integer({ minimum: 1 }),
    title: Type.String({ minLength: 1, maxLength: 300 }),
    lessonCount: Type.Integer({ minimum: 0, maximum: 500 }),
  }, { additionalProperties: false }), { maxItems: 100 }),
}, { additionalProperties: false })

export const CourseDetailResponse = Type.Object({
  courseId: ContentId,
  version: Type.Integer({ minimum: 1 }),
  title: Type.String({ minLength: 1, maxLength: 300 }),
  lessons: Type.Array(CourseLessonSummary, { maxItems: 500 }),
  stages: Type.Array(CourseRoadmapStage, { minItems: 1, maxItems: 100 }),
  checkpoints: Type.Array(CourseCheckpointSummary, { maxItems: 100 }),
}, { additionalProperties: false })

export const CourseLessonResponse = Type.Object({
  courseId: ContentId,
  courseVersion: Type.Integer({ minimum: 1 }),
  lesson: CourseLesson,
}, { additionalProperties: false })

export const EnrollCourseInput = Type.Object({}, { additionalProperties: false })

export const SaveLessonStepInput = Type.Object({
  expectedRevision: Type.Integer({ minimum: 0 }),
  completed: Type.Boolean(),
  score: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
  state: JsonState,
}, { additionalProperties: false })

export const StartCourseAssessmentInput = Type.Object({}, { additionalProperties: false })

export const SaveCourseAssessmentAnswerInput = Type.Object({
  expectedRevision: Type.Integer({ minimum: 0 }),
  selectedOptionId: Uuid,
}, { additionalProperties: false })

const CourseEnrollment = Type.Object({
  id: Uuid,
  status: CourseEnrollmentStatus,
  currentLessonId: Type.Union([ContentId, Type.Null()]),
  currentStepId: Type.Union([ContentId, Type.Null()]),
  startedAt: Instant,
  completedAt: Type.Union([Instant, Type.Null()]),
}, { additionalProperties: false })

const CourseStepProgress = Type.Object({
  stepId: ContentId,
  completed: Type.Boolean(),
  score: Type.Union([Type.Integer({ minimum: 0, maximum: 100 }), Type.Null()]),
  state: JsonState,
  startedAt: Instant,
  completedAt: Type.Union([Instant, Type.Null()]),
}, { additionalProperties: false })

const CourseLessonProgress = Type.Object({
  lessonId: ContentId,
  status: LessonProgressStatus,
  currentStepId: ContentId,
  latestScore: Type.Union([Type.Integer({ minimum: 0, maximum: 100 }), Type.Null()]),
  bestScore: Type.Union([Type.Integer({ minimum: 0, maximum: 100 }), Type.Null()]),
  attemptCount: Type.Integer({ minimum: 0 }),
  studySeconds: Type.Integer({ minimum: 0 }),
  revision: Type.Integer({ minimum: 0 }),
  startedAt: Instant,
  completedAt: Type.Union([Instant, Type.Null()]),
  steps: Type.Array(CourseStepProgress, { maxItems: 100 }),
}, { additionalProperties: false })

const CourseCheckpointProgress = Type.Object({
  checkpointId: ContentId,
  state: LessonProgressStatus,
  latestScore: Type.Union([Type.Integer({ minimum: 0, maximum: 100 }), Type.Null()]),
  bestScore: Type.Union([Type.Integer({ minimum: 0, maximum: 100 }), Type.Null()]),
  attemptCount: Type.Integer({ minimum: 0 }),
  latestSubmittedAttemptId: Type.Union([Uuid, Type.Null()]),
  latestStartedAt: Type.Union([Instant, Type.Null()]),
  latestSubmittedAt: Type.Union([Instant, Type.Null()]),
}, { additionalProperties: false })

export const CourseProgressResponse = Type.Object({
  courseId: ContentId,
  courseVersion: Type.Integer({ minimum: 1 }),
  enrollment: CourseEnrollment,
  lessons: Type.Array(CourseLessonProgress, { maxItems: 500 }),
  checkpoints: Type.Array(CourseCheckpointProgress, { maxItems: 100 }),
  serverNow: Instant,
}, { additionalProperties: false })

const CourseAssessmentOption = Type.Object({
  id: Uuid,
  text: Type.String({ minLength: 1, maxLength: 2_000 }),
}, { additionalProperties: false })

const CourseAssessmentQuestionPublic = Type.Object({
  id: Uuid,
  index: Type.Integer({ minimum: 0, maximum: 49 }),
  lessonId: Type.Optional(ContentId),
  kind: CourseAssessmentQuestionKind,
  prompt: Type.String({ minLength: 1, maxLength: 4_000 }),
  audio: Audio,
  options: Type.Array(CourseAssessmentOption, { minItems: 2, maxItems: 4 }),
  selectedOptionId: Type.Union([Uuid, Type.Null()]),
  revision: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false })

const courseAssessmentAttemptProperties = {
  attemptId: Uuid,
  courseId: ContentId,
  courseVersion: Type.Integer({ minimum: 1 }),
  status: CourseAssessmentStatus,
  revision: Type.Integer({ minimum: 0 }),
  startedAt: Instant,
  submittedAt: Type.Union([Instant, Type.Null()]),
  questions: Type.Array(CourseAssessmentQuestionPublic, { minItems: 1, maxItems: 50 }),
  serverNow: Instant,
} as const

export const CourseAssessmentAttemptResponse = Type.Union([
  Type.Object({
    ...courseAssessmentAttemptProperties,
    lessonId: ContentId,
    checkpointId: Type.Null(),
    kind: Type.Literal('LESSON'),
  }, { additionalProperties: false }),
  Type.Object({
    ...courseAssessmentAttemptProperties,
    lessonId: Type.Null(),
    checkpointId: ContentId,
    kind: Type.Literal('CHECKPOINT'),
  }, { additionalProperties: false }),
])

export const CourseAssessmentAnswerResponse = Type.Object({
  attemptId: Uuid,
  questionIndex: Type.Integer({ minimum: 0, maximum: 49 }),
  selectedOptionId: Uuid,
  revision: Type.Integer({ minimum: 1 }),
  answeredAt: Instant,
  serverNow: Instant,
}, { additionalProperties: false })

const CourseAssessmentResultQuestion = Type.Object({
  ...CourseAssessmentQuestionPublic.properties,
  correctOptionId: Uuid,
  explanation: Type.String({ minLength: 1, maxLength: 4_000 }),
  isCorrect: Type.Boolean(),
}, { additionalProperties: false })

const courseAssessmentResultProperties = {
  attemptId: Uuid,
  status: Type.Literal('SUBMITTED'),
  submittedAt: Instant,
  questions: Type.Array(CourseAssessmentResultQuestion, { minItems: 1, maxItems: 50 }),
  serverNow: Instant,
} as const

export const CourseAssessmentResultResponse = Type.Union([
  Type.Object({
    ...courseAssessmentResultProperties,
    score: Type.Integer({ minimum: 0, maximum: 69 }),
    lessonStatus: Type.Literal('NEEDS_REVIEW'),
  }, { additionalProperties: false }),
  Type.Object({
    ...courseAssessmentResultProperties,
    score: Type.Integer({ minimum: 70, maximum: 79 }),
    lessonStatus: Type.Literal('COMPLETED'),
  }, { additionalProperties: false }),
  Type.Object({
    ...courseAssessmentResultProperties,
    score: Type.Integer({ minimum: 80, maximum: 100 }),
    lessonStatus: Type.Literal('MASTERED'),
  }, { additionalProperties: false }),
])

export function lessonStatusForScore(score: number): LessonProgressStatus {
  if (score < 70) return 'NEEDS_REVIEW'
  if (score < 80) return 'COMPLETED'
  return 'MASTERED'
}

export type ContentId = Static<typeof ContentId>
export type JsonScalar = Static<typeof JsonScalar>
export type LessonProgressStatus = Static<typeof LessonProgressStatus>
export type CourseEnrollmentStatus = Static<typeof CourseEnrollmentStatus>
export type CourseAssessmentKind = Static<typeof CourseAssessmentKind>
export type CourseAssessmentStatus = Static<typeof CourseAssessmentStatus>
export type CourseAssessmentQuestionKind = Static<typeof CourseAssessmentQuestionKind>
export type CourseLessonStep = Static<typeof CourseLessonStep>
export type CourseCatalogResponse = Static<typeof CourseCatalogResponse>
export type CourseDetailResponse = Static<typeof CourseDetailResponse>
export type CourseLessonResponse = Static<typeof CourseLessonResponse>
export type EnrollCourseInput = Static<typeof EnrollCourseInput>
export type SaveLessonStepInput = Static<typeof SaveLessonStepInput>
export type StartCourseAssessmentInput = Static<typeof StartCourseAssessmentInput>
export type SaveCourseAssessmentAnswerInput = Static<typeof SaveCourseAssessmentAnswerInput>
export type CourseProgressResponse = Static<typeof CourseProgressResponse>
export type CourseAssessmentAttemptResponse = Static<typeof CourseAssessmentAttemptResponse>
export type CourseAssessmentAnswerResponse = Static<typeof CourseAssessmentAnswerResponse>
export type CourseAssessmentResultResponse = Static<typeof CourseAssessmentResultResponse>
