import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'

const jwtAccessSecret = 'test-secret-that-is-at-least-thirty-two-characters-long'
const privateKeys = [
  'aggregateSha256', 'correctOptionId', 'courseDocumentSha256', 'mediaManifestSha256', 'registeredContentSha256', 'selectedAssets', 'selectedAssetsSha256', 'sourceAggregateSha256', 'sourceCardId', 'sourceManifest', 'sourceMappingSha256', 'sourcePage', 'sourcePath', 'sourceRoot', 'sourceVerificationSnapshotSha256', 'verificationSnapshot',
] as const

function auth(accessToken: string) {
  return { authorization: `Bearer ${accessToken}` }
}

function containsForbiddenPrivateKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsForbiddenPrivateKey)
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, child]) => (
    privateKeys.includes(key as typeof privateKeys[number])
    || key.toLowerCase().includes('private')
    || containsForbiddenPrivateKey(child)
  ))
}

describe('course content API', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []

  beforeEach(async () => {
    await resetDatabase(prisma)
  })

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()))
    await prisma.$disconnect()
  })

  async function app() {
    const instance = await buildApp({ logger: false, jwtAccessSecret, nodeEnv: 'test' })
    apps.push(instance)
    return instance
  }

  async function registerLearner(instance: Awaited<ReturnType<typeof buildApp>>) {
    const response = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'course-learner@example.com',
        password: 'correct horse battery staple',
        displayName: 'Course learner',
      },
    })
    expect(response.statusCode, response.body).toBe(201)
    return {
      accessToken: response.json().accessToken as string,
      userId: response.json().user.id as string,
    }
  }

  it('requires authentication before exposing course content', async () => {
    const instance = await app()

    for (const url of [
      '/api/v1/courses',
      '/api/v1/courses/hsk1',
      '/api/v1/courses/hsk1/lessons/hsk1-lesson-01',
    ]) {
      const response = await instance.inject({ method: 'GET', url })
      expect(response.statusCode, response.body).toBe(401)
      expect(response.headers['cache-control']).toBe('private, no-store')
      expect(response.json().error.code).toBe('AUTH_REQUIRED')
    }
  })

  it('returns the public catalog, detail, and lesson projections without private content', async () => {
    const instance = await app()
    const learner = await registerLearner(instance)
    const responses = await Promise.all([
      instance.inject({ method: 'GET', url: '/api/v1/courses', headers: auth(learner.accessToken) }),
      instance.inject({ method: 'GET', url: '/api/v1/courses/hsk1', headers: auth(learner.accessToken) }),
      instance.inject({ method: 'GET', url: '/api/v1/courses/hsk1/lessons/hsk1-lesson-01', headers: auth(learner.accessToken) }),
    ])

    for (const response of responses) {
      expect(response.statusCode, response.body).toBe(200)
      expect(response.headers['cache-control']).toBe('private, no-store')
      expect(containsForbiddenPrivateKey(response.json())).toBe(false)
    }
    expect(responses[0].json()).toEqual({
      courses: [{ id: 'hsk1', version: 4, title: 'HSK 1', lessonCount: 15 }],
    })
    const detail = responses[1].json()
    expect(detail).toMatchObject({
      courseId: 'hsk1', version: 4, title: 'HSK 1',
      lessons: [
        { id: 'hsk1-lesson-01', order: 1 },
        { id: 'hsk1-lesson-02', order: 2 },
        { id: 'hsk1-lesson-03', order: 3 },
        { id: 'hsk1-lesson-04', order: 4 },
        { id: 'hsk1-lesson-05', order: 5 },
        { id: 'hsk1-lesson-06', order: 6 },
        { id: 'hsk1-lesson-07', order: 7 },
        { id: 'hsk1-lesson-08', order: 8 },
        { id: 'hsk1-lesson-09', order: 9 },
        { id: 'hsk1-lesson-10', order: 10 },
        { id: 'hsk1-lesson-11', order: 11 },
        { id: 'hsk1-lesson-12', order: 12 },
        { id: 'hsk1-lesson-13', order: 13 },
        { id: 'hsk1-lesson-14', order: 14 },
        { id: 'hsk1-lesson-15', order: 15 },
      ],
      checkpoints: [{
        id: 'hsk1-checkpoint-01', order: 1, titleVi: 'Checkpoint 1: Bài 1-5',
        description: 'Bài kiểm tra tích lũy cho năm bài HSK 1 đầu tiên.',
        lessonIds: ['hsk1-lesson-01', 'hsk1-lesson-02', 'hsk1-lesson-03', 'hsk1-lesson-04', 'hsk1-lesson-05'],
        questionCount: 20, kinds: ['LISTENING', 'READING', 'VOCABULARY', 'GRAMMAR'],
      }, {
        id: 'hsk1-checkpoint-02', order: 2,
      }, {
        id: 'hsk1-checkpoint-03', order: 3,
      }],
    })
    expect(detail.checkpoints).toHaveLength(3)
    expect(detail.checkpoints[1]).toMatchObject({
      id: 'hsk1-checkpoint-02', order: 2,
      lessonIds: Array.from({ length: 10 }, (_, index) => `hsk1-lesson-${String(index + 1).padStart(2, '0')}`),
      questionCount: 20,
      kinds: ['LISTENING', 'VOCABULARY', 'GRAMMAR', 'READING'],
    })
    expect(detail.checkpoints[2]).toMatchObject({
      id: 'hsk1-checkpoint-03', order: 3,
      lessonIds: Array.from({ length: 15 }, (_, index) => `hsk1-lesson-${String(index + 1).padStart(2, '0')}`),
      questionCount: 40,
      kinds: ['LISTENING', 'VOCABULARY', 'GRAMMAR', 'READING'],
    })
    for (const checkpoint of detail.checkpoints) expect(checkpoint).not.toHaveProperty('questions')
    expect(detail.stages).toHaveLength(3)
    expect(detail.stages[0]).toMatchObject({ id: 'hsk1-foundations', order: 1 })
    expect(detail.stages[0]?.lessons).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'hsk1-lesson-01', order: 1, available: true }),
      expect.objectContaining({ id: 'hsk1-lesson-02', order: 2, available: true }),
    ]))
    expect(responses[2].json()).toMatchObject({
      courseId: 'hsk1', courseVersion: 4,
      lesson: {
        id: 'hsk1-lesson-01',
        assessment: { questionCount: 4, kinds: ['LISTENING', 'READING', 'VOCABULARY', 'GRAMMAR'] },
      },
    })
    expect(responses[2].json().lesson.assessment).toEqual({
      questionCount: 4,
      kinds: ['LISTENING', 'READING', 'VOCABULARY', 'GRAMMAR'],
    })
  })

  it('returns cache-safe, source-safe not-found errors', async () => {
    const instance = await app()
    const learner = await registerLearner(instance)
    const responses = await Promise.all([
      instance.inject({ method: 'GET', url: '/api/v1/courses/no-course', headers: auth(learner.accessToken) }),
      instance.inject({ method: 'GET', url: '/api/v1/courses/hsk1/lessons/no-lesson', headers: auth(learner.accessToken) }),
    ])

    expect(responses[0].statusCode).toBe(404)
    expect(responses[0].json().error.code).toBe('COURSE_NOT_FOUND')
    expect(responses[1].statusCode).toBe(404)
    expect(responses[1].json().error.code).toBe('COURSE_LESSON_NOT_FOUND')
    for (const response of responses) {
      expect(response.headers['cache-control']).toBe('private, no-store')
      expect(response.body).not.toContain('content\\courses')
      expect(response.body).not.toContain('content/courses')
      expect(containsForbiddenPrivateKey(response.json())).toBe(false)
    }
  })

  it('rejects a valid token after its user is deleted across course routes', async () => {
    const instance = await app()
    const learner = await registerLearner(instance)
    await prisma.user.delete({ where: { id: learner.userId } })

    const responses = await Promise.all([
      instance.inject({ method: 'GET', url: '/api/v1/courses', headers: auth(learner.accessToken) }),
      instance.inject({ method: 'GET', url: '/api/v1/courses/hsk1', headers: auth(learner.accessToken) }),
      instance.inject({ method: 'GET', url: '/api/v1/courses/hsk1/lessons/hsk1-lesson-01', headers: auth(learner.accessToken) }),
    ])

    for (const response of responses) {
      expect(response.statusCode, response.body).toBe(401)
      expect(response.headers['cache-control']).toBe('private, no-store')
      expect(response.json().error.code).toBe('AUTH_REQUIRED')
    }
  })
})
