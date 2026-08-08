import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { loadCourse, type PrivateCourse, type PrivateLesson } from '@hanzi/course-content'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import type { CourseContentProvider } from '../src/modules/courses/course.service.js'
import { resetDatabase } from './database.js'
import { auth, registerLearner } from './study-test-helpers.js'

const courseId = 'hsk1'
const lessonId = 'hsk1-lesson-01'
const overviewStepId = 'hsk1-lesson-01-step-overview'
const vocabularyStepId = 'hsk1-lesson-01-step-vocabulary'
const jwtAccessSecret = 'test-secret-that-is-at-least-thirty-two-characters-long'

describe('course enrollment and progress API', () => {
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
    return instance.inject({
      method: 'POST', url: `/api/v1/courses/${courseId}/enrollment`, headers: auth(token), payload: {},
    })
  }

  async function saveStep(
    instance: Awaited<ReturnType<typeof buildApp>>,
    token: string,
    stepId: string,
    idempotencyKey: string,
    input: { expectedRevision: number; completed: boolean; score?: number; state: Record<string, string | number | boolean | null> },
  ) {
    return instance.inject({
      method: 'PUT',
      url: `/api/v1/courses/${courseId}/lessons/${lessonId}/steps/${stepId}/progress`,
      headers: { ...auth(token), 'idempotency-key': idempotencyKey },
      payload: input,
    })
  }

  it('creates one enrollment and keeps the unavailable completion lesson from completing it', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'course-enrollment')

    const first = await enroll(instance, learner.accessToken)
    const repeated = await enroll(instance, learner.accessToken)
    expect(first.statusCode, first.body).toBe(201)
    expect(repeated.statusCode, repeated.body).toBe(201)
    expect(repeated.json().enrollment.id).toBe(first.json().enrollment.id)
    expect(first.json()).toMatchObject({
      courseId, courseVersion: 1,
      enrollment: {
        status: 'IN_PROGRESS', currentLessonId: lessonId, currentStepId: overviewStepId, completedAt: null,
      },
      lessons: [{ lessonId, revision: 0, currentStepId: overviewStepId, steps: [] }],
    })

    const completed = await saveStep(instance, learner.accessToken, overviewStepId, randomUUID(), {
      expectedRevision: 0, completed: true, state: {},
    })
    expect(completed.statusCode, completed.body).toBe(200)
    expect(completed.json()).toMatchObject({
      enrollment: { status: 'IN_PROGRESS', completedAt: null },
      lessons: [{ revision: 1, currentStepId: vocabularyStepId, steps: [{ stepId: overviewStepId, completed: true }] }],
    })
  })

  it('replays the same step write and rejects a stale different write', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'course-replay')
    await enroll(instance, learner.accessToken)
    const key = randomUUID()
    const first = await saveStep(instance, learner.accessToken, overviewStepId, key, {
      expectedRevision: 0, completed: true, state: { position: 1 },
    })
    const replay = await saveStep(instance, learner.accessToken, overviewStepId, key, {
      expectedRevision: 0, completed: true, state: { position: 1 },
    })
    expect(first.statusCode, first.body).toBe(200)
    expect(replay.statusCode, replay.body).toBe(200)
    expect(replay.body).toBe(first.body)

    const reusedKey = await saveStep(instance, learner.accessToken, overviewStepId, key, {
      expectedRevision: 0, completed: false, state: { position: 1 },
    })
    expectApiError(reusedKey, 409, 'IDEMPOTENCY_CONFLICT')

    const stale = await saveStep(instance, learner.accessToken, overviewStepId, randomUUID(), {
      expectedRevision: 0, completed: false, state: {},
    })
    expectApiError(stale, 409, 'COURSE_PROGRESS_STALE')
  })

  it('fails closed for a second user and rejects removed identifiers before writing', async () => {
    const instance = await app()
    const owner = await registerLearner(instance, 'course-owner')
    const other = await registerLearner(instance, 'course-other')
    await enroll(instance, owner.accessToken)
    await saveStep(instance, owner.accessToken, overviewStepId, randomUUID(), {
      expectedRevision: 0, completed: true, state: {},
    })

    const foreignProgress = await instance.inject({
      method: 'GET', url: `/api/v1/courses/${courseId}/progress`, headers: auth(other.accessToken),
    })
    expectApiError(foreignProgress, 404, 'COURSE_ENROLLMENT_NOT_FOUND')
    const foreignWrite = await saveStep(instance, other.accessToken, overviewStepId, randomUUID(), {
      expectedRevision: 1, completed: true, state: {},
    })
    expectApiError(foreignWrite, 404, 'COURSE_ENROLLMENT_NOT_FOUND')
    const unknownStep = await saveStep(instance, owner.accessToken, 'hsk1-lesson-01-step-removed', randomUUID(), {
      expectedRevision: 1, completed: true, state: {},
    })
    expectApiError(unknownStep, 404, 'COURSE_STEP_NOT_FOUND')
    expect(await prisma.courseProgressMutation.count({ where: { userId: owner.id } })).toBe(1)
  })

  it('serializes concurrent saves and persists progress across a restarted app', async () => {
    const firstApp = await app()
    const learner = await registerLearner(firstApp, 'course-concurrency')
    await enroll(firstApp, learner.accessToken)
    const writes = await Promise.all([
      saveStep(firstApp, learner.accessToken, overviewStepId, randomUUID(), { expectedRevision: 0, completed: true, state: { source: 'a' } }),
      saveStep(firstApp, learner.accessToken, overviewStepId, randomUUID(), { expectedRevision: 0, completed: true, state: { source: 'b' } }),
    ])
    expect(writes.map((response) => response.statusCode).sort()).toEqual([200, 409])
    await firstApp.close()

    const restarted = await app()
    const progress = await restarted.inject({
      method: 'GET', url: `/api/v1/courses/${courseId}/progress`, headers: auth(learner.accessToken),
    })
    expect(progress.statusCode, progress.body).toBe(200)
    expect(progress.json()).toMatchObject({
      enrollment: { currentStepId: vocabularyStepId },
      lessons: [{ lessonId, revision: 1, steps: [{ stepId: overviewStepId, completed: true }] }],
    })
  })

  it('lazily creates exactly one user-scoped progress row when a later lesson is first saved', async () => {
    const provider = await twoLessonProvider()
    const instance = await app(provider)
    const learner = await registerLearner(instance, 'course-later-save')
    const other = await registerLearner(instance, 'course-later-save-other')
    await enroll(instance, learner.accessToken)
    await enroll(instance, other.accessToken)
    const laterLesson = provider.getLesson(courseId, 'hsk1-lesson-02')!
    const laterStep = laterLesson.steps[0]!
    const key = randomUUID()

    const first = await instance.inject({
      method: 'PUT',
      url: `/api/v1/courses/${courseId}/lessons/${laterLesson.id}/steps/${laterStep.id}/progress`,
      headers: { ...auth(learner.accessToken), 'idempotency-key': key },
      payload: { expectedRevision: 0, completed: true, state: {} },
    })
    const replay = await instance.inject({
      method: 'PUT',
      url: `/api/v1/courses/${courseId}/lessons/${laterLesson.id}/steps/${laterStep.id}/progress`,
      headers: { ...auth(learner.accessToken), 'idempotency-key': key },
      payload: { expectedRevision: 0, completed: true, state: {} },
    })

    expect(first.statusCode, first.body).toBe(200)
    expect(replay.body).toBe(first.body)
    expect(first.json()).toMatchObject({ enrollment: { currentLessonId: laterLesson.id } })
    expect(first.json().lessons).toEqual(expect.arrayContaining([
      expect.objectContaining({ lessonId: laterLesson.id, revision: 1 }),
    ]))
    expect(await prisma.lessonProgress.count({ where: { userId: learner.id, courseId, lessonId: laterLesson.id } })).toBe(1)
    expect(await prisma.lessonProgress.count({ where: { userId: other.id, courseId, lessonId: laterLesson.id } })).toBe(0)
  })

  it('lazily creates later-lesson progress before concurrent assessment starts', async () => {
    const provider = await twoLessonProvider()
    const instance = await app(provider)
    const learner = await registerLearner(instance, 'course-later-assessment')
    await enroll(instance, learner.accessToken)
    const laterLessonId = 'hsk1-lesson-02'

    const started = await Promise.all([randomUUID(), randomUUID()].map((key) => instance.inject({
      method: 'POST',
      url: `/api/v1/courses/${courseId}/lessons/${laterLessonId}/assessments`,
      headers: { ...auth(learner.accessToken), 'idempotency-key': key },
      payload: {},
    })))

    expect(started.map((response) => response.statusCode)).toEqual([201, 201])
    expect(await prisma.lessonProgress.count({ where: { userId: learner.id, courseId, lessonId: laterLessonId } })).toBe(1)
    expect(await prisma.courseAssessmentAttempt.count({ where: { userId: learner.id, lessonId: laterLessonId } })).toBe(2)
  })

  it('atomically upgrades a compatible enrollment without losing lesson progress or its cursor', async () => {
    const mutable = await mutableTwoLessonProvider()
    const firstApp = await app(mutable.provider)
    const learner = await registerLearner(firstApp, 'course-version-upgrade')
    await enroll(firstApp, learner.accessToken)
    const firstLessonStep = mutable.course.lessons[0]!.steps[0]!
    const secondLessonStep = mutable.course.lessons[1]!.steps[0]!
    const versionOneKey = randomUUID()
    await instanceSave(firstApp, learner.accessToken, mutable.course.lessons[0]!.id, firstLessonStep.id, 0, versionOneKey)
    await instanceSave(firstApp, learner.accessToken, mutable.course.lessons[1]!.id, secondLessonStep.id, 0)
    const before = await prisma.lessonProgress.findMany({ where: { userId: learner.id }, orderBy: { lessonId: 'asc' }, include: { steps: true } })

    mutable.setCourseVersion(2)
    const [progress, reenrolled] = await Promise.all([
      firstApp.inject({ method: 'GET', url: `/api/v1/courses/${courseId}/progress`, headers: auth(learner.accessToken) }),
      enroll(firstApp, learner.accessToken),
    ])

    expect(progress.statusCode, progress.body).toBe(200)
    expect(reenrolled.statusCode, reenrolled.body).toBe(201)
    expect(progress.json()).toMatchObject({
      courseVersion: 2,
      enrollment: { id: reenrolled.json().enrollment.id, currentLessonId: 'hsk1-lesson-02', currentStepId: mutable.course.lessons[1]!.steps[1]!.id },
    })
    const after = await prisma.lessonProgress.findMany({ where: { userId: learner.id }, orderBy: { lessonId: 'asc' }, include: { steps: true } })
    expect(after.map(({ id, lessonId, currentStepId, revision, steps }) => ({ id, lessonId, currentStepId, revision, steps })))
      .toEqual(before.map(({ id, lessonId, currentStepId, revision, steps }) => ({ id, lessonId, currentStepId, revision, steps })))
    const versions = await prisma.$queryRaw<Array<{ courseVersion: number; lessonVersion: number }>>`
      SELECT "courseVersion", "lessonVersion" FROM "LessonProgress"
      WHERE "userId" = ${learner.id}::uuid ORDER BY "lessonId" ASC
    `
    expect(versions).toEqual([{ courseVersion: 2, lessonVersion: 1 }, { courseVersion: 2, lessonVersion: 1 }])

    await firstApp.close()
    const restarted = await app(mutable.provider)
    const resumed = await restarted.inject({ method: 'GET', url: `/api/v1/courses/${courseId}/progress`, headers: auth(learner.accessToken) })
    expect(resumed.statusCode, resumed.body).toBe(200)
    expect(resumed.json()).toMatchObject({ courseVersion: 2, enrollment: { currentLessonId: 'hsk1-lesson-02' } })
    const savedAfterRestart = await instanceSave(restarted, learner.accessToken, mutable.course.lessons[1]!.id, mutable.course.lessons[1]!.steps[1]!.id, 1)
    expect(savedAfterRestart.json()).toMatchObject({ courseVersion: 2, lessons: expect.any(Array) })
    const crossVersionReplay = await instanceSave(restarted, learner.accessToken, mutable.course.lessons[0]!.id, firstLessonStep.id, 0, versionOneKey, false)
    expectApiError(crossVersionReplay, 409, 'IDEMPOTENCY_CONFLICT')
  })

  it('rejects changed lesson content and persisted versions newer than the provider', async () => {
    const mutable = await mutableTwoLessonProvider()
    const instance = await app(mutable.provider)
    const changedLessonLearner = await registerLearner(instance, 'course-version-lesson-conflict')
    await enroll(instance, changedLessonLearner.accessToken)
    mutable.setCourseVersion(2)
    mutable.setLessonVersion('hsk1-lesson-01', 2)

    const incompatible = await instance.inject({ method: 'GET', url: `/api/v1/courses/${courseId}/progress`, headers: auth(changedLessonLearner.accessToken) })
    expectApiError(incompatible, 409, 'COURSE_LESSON_VERSION_CONFLICT')
    expect((await prisma.courseEnrollment.findUniqueOrThrow({ where: { userId_courseId: { userId: changedLessonLearner.id, courseId } } })).courseVersion).toBe(1)

    const newerLearner = await registerLearner(instance, 'course-version-newer-than-provider')
    mutable.setCourseVersion(1)
    mutable.setLessonVersion('hsk1-lesson-01', 1)
    await enroll(instance, newerLearner.accessToken)
    await prisma.courseEnrollment.update({ where: { userId_courseId: { userId: newerLearner.id, courseId } }, data: { courseVersion: 3 } })
    await prisma.lessonProgress.updateMany({ where: { userId: newerLearner.id, courseId }, data: { courseVersion: 3 } })

    const downgrade = await enroll(instance, newerLearner.accessToken)
    expectApiError(downgrade, 409, 'COURSE_VERSION_UNAVAILABLE')
    expect((await prisma.courseEnrollment.findUniqueOrThrow({ where: { userId_courseId: { userId: newerLearner.id, courseId } } })).courseVersion).toBe(3)
  })
})

async function twoLessonProvider(): Promise<CourseContentProvider> {
  return (await mutableTwoLessonProvider()).provider
}

async function mutableTwoLessonProvider(): Promise<{
  provider: CourseContentProvider
  course: PrivateCourse
  setCourseVersion(version: number): void
  setLessonVersion(lessonId: string, version: number): void
}> {
  const loaded = await loadCourse(resolve(import.meta.dirname, '../../../content/courses'), courseId)
  const first = loaded.lessons[0]!
  const second = cloneLesson(first, 'hsk1-lesson-02', 2)
  const course: PrivateCourse = { ...loaded, lessons: [first, second] }
  for (const lesson of course.lessons) (lesson as typeof lesson & { version: number }).version = 1
  const provider: CourseContentProvider = {
    listCourses: () => [{ id: course.id, version: course.version, title: course.title, lessonCount: course.lessons.length }],
    getCourse: (id) => id === course.id ? course : null,
    getLesson: (id, idLesson) => id === course.id ? course.lessons.find((lesson) => lesson.id === idLesson) ?? null : null,
  }
  return {
    provider,
    course,
    setCourseVersion: (version) => { course.version = version },
    setLessonVersion: (id, version) => {
      const lesson = course.lessons.find((item) => item.id === id)
      if (!lesson) throw new Error(`missing lesson fixture: ${id}`)
      ;(lesson as typeof lesson & { version: number }).version = version
    },
  }
}

async function instanceSave(
  instance: Awaited<ReturnType<typeof buildApp>>,
  token: string,
  idLesson: string,
  stepId: string,
  expectedRevision: number,
  idempotencyKey = randomUUID(),
  expectSuccess = true,
) {
  const response = await instance.inject({
    method: 'PUT',
    url: `/api/v1/courses/${courseId}/lessons/${idLesson}/steps/${stepId}/progress`,
    headers: { ...auth(token), 'idempotency-key': idempotencyKey },
    payload: { expectedRevision, completed: true, state: {} },
  })
  if (expectSuccess) expect(response.statusCode, response.body).toBe(200)
  return response
}

function cloneLesson(source: PrivateLesson, id: string, order: number): PrivateLesson {
  const cloned = structuredClone(source)
  const questionIds = new Map(cloned.assessment.questions.map((question) => [question.id, question.id.replace('lesson-01', 'lesson-02')]))
  cloned.id = id
  cloned.order = order
  cloned.steps = cloned.steps.map((step) => ({
    ...step,
    id: step.id.replace('lesson-01', 'lesson-02'),
    ...(step.type === 'ASSESSMENT' ? { questionIds: step.questionIds.map((questionId) => questionIds.get(questionId)!) } : {}),
  }))
  cloned.assessment.questions = cloned.assessment.questions.map((question) => ({
    ...question,
    id: questionIds.get(question.id)!,
    options: question.options.map((option) => ({ ...option, id: option.id.replace('lesson-01', 'lesson-02') })),
    correctOptionId: question.correctOptionId.replace('lesson-01', 'lesson-02'),
  }))
  return cloned
}

function expectApiError(response: { statusCode: number; json(): { error: { code: string } } }, status: number, code: string) {
  expect(response.statusCode, response.body).toBe(status)
  expect(response.json().error.code).toBe(code)
}
