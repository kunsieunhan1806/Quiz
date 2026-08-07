import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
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

  async function app() {
    const instance = await buildApp({ logger: false, jwtAccessSecret, nodeEnv: 'test' })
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
})

function expectApiError(response: { statusCode: number; json(): { error: { code: string } } }, status: number, code: string) {
  expect(response.statusCode, response.body).toBe(status)
  expect(response.json().error.code).toBe(code)
}
