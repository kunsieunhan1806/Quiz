import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import type { CourseContentProvider } from '../src/modules/courses/course.service.js'
import { resetDatabase } from './database.js'
import { auth, registerLearner } from './study-test-helpers.js'

const courseId = 'hsk1'
const lessonId = 'hsk1-lesson-01'
const jwtAccessSecret = 'test-secret-that-is-at-least-thirty-two-characters-long'

describe('course assessment API', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []

  beforeEach(async () => { await resetDatabase(prisma) })
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()))
    await prisma.$disconnect()
  })

  async function app(courseContentProvider?: CourseContentProvider) {
    const instance = await buildApp({ logger: false, jwtAccessSecret, nodeEnv: 'test', courseContentProvider })
    apps.push(instance)
    return instance
  }

  async function enroll(instance: Awaited<ReturnType<typeof buildApp>>, token: string) {
    const response = await instance.inject({ method: 'POST', url: `/api/v1/courses/${courseId}/enrollment`, headers: auth(token), payload: {} })
    expect(response.statusCode, response.body).toBe(201)
  }

  async function start(instance: Awaited<ReturnType<typeof buildApp>>, token: string, key = randomUUID()) {
    return instance.inject({
      method: 'POST', url: `/api/v1/courses/${courseId}/lessons/${lessonId}/assessments`,
      headers: { ...auth(token), 'idempotency-key': key }, payload: {},
    })
  }

  it('keeps answers private until submit and makes lifecycle mutations replay-safe', async () => {
    const instance = await app()
    const owner = await registerLearner(instance, 'assessment-owner')
    const other = await registerLearner(instance, 'assessment-other')
    await enroll(instance, owner.accessToken)
    const startKey = randomUUID()
    const started = await start(instance, owner.accessToken, startKey)
    expect(started.statusCode, started.body).toBe(201)
    expect(noPrivateAssessmentMaterial(started.json())).toBe(true)
    expect(started.json().questions[0]).toMatchObject({
      kind: 'LISTENING',
      audio: [
        { id: 'hsk1-audio-workbook-01-04', url: '/course-media/hsk1/workbook/01-04.mp3' },
        { id: 'hsk1-audio-workbook-01-05', url: '/course-media/hsk1/workbook/01-05.mp3' },
      ],
    })
    const attempt = started.json() as { attemptId: string; revision: number; questions: Array<{ index: number; options: Array<{ id: string }> }> }
    const startReplay = await start(instance, owner.accessToken, startKey)
    expect(startReplay.statusCode, startReplay.body).toBe(201)
    expect(withoutServerNow(startReplay.json())).toEqual(withoutServerNow(started.json()))
    const privateSnapshot = await prisma.courseAssessmentAttempt.findUniqueOrThrow({ where: { id: attempt.attemptId } })
    expect(JSON.stringify(privateSnapshot.questionSnapshot)).toMatch(/correctOptionId|explanation|sourceCardId/)

    const answerKey = randomUUID()
    const first = attempt.questions[0]
    const answered = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': answerKey },
      payload: { expectedRevision: attempt.revision, selectedOptionId: first.options[0].id },
    })
    expect(answered.statusCode, answered.body).toBe(200)
    expect(answered.headers['cache-control']).toBe('private, no-store')
    expect(noPrivateAssessmentMaterial(answered.json())).toBe(true)

    const replay = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': answerKey },
      payload: { expectedRevision: attempt.revision, selectedOptionId: first.options[0].id },
    })
    expect(replay.statusCode, replay.body).toBe(200)
    const conflict = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': answerKey },
      payload: { expectedRevision: attempt.revision, selectedOptionId: first.options[1].id },
    })
    expectError(conflict, 409, 'IDEMPOTENCY_CONFLICT')
    expect(conflict.headers['cache-control']).toBe('private, no-store')
    const stale = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() },
      payload: { expectedRevision: attempt.revision, selectedOptionId: first.options[0].id },
    })
    expectError(stale, 409, 'COURSE_ASSESSMENT_STALE')
    expect(stale.headers['cache-control']).toBe('private, no-store')

    let revision = answered.json().revision as number
    for (const question of attempt.questions.slice(1)) {
      const response = await instance.inject({
        method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${question.index}`,
        headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() },
        payload: { expectedRevision: revision, selectedOptionId: question.options[0].id },
      })
      expect(response.statusCode, response.body).toBe(200)
      revision = response.json().revision as number
    }

    const submitKey = randomUUID()
    const [one, two] = await Promise.all([0, 1].map(() => instance.inject({
      method: 'POST', url: `/api/v1/course-assessments/${attempt.attemptId}/submit`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': submitKey }, payload: {},
    })))
    expect(one.statusCode, one.body).toBe(200)
    expect(two.statusCode, two.body).toBe(200)
    expect(one.headers['cache-control']).toBe('private, no-store')
    expect(two.headers['cache-control']).toBe('private, no-store')
    expect(one.json()).toMatchObject({ attemptId: attempt.attemptId, status: 'SUBMITTED' })
    expect(await prisma.studyAttempt.count({ where: { userId: owner.id, mode: 'COURSE' } })).toBe(attempt.questions.length)
    const anotherSubmit = await instance.inject({
      method: 'POST', url: `/api/v1/course-assessments/${attempt.attemptId}/submit`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() }, payload: {},
    })
    expect(anotherSubmit.statusCode, anotherSubmit.body).toBe(200)
    expect(await prisma.studyAttempt.count({ where: { userId: owner.id, mode: 'COURSE' } })).toBe(attempt.questions.length)
    const submitMutation = await prisma.courseAssessmentMutation.findUniqueOrThrow({ where: { userId_idempotencyKey: { userId: owner.id, idempotencyKey: submitKey } } })
    expect(submitMutation.canonicalOutcome).not.toHaveProperty('serverNow')
    const progress = await instance.inject({ method: 'GET', url: `/api/v1/courses/${courseId}/progress`, headers: auth(owner.accessToken) })
    expect(progress.statusCode, progress.body).toBe(200)
    expect(progress.json()).toMatchObject({
      enrollment: { status: 'IN_PROGRESS', completedAt: null },
      lessons: [{ lessonId, latestScore: 100, bestScore: 100, attemptCount: 1, status: 'MASTERED' }],
    })

    const foreign = await instance.inject({ method: 'GET', url: `/api/v1/course-assessments/${attempt.attemptId}/result`, headers: auth(other.accessToken) })
    expectError(foreign, 404, 'COURSE_ASSESSMENT_NOT_FOUND')
    expect(foreign.headers['cache-control']).toBe('private, no-store')

    const ownedResult = await instance.inject({ method: 'GET', url: `/api/v1/course-assessments/${attempt.attemptId}/result`, headers: auth(owner.accessToken) })
    expect(ownedResult.statusCode, ownedResult.body).toBe(200)
    expect(ownedResult.headers['cache-control']).toBe('private, no-store')
    expect(ownedResult.json().questions[0]).toHaveProperty('explanation')
  })

  it('marks authentication and validation failures on assessment resources private and no-store', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'assessment-cache-errors')
    const missingAuth = await instance.inject({ method: 'GET', url: `/api/v1/course-assessments/${randomUUID()}/result` })
    const invalidId = await instance.inject({ method: 'GET', url: '/api/v1/course-assessments/not-a-uuid/result', headers: auth(learner.accessToken) })
    const missingAttempt = await instance.inject({ method: 'GET', url: `/api/v1/course-assessments/${randomUUID()}/result`, headers: auth(learner.accessToken) })

    expectError(missingAuth, 401, 'AUTH_REQUIRED')
    expectError(invalidId, 400, 'VALIDATION_FAILED')
    expectError(missingAttempt, 404, 'COURSE_ASSESSMENT_NOT_FOUND')
    for (const response of [missingAuth, invalidId, missingAttempt]) {
      expect(response.headers['cache-control']).toBe('private, no-store')
    }
  })

  it.each([
    [13, 9, 69, 'NEEDS_REVIEW'],
    [10, 7, 70, 'COMPLETED'],
    [14, 11, 79, 'COMPLETED'],
    [10, 8, 80, 'MASTERED'],
  ] as const)('uses the exact %i score boundary for %i/%i correct', async (questionCount, correctCount, score, lessonStatus) => {
    const instance = await app(courseWithQuestions(questionCount))
    const learner = await registerLearner(instance, `assessment-boundary-${score}`)
    await enroll(instance, learner.accessToken)
    const started = await start(instance, learner.accessToken)
    expect(started.statusCode, started.body).toBe(201)
    const attempt = started.json() as { attemptId: string; revision: number; questions: Array<{ index: number; options: Array<{ id: string; text: string }> }> }
    let revision = attempt.revision
    for (const question of attempt.questions) {
      const selected = question.options.find((option) => option.text === (question.index < correctCount ? 'correct' : 'wrong'))
      if (!selected) throw new Error('fixture option missing')
      const response = await instance.inject({
        method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${question.index}`,
        headers: { ...auth(learner.accessToken), 'idempotency-key': randomUUID() },
        payload: { expectedRevision: revision, selectedOptionId: selected.id },
      })
      expect(response.statusCode, response.body).toBe(200)
      revision = response.json().revision as number
    }
    const submitted = await instance.inject({
      method: 'POST', url: `/api/v1/course-assessments/${attempt.attemptId}/submit`,
      headers: { ...auth(learner.accessToken), 'idempotency-key': randomUUID() }, payload: {},
    })
    expect(submitted.statusCode, submitted.body).toBe(200)
    expect(submitted.json()).toMatchObject({ score, lessonStatus })
    expect(submitted.json().questions).toHaveLength(questionCount)
  })

  it('creates validated COURSE attempts and never postpones an earlier review due date', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'assessment-review')
    const deckId = '10000000-0000-4000-8101-000000000001'
    const sourceCardId = '10000000-0000-4000-8201-000000000003'
    await prisma.deck.create({ data: { id: deckId, ownerId: learner.id, title: 'Course deck', visibility: 'PUBLIC', isOfficialSeed: true } })
    await prisma.card.create({ data: { id: sourceCardId, deckId, position: 1, hanzi: 'æ‚¨', pinyin: 'nin', meaningVi: 'ngÃ i' } })
    const earlierDue = new Date(Date.now() - 60_000)
    await prisma.reviewState.create({ data: { userId: learner.id, cardId: sourceCardId, dueAt: earlierDue } })
    await enroll(instance, learner.accessToken)
    const started = await start(instance, learner.accessToken)
    const attempt = started.json() as { attemptId: string; revision: number; questions: Array<{ index: number; options: Array<{ id: string }> }> }
    let revision = attempt.revision
    for (const question of attempt.questions) {
      const selectedOptionId = question.index === 0 ? question.options[1].id : question.options[0].id
      const response = await instance.inject({
        method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${question.index}`,
        headers: { ...auth(learner.accessToken), 'idempotency-key': randomUUID() },
        payload: { expectedRevision: revision, selectedOptionId },
      })
      revision = response.json().revision as number
    }
    const submitted = await instance.inject({
      method: 'POST', url: `/api/v1/course-assessments/${attempt.attemptId}/submit`,
      headers: { ...auth(learner.accessToken), 'idempotency-key': randomUUID() }, payload: {},
    })
    expect(submitted.statusCode, submitted.body).toBe(200)
    expect((await prisma.reviewState.findUniqueOrThrow({ where: { userId_cardId: { userId: learner.id, cardId: sourceCardId } } })).dueAt).toEqual(earlierDue)
    const attempts = await prisma.studyAttempt.findMany({ where: { userId: learner.id, mode: 'COURSE' }, orderBy: { answeredAt: 'asc' } })
    expect(attempts).toHaveLength(4)
    expect(attempts[0]).toMatchObject({ deckId, cardId: sourceCardId, isCorrect: false, metadata: { courseId, lessonId, assessmentAttemptId: attempt.attemptId, questionId: attempt.questions[0].id } })
  })

  it('replays a started assessment after the current lesson is removed', async () => {
    const mutable = mutableCourse(2)
    const instance = await app(mutable.provider)
    const learner = await registerLearner(instance, 'assessment-start-replay-removed')
    await enroll(instance, learner.accessToken)
    const key = randomUUID()
    const started = await start(instance, learner.accessToken, key)
    expect(started.statusCode, started.body).toBe(201)
    mutable.removeLesson()

    const replay = await start(instance, learner.accessToken, key)
    expect(replay.statusCode, replay.body).toBe(201)
    expect(withoutServerNow(replay.json())).toEqual(withoutServerNow(started.json()))
  })

  it('rebinds compatible progress before starting an assessment on a newer course version', async () => {
    const mutable = mutableCourse(2)
    const instance = await app(mutable.provider)
    const learner = await registerLearner(instance, 'assessment-stale-course-version')
    await enroll(instance, learner.accessToken)
    mutable.setVersion(2)

    const started = await start(instance, learner.accessToken)
    expect(started.statusCode, started.body).toBe(201)
    expect(started.json()).toMatchObject({ courseVersion: 2, lessonId })
    expect((await prisma.courseEnrollment.findUniqueOrThrow({ where: { userId_courseId: { userId: learner.id, courseId } } })).courseVersion).toBe(2)
  })

  it('replays a submitted assessment after its current lesson is removed', async () => {
    const mutable = mutableCourse(2)
    const instance = await app(mutable.provider)
    const learner = await registerLearner(instance, 'assessment-submit-replay-removed')
    await enroll(instance, learner.accessToken)
    const started = await start(instance, learner.accessToken)
    const attempt = started.json() as { attemptId: string; revision: number; questions: Array<{ index: number; options: Array<{ id: string }> }> }
    let revision = attempt.revision
    for (const question of attempt.questions) {
      const answer = await instance.inject({
        method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${question.index}`,
        headers: { ...auth(learner.accessToken), 'idempotency-key': randomUUID() },
        payload: { expectedRevision: revision, selectedOptionId: question.options[0].id },
      })
      expect(answer.statusCode, answer.body).toBe(200)
      revision = answer.json().revision as number
    }
    const key = randomUUID()
    const submitted = await instance.inject({
      method: 'POST', url: `/api/v1/course-assessments/${attempt.attemptId}/submit`,
      headers: { ...auth(learner.accessToken), 'idempotency-key': key }, payload: {},
    })
    expect(submitted.statusCode, submitted.body).toBe(200)
    mutable.removeLesson()

    const replay = await instance.inject({
      method: 'POST', url: `/api/v1/course-assessments/${attempt.attemptId}/submit`,
      headers: { ...auth(learner.accessToken), 'idempotency-key': key }, payload: {},
    })
    expect(replay.statusCode, replay.body).toBe(200)
    expect(withoutServerNow(replay.json())).toEqual(withoutServerNow(submitted.json()))
  })
})

function courseWithQuestions(questionCount: number): CourseContentProvider {
  const questions = Array.from({ length: questionCount }, (_, index) => ({
    id: `assessment-question-${index + 1}`, kind: 'GRAMMAR' as const, prompt: `Question ${index + 1}`,
    options: [{ id: `assessment-option-${index + 1}-correct`, text: 'correct' }, { id: `assessment-option-${index + 1}-wrong`, text: 'wrong' }],
    correctOptionId: `assessment-option-${index + 1}-correct`, explanation: 'Explanation', sourceCardId: null,
  }))
  const course = {
    id: courseId, version: 1, title: 'Boundary course', completionLessonId: 'hsk1-lesson-15', checkpoints: [],
    lessons: [{
      id: lessonId, version: 1, order: 1, titleZh: 'Assessment', titleVi: 'Assessment', description: 'Assessment',
      deck: { id: '10000000-0000-4000-8101-000000000099', title: 'Deck', description: 'Deck', cards: [] },
      steps: [{ id: 'assessment', type: 'ASSESSMENT' as const, title: 'Assessment', questionIds: questions.map((question) => question.id), audioAssetIds: [] }],
      assessment: { questions },
    }],
  }
  return {
    listCourses: () => [{ id: courseId, version: 1, title: 'Boundary course', lessonCount: 1 }],
    getCourse: (id) => id === courseId ? course : null,
    getLesson: (id, lesson) => id === courseId && lesson === lessonId ? course.lessons[0] : null,
  } as CourseContentProvider
}

function mutableCourse(questionCount: number): {
  provider: CourseContentProvider
  removeLesson(): void
  setVersion(version: number): void
} {
  const course = courseWithQuestions(questionCount)
  let visible = true
  return {
    provider: {
      listCourses: () => visible ? course.listCourses() : [],
      getCourse: (id) => visible ? course.getCourse(id) : null,
      getLesson: (id, lesson) => visible ? course.getLesson(id, lesson) : null,
    },
    removeLesson: () => { visible = false },
    setVersion: (version) => {
      const current = course.getCourse(courseId)
      if (!current) throw new Error('course fixture missing')
      current.version = version
    },
  }
}

function noPrivateAssessmentMaterial(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(noPrivateAssessmentMaterial)
  if (!value || typeof value !== 'object') return true
  return Object.entries(value).every(([key, child]) => (
    !/correct|explanation|source|private|card|path/i.test(key) && noPrivateAssessmentMaterial(child)
  ))
}

function withoutServerNow(value: Record<string, unknown>): Record<string, unknown> {
  const canonical = { ...value }
  delete canonical.serverNow
  return canonical
}

function expectError(response: { statusCode: number; body: string; json(): { error: { code: string } } }, status: number, code: string) {
  expect(response.statusCode, response.body).toBe(status)
  expect(response.json().error.code).toBe(code)
}
