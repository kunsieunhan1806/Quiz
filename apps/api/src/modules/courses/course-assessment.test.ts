import { describe, expect, it } from 'vitest'
import { assessmentPrivacyFindings, buildAssessmentSnapshot, lessonStatusForAssessmentScore, presentAssessmentAttempt, privacyAudit } from './course-assessment.js'

const lesson = {
  id: 'hsk1-lesson-01',
  assessment: {
    questions: [{
      id: 'hsk1-question-01', kind: 'GRAMMAR' as const, prompt: 'Choose the greeting.',
      options: [{ id: 'hsk1-option-a', text: 'Hello' }, { id: 'hsk1-option-b', text: 'Goodbye' }],
      correctOptionId: 'hsk1-option-a', explanation: 'Hello is correct.', sourceCardId: '10000000-0000-4000-8201-000000000001',
    }],
  },
}

const listeningLesson = {
  id: 'hsk1-lesson-01',
  assessment: {
    questions: [{
      id: 'hsk1-question-listening', kind: 'LISTENING' as const, prompt: 'Listen and choose.', audioAssetIds: ['workbook-04'],
      options: [{ id: 'hsk1-option-a', text: 'Hello' }, { id: 'hsk1-option-b', text: 'Goodbye' }],
      correctOptionId: 'hsk1-option-a', explanation: 'Hello is correct.', sourceCardId: null,
    }],
  },
}

describe('course assessments', () => {
  it('derives repeatable UUID snapshots and removes private answer material before submission', () => {
    const first = buildAssessmentSnapshot('10000000-0000-4000-8000-000000000001', lesson)
    const second = buildAssessmentSnapshot('10000000-0000-4000-8000-000000000001', lesson)
    const other = buildAssessmentSnapshot('20000000-0000-4000-8000-000000000001', lesson)

    expect(first).toEqual(second)
    expect(first[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(first[0].id).not.toBe(other[0].id)

    const response = presentAssessmentAttempt({
      id: '10000000-0000-4000-8000-000000000001', courseId: 'hsk1', courseVersion: 1, lessonVersion: 1,
      lessonId: 'hsk1-lesson-01', checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision: 0,
      startedAt: new Date('2026-08-08T00:00:00.000Z'), submittedAt: null, questionSnapshot: first,
      answers: [],
    }, new Date('2026-08-08T00:00:00.000Z'))
    expect(privacyAudit(response)).toEqual([])
  })

  it('detects a source deck value hidden behind an innocuous public key', () => {
    const snapshot = buildAssessmentSnapshot('10000000-0000-4000-8000-000000000001', {
      ...lesson,
      deck: { id: '10000000-0000-4000-8101-000000000001' },
    })

    expect(assessmentPrivacyFindings({ label: snapshot[0].sourceDeckId }, snapshot)).toEqual(['$.label'])
    expect(privacyAudit({ sourceDeckId: 'safe-looking' })).toEqual(['$.sourceDeckId'])
  })

  it('publishes only same-origin listening audio resolved from the private snapshot', () => {
    const snapshot = (buildAssessmentSnapshot as unknown as (
      attemptId: string,
      lesson: typeof listeningLesson,
      audio: Array<{ id: string; runtimePath: string }>,
    ) => ReturnType<typeof buildAssessmentSnapshot>)(
      '10000000-0000-4000-8000-000000000001',
      listeningLesson,
      [{ id: 'workbook-04', runtimePath: 'course-media/hsk1/workbook/01-04.mp3' }],
    )
    const response = presentAssessmentAttempt({
      id: '10000000-0000-4000-8000-000000000001', courseId: 'hsk1', courseVersion: 1, lessonVersion: 1,
      lessonId: 'hsk1-lesson-01', checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision: 0,
      startedAt: new Date('2026-08-08T00:00:00.000Z'), submittedAt: null, questionSnapshot: snapshot,
      answers: [],
    }, new Date('2026-08-08T00:00:00.000Z'))

    expect(response.questions[0]?.audio).toEqual([{ id: 'workbook-04', url: '/course-media/hsk1/workbook/01-04.mp3' }])
    expect(privacyAudit(response)).toEqual([])
  })

  it('does not preserve a private correct-first source position across a server-issued assessment', () => {
    const correctFirstLesson = {
      id: 'hsk1-lesson-order-privacy',
      assessment: {
        questions: Array.from({ length: 20 }, (_, index) => ({
          id: `hsk1-order-question-${String(index + 1).padStart(2, '0')}`,
          kind: 'READING' as const,
          prompt: `Question ${index + 1}`,
          options: [
            { id: `hsk1-order-${index}-correct`, text: 'Correct source option' },
            { id: `hsk1-order-${index}-distractor-a`, text: 'Distractor A' },
            { id: `hsk1-order-${index}-distractor-b`, text: 'Distractor B' },
            { id: `hsk1-order-${index}-distractor-c`, text: 'Distractor C' },
          ],
          correctOptionId: `hsk1-order-${index}-correct`,
          explanation: 'Private feedback',
          sourceCardId: null,
        })),
      },
    }

    const snapshot = buildAssessmentSnapshot('30000000-0000-4000-8000-000000000001', correctFirstLesson)

    expect(snapshot.some((question) => question.options[0]?.id !== question.correctOptionId)).toBe(true)
    expect(snapshot.every((question) => question.options.filter((option) => option.id === question.correctOptionId).length === 1)).toBe(true)
  })

  it.each([
    [69, 'NEEDS_REVIEW'],
    [70, 'COMPLETED'],
    [79, 'COMPLETED'],
    [80, 'MASTERED'],
  ] as const)('maps %i to %s', (score, status) => {
    expect(lessonStatusForAssessmentScore(score)).toBe(status)
  })
})
