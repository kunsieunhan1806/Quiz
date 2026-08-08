import { FormatRegistry } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { describe, expect, it } from 'vitest'
import {
  ContentId,
  CourseAssessmentAnswerResponse,
  CourseAssessmentAttemptResponse,
  CourseAssessmentResultResponse,
  CourseCatalogResponse,
  CourseDetailResponse,
  CourseLessonResponse,
  CourseProgressResponse,
  EnrollCourseInput,
  SaveCourseAssessmentAnswerInput,
  SaveLessonStepInput,
  StartCourseAssessmentInput,
  lessonStatusForScore,
} from '../src/courses.js'

FormatRegistry.Set('uuid', (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
FormatRegistry.Set('date-time', (value) => /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)))

const attemptId = '00000000-0000-4000-8000-000000000001'
const optionId = '00000000-0000-4000-8000-000000000002'
const questionId = '00000000-0000-4000-8000-000000000003'
const instant = '2026-08-08T02:30:00.000Z'

const lessonResponse = {
  courseId: 'hsk1',
  courseVersion: 1,
  lesson: {
    id: 'hsk1-lesson-01',
    order: 1,
    titleZh: '你好',
    titleVi: 'Xin chào',
    description: 'A first HSK lesson.',
    deck: { id: '00000000-0000-4000-8000-000000000004', title: 'Lesson 1', description: 'Official Lesson 1 deck.', cards: [{ id: '00000000-0000-4000-8000-000000000005', hanzi: '你', pinyin: 'nǐ', meaningVi: 'bạn', exampleZh: '你好', examplePinyin: 'nǐ hǎo', exampleVi: 'Xin chào.' }] },
    steps: [{ id: 'hsk1-lesson-01-step-dialogue', type: 'DIALOGUE', title: 'Dialogue', lines: [{ speaker: 'A', hanzi: '你好', pinyin: 'nǐ hǎo', vietnamese: 'Xin chào' }], audio: [{ id: 'audio-1', url: '/course-media/hsk1/course/01-01.mp3' }] }],
    assessment: { questionCount: 4, kinds: ['LISTENING', 'READING', 'VOCABULARY', 'GRAMMAR'] },
  },
}

describe('course request contracts', () => {
  it('accepts only exact enrollment and assessment start bodies', () => {
    expect(Value.Check(EnrollCourseInput, {})).toBe(true)
    expect(Value.Check(EnrollCourseInput, { courseId: 'hsk1' })).toBe(false)
    expect(Value.Check(StartCourseAssessmentInput, {})).toBe(true)
    expect(Value.Check(StartCourseAssessmentInput, { score: 80 })).toBe(false)
  })

  it('accepts a bounded scalar lesson-step state and rejects answer material', () => {
    const input = { expectedRevision: 0, completed: true, score: 80, state: { tab: 'vocabulary', elapsed: 45, muted: false, note: null } }
    expect(Value.Check(SaveLessonStepInput, input)).toBe(true)
    expect(Value.Check(SaveLessonStepInput, { ...input, state: { ...input.state, ["x".repeat(81)]: 'too long' } })).toBe(false)
    expect(Value.Check(SaveLessonStepInput, { ...input, state: { nested: { private: true } } })).toBe(false)
    expect(Value.Check(SaveLessonStepInput, { ...input, correctOptionId: optionId })).toBe(false)
  })

  it('requires a UUID assessment selection and revision', () => {
    const input = { expectedRevision: 0, selectedOptionId: optionId }
    expect(Value.Check(SaveCourseAssessmentAnswerInput, input)).toBe(true)
    expect(Value.Check(SaveCourseAssessmentAnswerInput, { ...input, selectedOptionId: 'hsk1-option-a' })).toBe(false)
    expect(Value.Check(SaveCourseAssessmentAnswerInput, { ...input, expectedRevision: -1 })).toBe(false)
  })
})

describe('course public response contracts', () => {
  it('keeps content identifiers strict while UUID attempt data remains distinct', () => {
    expect(Value.Check(ContentId, 'hsk1-lesson-01')).toBe(true)
    expect(Value.Check(ContentId, 'A')).toBe(false)
    expect(Value.Check(ContentId, 'hsk1/lesson-01')).toBe(false)
    expect(Value.Check(ContentId, 'a'.repeat(81))).toBe(false)
  })

  it('accepts catalog, detail, and progress data without undeclared fields', () => {
    const catalog = { courses: [{ id: 'hsk1', version: 1, title: 'HSK 1', lessonCount: 1 }] }
    const detail = { courseId: 'hsk1', version: 1, title: 'HSK 1', lessons: [{ id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào', description: 'A first HSK lesson.' }], stages: [{ id: 'foundation', order: 1, titleVi: 'Nền tảng', lessons: [{ id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào', available: true }], }], checkpoints: [] }
    const progress = { courseId: 'hsk1', courseVersion: 1, enrollment: { id: attemptId, status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-01', currentStepId: 'hsk1-lesson-01-step-overview', startedAt: instant, completedAt: null }, lessons: [{ lessonId: 'hsk1-lesson-01', status: 'IN_PROGRESS', currentStepId: 'hsk1-lesson-01-step-overview', latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 0, startedAt: instant, completedAt: null, steps: [] }], checkpoints: [{ checkpointId: 'hsk1-checkpoint-01', state: 'NOT_STARTED', latestScore: null, bestScore: null, attemptCount: 0, latestSubmittedAttemptId: null, latestStartedAt: null, latestSubmittedAt: null }], serverNow: instant }
    const checkpointDetail = {
      ...detail,
      checkpoints: [{
        id: 'hsk1-checkpoint-01', order: 1, titleVi: 'Checkpoint 1',
        description: 'Lessons 1-5 checkpoint.', lessonIds: ['hsk1-lesson-01'],
        questionCount: 20, kinds: ['LISTENING', 'VOCABULARY', 'GRAMMAR', 'READING'],
      }],
    }
    expect(Value.Check(CourseCatalogResponse, catalog)).toBe(true)
    expect(Value.Check(CourseDetailResponse, detail)).toBe(true)
    expect(Value.Check(CourseDetailResponse, checkpointDetail)).toBe(true)
    expect(Value.Check(CourseDetailResponse, {
      ...checkpointDetail,
      checkpoints: [{ ...checkpointDetail.checkpoints[0], questions: [{ correctOptionId: optionId }] }],
    })).toBe(false)
    expect(Value.Check(CourseProgressResponse, progress)).toBe(true)
    expect(Value.Check(CourseProgressResponse, { ...progress, sourcePath: 'content/courses/hsk1' })).toBe(false)
    expect(Value.Check(CourseProgressResponse, {
      ...progress,
      checkpoints: [{ ...progress.checkpoints[0], questionSnapshot: [{ correctOptionId: optionId }] }],
    })).toBe(false)
  })

  it('accepts public lesson data and rejects answer leakage', () => {
    expect(Value.Check(CourseLessonResponse, lessonResponse)).toBe(true)
    expect(Value.Check(CourseLessonResponse, {
      ...lessonResponse,
      correctOptionId: optionId,
    })).toBe(false)
    expect(Value.Check(CourseLessonResponse, {
      ...lessonResponse,
      lesson: { ...lessonResponse.lesson, assessment: { ...lessonResponse.lesson.assessment, explanation: 'private' } },
    })).toBe(false)
  })

  it('exposes assessment questions and selected answers without feedback before submission', () => {
    const attempt = {
      attemptId,
      courseId: 'hsk1',
      courseVersion: 1,
      lessonId: 'hsk1-lesson-01',
      checkpointId: null,
      kind: 'LESSON',
      status: 'IN_PROGRESS',
      revision: 0,
      startedAt: instant,
      submittedAt: null,
      questions: [{ id: questionId, index: 0, kind: 'LISTENING', prompt: 'Choose.', audio: [{ id: 'workbook-04', url: '/course-media/hsk1/workbook/01-04.mp3' }], options: [{ id: optionId, text: '你' }, { id: '00000000-0000-4000-8000-000000000006', text: '好' }], selectedOptionId: null, revision: 0 }],
      serverNow: instant,
    }
    const answer = { attemptId, questionIndex: 0, selectedOptionId: optionId, revision: 1, answeredAt: instant, serverNow: instant }
    expect(Value.Check(CourseAssessmentAttemptResponse, attempt)).toBe(true)
    expect(Value.Check(CourseAssessmentAttemptResponse, { ...attempt, questions: [{ ...attempt.questions[0], audio: [{ id: 'outside', url: 'https://example.test/listening.mp3' }] }] })).toBe(false)
    expect(Value.Check(CourseAssessmentAttemptResponse, { ...attempt, correctOptionId: optionId })).toBe(false)
    expect(Value.Check(CourseAssessmentAttemptResponse, { ...attempt, questions: [{ ...attempt.questions[0], explanation: 'private' }] })).toBe(false)
    expect(Value.Check(CourseAssessmentAnswerResponse, answer)).toBe(true)
  })

  it('accepts checkpoint attempts with per-question lesson provenance but no private answer material', () => {
    const attempt = {
      attemptId, courseId: 'hsk1', courseVersion: 1, lessonId: null,
      checkpointId: 'hsk1-checkpoint-01', kind: 'CHECKPOINT', status: 'IN_PROGRESS', revision: 0,
      startedAt: instant, submittedAt: null,
      questions: [{ id: questionId, index: 0, lessonId: 'hsk1-lesson-01', kind: 'READING', prompt: 'Choose.', audio: [], options: [{ id: optionId, text: 'A' }, { id: '00000000-0000-4000-8000-000000000006', text: 'B' }], selectedOptionId: null, revision: 0 }],
      serverNow: instant,
    }
    expect(Value.Check(CourseAssessmentAttemptResponse, attempt)).toBe(true)
    expect(Value.Check(CourseAssessmentAttemptResponse, { ...attempt, questions: [{ ...attempt.questions[0], explanation: 'private' }] })).toBe(false)
  })

  it.each([
    ['LESSON', null, null],
    ['LESSON', 'hsk1-lesson-01', 'hsk1-checkpoint-01'],
    ['LESSON', null, 'hsk1-checkpoint-01'],
    ['CHECKPOINT', null, null],
    ['CHECKPOINT', 'hsk1-lesson-01', 'hsk1-checkpoint-01'],
    ['CHECKPOINT', 'hsk1-lesson-01', null],
  ] as const)('rejects a %s attempt with mismatched targets', (kind, lessonId, checkpointId) => {
    const attempt = {
      attemptId, courseId: 'hsk1', courseVersion: 1, lessonId, checkpointId, kind,
      status: 'IN_PROGRESS', revision: 0, startedAt: instant, submittedAt: null,
      questions: [{ id: questionId, index: 0, kind: 'READING', prompt: 'Choose.', audio: [], options: [{ id: optionId, text: 'A' }, { id: '00000000-0000-4000-8000-000000000006', text: 'B' }], selectedOptionId: null, revision: 0 }],
      serverNow: instant,
    }

    expect(Value.Check(CourseAssessmentAttemptResponse, attempt)).toBe(false)
  })

  it('reveals answer feedback only in the submitted assessment result', () => {
    const result = {
      attemptId,
      status: 'SUBMITTED',
      score: 80,
      lessonStatus: 'MASTERED',
      submittedAt: instant,
      questions: [{ id: questionId, index: 0, kind: 'VOCABULARY', prompt: 'Choose.', audio: [], options: [{ id: optionId, text: '你' }, { id: '00000000-0000-4000-8000-000000000006', text: '好' }], selectedOptionId: optionId, revision: 1, correctOptionId: optionId, explanation: 'Correct.', isCorrect: true }],
      serverNow: instant,
    }
    expect(Value.Check(CourseAssessmentResultResponse, result)).toBe(true)
    expect(Value.Check(CourseAssessmentResultResponse, { ...result, questions: [{ ...result.questions[0], sourceCardId: 'hsk1-card-01' }] })).toBe(false)
  })

  it.each([
    [69, 'NEEDS_REVIEW'],
    [70, 'COMPLETED'],
    [79, 'COMPLETED'],
    [80, 'MASTERED'],
  ] as const)('accepts the submitted result outcome %i → %s', (score, lessonStatus) => {
    const result = {
      attemptId,
      status: 'SUBMITTED',
      score,
      lessonStatus,
      submittedAt: instant,
      questions: [{ id: questionId, index: 0, kind: 'VOCABULARY', prompt: 'Choose.', audio: [], options: [{ id: optionId, text: '你' }, { id: '00000000-0000-4000-8000-000000000006', text: '好' }], selectedOptionId: optionId, revision: 1, correctOptionId: optionId, explanation: 'Correct.', isCorrect: true }],
      serverNow: instant,
    }
    expect(Value.Check(CourseAssessmentResultResponse, result)).toBe(true)
  })

  it.each([
    [69, 'COMPLETED'],
    [70, 'NEEDS_REVIEW'],
    [79, 'MASTERED'],
    [80, 'COMPLETED'],
    [80, 'IN_PROGRESS'],
    [80, 'NOT_STARTED'],
  ] as const)('rejects score %i with inconsistent result status %s', (score, lessonStatus) => {
    const result = {
      attemptId,
      status: 'SUBMITTED',
      score,
      lessonStatus,
      submittedAt: instant,
      questions: [{ id: questionId, index: 0, kind: 'VOCABULARY', prompt: 'Choose.', audio: [], options: [{ id: optionId, text: '你' }, { id: '00000000-0000-4000-8000-000000000006', text: '好' }], selectedOptionId: optionId, revision: 1, correctOptionId: optionId, explanation: 'Correct.', isCorrect: true }],
      serverNow: instant,
    }
    expect(Value.Check(CourseAssessmentResultResponse, result)).toBe(false)
  })
})

describe('lesson score mapping', () => {
  it.each([
    [69, 'NEEDS_REVIEW'],
    [70, 'COMPLETED'],
    [79, 'COMPLETED'],
    [80, 'MASTERED'],
  ] as const)('maps score %i to %s', (score, status) => {
    expect(lessonStatusForScore(score)).toBe(status)
  })
})
