import { createHash, randomUUID } from 'node:crypto'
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
  it('issues random UUID snapshots that cannot be enumerated from public attempt and candidate source IDs', () => {
    const attemptId = '10000000-0000-4000-8000-000000000001'
    const first = buildAssessmentSnapshot(attemptId, lesson)
    const second = buildAssessmentSnapshot(attemptId, lesson)
    const candidateQuestionIds = new Set(lesson.assessment.questions.map((question) => (
      legacyCandidateUuid('course-assessment-question', attemptId, question.id)
    )))
    const candidateOptionIds = new Set(lesson.assessment.questions.flatMap((question) => (
      question.options.map((option) => legacyCandidateUuid('course-assessment-option', attemptId, question.id, option.id))
    )))

    expect(first).not.toEqual(second)
    expect(first[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(candidateQuestionIds.has(first[0].id)).toBe(false)
    expect(candidateOptionIds.has(first[0].correctOptionId)).toBe(false)
    expect(first[0].options.every((option) => !candidateOptionIds.has(option.id))).toBe(true)

    const response = presentAssessmentAttempt({
      id: '10000000-0000-4000-8000-000000000001', courseId: 'hsk1', courseVersion: 1, lessonVersion: 1,
      lessonId: 'hsk1-lesson-01', checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision: 0,
      startedAt: new Date('2026-08-08T00:00:00.000Z'), submittedAt: null, questionSnapshot: first,
      answers: [],
    }, new Date('2026-08-08T00:00:00.000Z'))
    expect(privacyAudit(response)).toEqual([])
  })

  it('keeps one random public-ID issuance stable when the transaction callback is retried', () => {
    const attemptId = '10000000-0000-4000-8000-000000000001'
    const issuance = cachedRandomIssuer()
    const first = buildAssessmentSnapshot(attemptId, lesson, [], issuance)
    const retry = buildAssessmentSnapshot(attemptId, lesson, [], issuance)
    const separateIssuance = buildAssessmentSnapshot(attemptId, lesson, [], cachedRandomIssuer())

    expect(retry).toEqual(first)
    expect(separateIssuance).not.toEqual(first)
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

function legacyCandidateUuid(namespace: string, ...parts: string[]): string {
  const bytes = createHash('sha256').update(`hanzi:${namespace}:v1\0${parts.join('\0')}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function cachedRandomIssuer(): (namespace: string, ...parts: string[]) => string {
  const ids = new Map<string, string>()
  return (namespace, ...parts) => {
    const key = JSON.stringify([namespace, ...parts])
    const current = ids.get(key)
    if (current) return current
    const issued = randomUUID()
    ids.set(key, issued)
    return issued
  }
}
