import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import type { CourseContentProvider } from '../src/modules/courses/course.service.js'
import { resetDatabase } from './database.js'
import { auth, registerLearner } from './study-test-helpers.js'
import { canonicalJson } from '../src/modules/study/study.service.js'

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

  async function start(instance: Awaited<ReturnType<typeof buildApp>>, token: string, key = randomUUID(), targetLessonId = lessonId) {
    return instance.inject({
      method: 'POST', url: `/api/v1/courses/${courseId}/lessons/${targetLessonId}/assessments`,
      headers: { ...auth(token), 'idempotency-key': key }, payload: {},
    })
  }

  async function startCheckpoint(instance: Awaited<ReturnType<typeof buildApp>>, token: string, key = randomUUID(), checkpointId = 'hsk1-checkpoint-01') {
    return instance.inject({
      method: 'POST', url: `/api/v1/courses/${courseId}/checkpoints/${checkpointId}/assessments`,
      headers: { ...auth(token), 'idempotency-key': key }, payload: {},
    })
  }

  it('starts Checkpoint 2 directly with only sanitized Lessons 1-10 questions', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'checkpoint-two-start')
    await enroll(instance, learner.accessToken)

    const response = await startCheckpoint(instance, learner.accessToken, randomUUID(), 'hsk1-checkpoint-02')

    expect(response.statusCode, response.body).toBe(201)
    expect(response.headers['cache-control']).toBe('private, no-store')
    expect(response.json()).toMatchObject({
      courseId, lessonId: null, checkpointId: 'hsk1-checkpoint-02', kind: 'CHECKPOINT', status: 'IN_PROGRESS',
    })
    expect(response.json().questions).toHaveLength(20)
    const lessons = response.json().questions.map((question: { lessonId: string }) => question.lessonId)
    expect(lessons.every((id: string) => /^hsk1-lesson-(?:0[1-9]|10)$/.test(id))).toBe(true)
    expect(lessons.filter((id: string) => /^hsk1-lesson-(?:0[6-9]|10)$/.test(id))).toHaveLength(15)
    expect(noPrivateAssessmentMaterial(response.json())).toBe(true)
  })

  it('starts Checkpoint 3 directly with forty balanced, sanitized questions across all lessons and stages', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'checkpoint-three-start')
    await enroll(instance, learner.accessToken)

    const response = await startCheckpoint(instance, learner.accessToken, randomUUID(), 'hsk1-checkpoint-03')

    expect(response.statusCode, response.body).toBe(201)
    expect(response.headers['cache-control']).toBe('private, no-store')
    expect(response.json()).toMatchObject({
      courseId, lessonId: null, checkpointId: 'hsk1-checkpoint-03', kind: 'CHECKPOINT', status: 'IN_PROGRESS',
    })
    const questions = response.json().questions as Array<{ lessonId: string; kind: string; audio?: Array<{ id: string; url: string }> }>
    expect(questions).toHaveLength(40)
    expect(questions.reduce<Record<string, number>>((counts, question) => {
      counts[question.kind] = (counts[question.kind] ?? 0) + 1
      return counts
    }, {})).toEqual({ LISTENING: 10, READING: 10, VOCABULARY: 10, GRAMMAR: 10 })
    const lessonIds = Array.from({ length: 15 }, (_, index) => `hsk1-lesson-${String(index + 1).padStart(2, '0')}`)
    expect(new Set(questions.map((question) => question.lessonId))).toEqual(new Set(lessonIds))
    for (const lesson of lessonIds) expect(questions.filter((question) => question.lessonId === lesson).length).toBeGreaterThanOrEqual(2)
    for (const stage of [lessonIds.slice(0, 5), lessonIds.slice(5, 10), lessonIds.slice(10)]) {
      expect(questions.filter((question) => stage.includes(question.lessonId)).length).toBeGreaterThanOrEqual(10)
    }
    expect(questions.filter((question) => question.kind === 'LISTENING').every((question) => question.audio?.length === 1)).toBe(true)
    expect(noPrivateAssessmentMaterial(response.json())).toBe(true)
  })

  it('starts Checkpoint 1 directly from only Lessons 1-5 and hides answers', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'checkpoint-start')
    await enroll(instance, learner.accessToken)

    const response = await startCheckpoint(instance, learner.accessToken)

    expect(response.statusCode, response.body).toBe(201)
    expect(response.headers['cache-control']).toBe('private, no-store')
    expect(response.json()).toMatchObject({
      courseId, lessonId: null, checkpointId: 'hsk1-checkpoint-01', kind: 'CHECKPOINT', status: 'IN_PROGRESS',
    })
    expect(response.json().questions).toHaveLength(20)
    expect(new Set(response.json().questions.map((question: { lessonId: string }) => question.lessonId)))
      .toEqual(new Set(['hsk1-lesson-01', 'hsk1-lesson-02', 'hsk1-lesson-03', 'hsk1-lesson-04', 'hsk1-lesson-05']))
    expect(noPrivateAssessmentMaterial(response.json())).toBe(true)
  })

  it('resumes one canonical in-progress attempt with saved answers under new and concurrent start keys', async () => {
    const instance = await app()
    const owner = await registerLearner(instance, 'assessment-canonical-owner')
    const other = await registerLearner(instance, 'assessment-canonical-other')
    await enroll(instance, owner.accessToken)
    await enroll(instance, other.accessToken)
    const originalKey = randomUUID()
    const original = await start(instance, owner.accessToken, originalKey)
    expect(original.statusCode, original.body).toBe(201)
    const originalAttempt = original.json() as {
      attemptId: string
      revision: number
      questions: Array<{ index: number; selectedOptionId: string | null; options: Array<{ id: string }> }>
    }
    const selectedOptionId = originalAttempt.questions[0]!.options[0]!.id
    const saved = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${originalAttempt.attemptId}/answers/0`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() },
      payload: { expectedRevision: originalAttempt.revision, selectedOptionId },
    })
    expect(saved.statusCode, saved.body).toBe(200)

    const originalReplay = await start(instance, owner.accessToken, originalKey)
    expect(withoutServerNow(originalReplay.json())).toEqual(withoutServerNow(original.json()))
    const resumeKeys = [randomUUID(), randomUUID()]
    const resumed = await Promise.all(resumeKeys.map((key) => start(instance, owner.accessToken, key)))
    for (const response of resumed) {
      expect(response.statusCode, response.body).toBe(201)
      const resumedAttempt = response.json() as {
        attemptId: string
        revision: number
        questions: Array<{ index: number; selectedOptionId: string | null; revision: number }>
      }
      expect(resumedAttempt).toMatchObject({
        attemptId: originalAttempt.attemptId,
        revision: saved.json().revision,
      })
      expect(resumedAttempt.questions[0]).toMatchObject({ index: 0, selectedOptionId, revision: saved.json().revision })
    }
    expect(withoutServerNow(resumed[1]!.json())).toEqual(withoutServerNow(resumed[0]!.json()))
    expect(await prisma.courseAssessmentAttempt.count({ where: { userId: owner.id, courseId, lessonId, status: 'IN_PROGRESS' } })).toBe(1)
    const startMutations = await prisma.courseAssessmentMutation.findMany({
      where: { userId: owner.id, kind: 'START', idempotencyKey: { in: [originalKey, ...resumeKeys] } },
      orderBy: { createdAt: 'asc' },
    })
    expect(startMutations).toHaveLength(3)
    expect(startMutations.every((mutation) => mutation.attemptId === originalAttempt.attemptId)).toBe(true)
    for (const mutation of startMutations.filter((item) => resumeKeys.includes(item.idempotencyKey))) {
      const outcome = mutation.canonicalOutcome as {
        attemptId: string
        revision: number
        questions: Array<{ index: number; selectedOptionId: string | null; revision: number }>
      }
      expect(outcome).toMatchObject({ attemptId: originalAttempt.attemptId, revision: saved.json().revision })
      expect(outcome.questions[0]).toMatchObject({ index: 0, selectedOptionId, revision: saved.json().revision })
    }

    const foreignUser = await start(instance, other.accessToken)
    expect(foreignUser.statusCode, foreignUser.body).toBe(201)
    expect(foreignUser.json().attemptId).not.toBe(originalAttempt.attemptId)
    const differentLesson = await start(instance, owner.accessToken, randomUUID(), 'hsk1-lesson-02')
    expect(differentLesson.statusCode, differentLesson.body).toBe(201)
    expect(differentLesson.json().attemptId).not.toBe(originalAttempt.attemptId)
    const checkpoint = await startCheckpoint(instance, owner.accessToken)
    expect(checkpoint.statusCode, checkpoint.body).toBe(201)
    expect(checkpoint.json().attemptId).not.toBe(originalAttempt.attemptId)
  }, 30_000)

  it('starts a fresh attempt under a new key after the canonical attempt is submitted', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'assessment-submitted-not-resumed')
    await enroll(instance, learner.accessToken)
    const started = await start(instance, learner.accessToken)
    const attempt = started.json() as {
      attemptId: string
      revision: number
      questions: Array<{ index: number; options: Array<{ id: string }> }>
    }
    let revision = attempt.revision
    for (const question of attempt.questions) {
      const answer = await instance.inject({
        method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${question.index}`,
        headers: { ...auth(learner.accessToken), 'idempotency-key': randomUUID() },
        payload: { expectedRevision: revision, selectedOptionId: question.options[0]!.id },
      })
      expect(answer.statusCode, answer.body).toBe(200)
      revision = answer.json().revision as number
    }
    const submitted = await instance.inject({
      method: 'POST', url: `/api/v1/course-assessments/${attempt.attemptId}/submit`,
      headers: { ...auth(learner.accessToken), 'idempotency-key': randomUUID() }, payload: {},
    })
    expect(submitted.statusCode, submitted.body).toBe(200)

    const fresh = await start(instance, learner.accessToken, randomUUID())
    expect(fresh.statusCode, fresh.body).toBe(201)
    expect(fresh.json()).toMatchObject({ status: 'IN_PROGRESS', revision: 0 })
    expect(fresh.json().attemptId).not.toBe(attempt.attemptId)
    expect(await prisma.courseAssessmentAttempt.count({ where: { userId: learner.id, courseId, lessonId } })).toBe(2)
  }, 30_000)

  it.each(['hsk1-checkpoint-01', 'hsk1-checkpoint-02', 'hsk1-checkpoint-03'] as const)('keeps %s lifecycle idempotent, isolated, review-safe, and separate from lesson scores', async (checkpointId) => {
    const instance = await app()
    const suffix = checkpointId.slice(-2)
    const owner = await registerLearner(instance, `checkpoint-${suffix}-lifecycle-owner`)
    const other = await registerLearner(instance, `checkpoint-${suffix}-lifecycle-other`)
    await enroll(instance, owner.accessToken)
    const progressBefore = await prisma.lessonProgress.findFirstOrThrow({ where: { userId: owner.id, courseId, lessonId } })
    await prisma.lessonProgress.update({ where: { id: progressBefore.id }, data: { latestScore: 33, bestScore: 33, attemptCount: 2 } })
    const earlierCheckpointHistories: Array<{ attemptId: string; attemptSnapshot: string; studyHistorySnapshot: string }> = []
    const earlierCheckpointIds = checkpointId === 'hsk1-checkpoint-02'
      ? ['hsk1-checkpoint-01']
      : checkpointId === 'hsk1-checkpoint-03'
        ? ['hsk1-checkpoint-01', 'hsk1-checkpoint-02']
        : []
    for (const earlierCheckpointId of earlierCheckpointIds) {
      const earlierStarted = await startCheckpoint(instance, owner.accessToken, randomUUID(), earlierCheckpointId)
      expect(earlierStarted.statusCode, earlierStarted.body).toBe(201)
      const earlierAttempt = earlierStarted.json() as {
        attemptId: string; revision: number
        questions: Array<{ index: number; options: Array<{ id: string }> }>
      }
      const earlierStored = await prisma.courseAssessmentAttempt.findUniqueOrThrow({ where: { id: earlierAttempt.attemptId } })
      const earlierPrivateQuestions = earlierStored.questionSnapshot as Array<{ correctOptionId: string }>
      let earlierRevision = earlierAttempt.revision
      for (const question of earlierAttempt.questions) {
        const answer = await instance.inject({
          method: 'PUT', url: `/api/v1/course-assessments/${earlierAttempt.attemptId}/answers/${question.index}`,
          headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() },
          payload: { expectedRevision: earlierRevision, selectedOptionId: earlierPrivateQuestions[question.index]!.correctOptionId },
        })
        expect(answer.statusCode, answer.body).toBe(200)
        earlierRevision = answer.json().revision as number
      }
      const earlierSubmitted = await instance.inject({
        method: 'POST', url: `/api/v1/course-assessments/${earlierAttempt.attemptId}/submit`,
        headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() }, payload: {},
      })
      expect(earlierSubmitted.statusCode, earlierSubmitted.body).toBe(200)
      const earlierAttemptSnapshot = await checkpointAttemptSnapshot(earlierAttempt.attemptId)
      expect(earlierAttemptSnapshot).toMatchObject({ status: 'SUBMITTED', score: 100, resultSnapshot: expect.any(Object) })
      earlierCheckpointHistories.push({
        attemptId: earlierAttempt.attemptId,
        attemptSnapshot: JSON.stringify(earlierAttemptSnapshot),
        studyHistorySnapshot: JSON.stringify(await assessmentStudyHistory(owner.id, earlierAttempt.attemptId)),
      })
    }

    const startKey = randomUUID()
    const started = await startCheckpoint(instance, owner.accessToken, startKey, checkpointId)
    expect(started.statusCode, started.body).toBe(201)
    const replayedStart = await startCheckpoint(instance, owner.accessToken, startKey, checkpointId)
    expect(replayedStart.statusCode, replayedStart.body).toBe(201)
    expect(withoutServerNow(replayedStart.json())).toEqual(withoutServerNow(started.json()))
    const changedStart = await start(instance, owner.accessToken, startKey)
    expectError(changedStart, 409, 'IDEMPOTENCY_CONFLICT')

    const attempt = started.json() as { attemptId: string; revision: number; questions: Array<{ index: number; options: Array<{ id: string }> }> }
    const stored = await prisma.courseAssessmentAttempt.findUniqueOrThrow({ where: { id: attempt.attemptId } })
    const privateQuestions = stored.questionSnapshot as Array<{ index: number; lessonId: string; sourceDeckId: string | null; sourceCardId: string | null; correctOptionId: string; options: Array<{ id: string }> }>
    const reviewQuestion = privateQuestions.find((question) => question.sourceDeckId && question.sourceCardId)
    if (!reviewQuestion?.sourceDeckId || !reviewQuestion.sourceCardId) throw new Error('checkpoint review fixture missing')
    await prisma.deck.create({ data: { id: reviewQuestion.sourceDeckId, ownerId: owner.id, title: 'Checkpoint source deck', visibility: 'PUBLIC', isOfficialSeed: true } })
    await prisma.card.create({ data: { id: reviewQuestion.sourceCardId, deckId: reviewQuestion.sourceDeckId, position: 1, hanzi: 'å¤', pinyin: 'fu', meaningVi: 'review' } })

    const first = attempt.questions[0]!
    const firstPrivate = privateQuestions[0]!
    const firstWrong = first.options.find((option) => option.id !== firstPrivate.correctOptionId)!
    const answerKey = randomUUID()
    const answered = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': answerKey },
      payload: { expectedRevision: attempt.revision, selectedOptionId: firstWrong.id },
    })
    expect(answered.statusCode, answered.body).toBe(200)
    const answerReplay = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': answerKey },
      payload: { expectedRevision: attempt.revision, selectedOptionId: firstWrong.id },
    })
    expect(withoutServerNow(answerReplay.json())).toEqual(withoutServerNow(answered.json()))
    const changedAnswer = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': answerKey },
      payload: { expectedRevision: attempt.revision, selectedOptionId: first.options.find((option) => option.id !== firstWrong.id)!.id },
    })
    expectError(changedAnswer, 409, 'IDEMPOTENCY_CONFLICT')
    const staleAnswer = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() },
      payload: { expectedRevision: attempt.revision, selectedOptionId: firstWrong.id },
    })
    expectError(staleAnswer, 409, 'COURSE_ASSESSMENT_STALE')

    let revision = answered.json().revision as number
    for (const question of attempt.questions.slice(1)) {
      const privateQuestion = privateQuestions[question.index]!
      const selectedOptionId = question.index === reviewQuestion.index
        ? question.options.find((option) => option.id !== privateQuestion.correctOptionId)!.id
        : privateQuestion.correctOptionId
      const response = await instance.inject({
        method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${question.index}`,
        headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() },
        payload: { expectedRevision: revision, selectedOptionId },
      })
      expect(response.statusCode, response.body).toBe(200)
      revision = response.json().revision as number
    }

    const submitKey = randomUUID()
    const [submitted, concurrentReplay] = await Promise.all([0, 1].map(() => instance.inject({
      method: 'POST', url: `/api/v1/course-assessments/${attempt.attemptId}/submit`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': submitKey }, payload: {},
    })))
    expect(submitted.statusCode, submitted.body).toBe(200)
    expect(concurrentReplay.statusCode, concurrentReplay.body).toBe(200)
    expect(withoutServerNow(concurrentReplay.json())).toEqual(withoutServerNow(submitted.json()))
    expect(JSON.stringify(submitted.json())).not.toMatch(/sourceQuestionId|sourceCardId|sourceDeckId|sourcePath|private|[A-Z]:\\/i)
    const retry = await instance.inject({
      method: 'POST', url: `/api/v1/course-assessments/${attempt.attemptId}/submit`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() }, payload: {},
    })
    expect(retry.statusCode, retry.body).toBe(200)
    expect(withoutServerNow(retry.json())).toEqual(withoutServerNow(submitted.json()))

    expect(await prisma.reviewState.count({ where: { userId: owner.id, cardId: reviewQuestion.sourceCardId } })).toBe(1)
    const expectedStudyAttemptCount = earlierCheckpointHistories.length * 20 + (checkpointId === 'hsk1-checkpoint-03' ? 40 : 20)
    expect(await prisma.studyAttempt.count({ where: { userId: owner.id, mode: 'COURSE' } })).toBe(expectedStudyAttemptCount)
    expect(await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).toMatchObject({ currentStreak: 1 })
    expect(await prisma.lessonProgress.findUniqueOrThrow({ where: { id: progressBefore.id } })).toMatchObject({ latestScore: 33, bestScore: 33, attemptCount: 2 })
    expect(await prisma.courseAssessmentAttempt.findUniqueOrThrow({ where: { id: attempt.attemptId } })).toMatchObject({ kind: 'CHECKPOINT', checkpointId, lessonId: null })
    for (const earlierCheckpointHistory of earlierCheckpointHistories) {
      expect(JSON.stringify(await checkpointAttemptSnapshot(earlierCheckpointHistory.attemptId))).toBe(earlierCheckpointHistory.attemptSnapshot)
      expect(JSON.stringify(await assessmentStudyHistory(owner.id, earlierCheckpointHistory.attemptId))).toBe(earlierCheckpointHistory.studyHistorySnapshot)
    }

    const foreign = await instance.inject({ method: 'GET', url: `/api/v1/course-assessments/${attempt.attemptId}/result`, headers: auth(other.accessToken) })
    expectError(foreign, 404, 'COURSE_ASSESSMENT_NOT_FOUND')
    await prisma.user.delete({ where: { id: owner.id } })
    const deleted = await instance.inject({ method: 'GET', url: `/api/v1/course-assessments/${attempt.attemptId}/result`, headers: auth(owner.accessToken) })
    expectError(deleted, 404, 'COURSE_ASSESSMENT_NOT_FOUND')
  })

  it.each([
    [14, 70, 'COMPLETED'],
    [16, 80, 'MASTERED'],
  ] as const)('scores Checkpoint 1 at the applicable %i/20 boundary', async (correctCount, score, lessonStatus) => {
    const instance = await app()
    const learner = await registerLearner(instance, `checkpoint-boundary-${score}`)
    await enroll(instance, learner.accessToken)
    const started = await startCheckpoint(instance, learner.accessToken)
    const attempt = started.json() as { attemptId: string; revision: number; questions: Array<{ index: number; options: Array<{ id: string }> }> }
    const stored = await prisma.courseAssessmentAttempt.findUniqueOrThrow({ where: { id: attempt.attemptId } })
    const privateQuestions = stored.questionSnapshot as Array<{ correctOptionId: string }>
    let revision = attempt.revision
    for (const question of attempt.questions) {
      const correctOptionId = privateQuestions[question.index]!.correctOptionId
      const selectedOptionId = question.index < correctCount ? correctOptionId : question.options.find((option) => option.id !== correctOptionId)!.id
      const response = await instance.inject({
        method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${question.index}`,
        headers: { ...auth(learner.accessToken), 'idempotency-key': randomUUID() },
        payload: { expectedRevision: revision, selectedOptionId },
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
  })

  it('keeps answers private until submit and makes lifecycle mutations replay-safe', async () => {
    const instance = await app()
    const owner = await registerLearner(instance, 'assessment-owner')
    const other = await registerLearner(instance, 'assessment-other')
    await enroll(instance, owner.accessToken)
    const startKey = randomUUID()
    const started = await start(instance, owner.accessToken, startKey)
    expect(started.statusCode, started.body).toBe(201)
    expect(noPrivateAssessmentMaterial(started.json())).toBe(true)
    expect(started.json().questions).toHaveLength(4)
    expect(JSON.stringify(started.json())).not.toMatch(/checkpoint-question|checkpointQuestionBank/i)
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
    const privateQuestions = privateSnapshot.questionSnapshot as unknown as Array<{ index: number; correctOptionId: string }>
    const correctOptionByIndex = new Map(privateQuestions.map((question) => [question.index, question.correctOptionId]))

    const answerKey = randomUUID()
    const first = attempt.questions[0]
    const firstCorrectOptionId = correctOptionByIndex.get(first.index)
    if (!firstCorrectOptionId) throw new Error('Private assessment snapshot omitted its correct option')
    const firstIncorrectOptionId = first.options.find((option) => option.id !== firstCorrectOptionId)?.id
    if (!firstIncorrectOptionId) throw new Error('Assessment question omitted a distinct incorrect option')
    const answered = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': answerKey },
      payload: { expectedRevision: attempt.revision, selectedOptionId: firstCorrectOptionId },
    })
    expect(answered.statusCode, answered.body).toBe(200)
    expect(answered.headers['cache-control']).toBe('private, no-store')
    expect(noPrivateAssessmentMaterial(answered.json())).toBe(true)

    const replay = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': answerKey },
      payload: { expectedRevision: attempt.revision, selectedOptionId: firstCorrectOptionId },
    })
    expect(replay.statusCode, replay.body).toBe(200)
    const conflict = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': answerKey },
      payload: { expectedRevision: attempt.revision, selectedOptionId: firstIncorrectOptionId },
    })
    expectError(conflict, 409, 'IDEMPOTENCY_CONFLICT')
    expect(conflict.headers['cache-control']).toBe('private, no-store')
    const stale = await instance.inject({
      method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${first.index}`,
      headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() },
      payload: { expectedRevision: attempt.revision, selectedOptionId: firstCorrectOptionId },
    })
    expectError(stale, 409, 'COURSE_ASSESSMENT_STALE')
    expect(stale.headers['cache-control']).toBe('private, no-store')

    let revision = answered.json().revision as number
    for (const question of attempt.questions.slice(1)) {
      const correctOptionId = correctOptionByIndex.get(question.index)
      if (!correctOptionId) throw new Error('Private assessment snapshot omitted its correct option')
      const response = await instance.inject({
        method: 'PUT', url: `/api/v1/course-assessments/${attempt.attemptId}/answers/${question.index}`,
        headers: { ...auth(owner.accessToken), 'idempotency-key': randomUUID() },
        payload: { expectedRevision: revision, selectedOptionId: correctOptionId },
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
    const privateSnapshot = await prisma.courseAssessmentAttempt.findUniqueOrThrow({ where: { id: attempt.attemptId } })
    const privateQuestions = privateSnapshot.questionSnapshot as unknown as Array<{ index: number; correctOptionId: string }>
    const correctOptionByIndex = new Map(privateQuestions.map((question) => [question.index, question.correctOptionId]))
    let revision = attempt.revision
    for (const question of attempt.questions) {
      const correctOptionId = correctOptionByIndex.get(question.index)
      if (!correctOptionId) throw new Error('Private assessment snapshot omitted its correct option')
      const selectedOptionId = question.index === 0
        ? question.options.find((option) => option.id !== correctOptionId)?.id
        : question.options[0]?.id
      if (!selectedOptionId) throw new Error('Assessment question omitted a selectable option')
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

  it('replays lesson starts persisted with the pre-checkpoint request hash', async () => {
    const instance = await app()
    const learner = await registerLearner(instance, 'assessment-legacy-start-hash')
    await enroll(instance, learner.accessToken)
    const key = randomUUID()
    const started = await start(instance, learner.accessToken)
    expect(started.statusCode, started.body).toBe(201)
    const legacyHash = createHash('sha256')
      .update('hanzi-course-assessment:v1\0start\0')
      .update(canonicalJson({ userId: learner.id, courseId, lessonId }))
      .digest('hex')
    await prisma.courseAssessmentMutation.create({
      data: {
        userId: learner.id,
        attemptId: started.json().attemptId,
        kind: 'START',
        questionIndex: null,
        idempotencyKey: key,
        requestHash: legacyHash,
        canonicalStatus: 201,
        canonicalOutcome: withoutServerNow(started.json()),
      },
    })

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

async function checkpointAttemptSnapshot(attemptId: string) {
  return prisma.courseAssessmentAttempt.findUniqueOrThrow({
    where: { id: attemptId },
    include: {
      answers: { orderBy: { questionIndex: 'asc' } },
      mutations: { orderBy: { id: 'asc' } },
    },
  })
}

async function assessmentStudyHistory(userId: string, attemptId: string) {
  const attempts = await prisma.studyAttempt.findMany({
    where: { userId, mode: 'COURSE' },
    orderBy: { id: 'asc' },
  })
  return attempts.filter((attempt) => (
    (attempt.metadata as { assessmentAttemptId?: string }).assessmentAttemptId === attemptId
  ))
}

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
