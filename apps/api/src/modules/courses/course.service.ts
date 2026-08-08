import type {
  CourseCatalogResponse,
  CourseAssessmentAnswerResponse,
  CourseAssessmentAttemptResponse,
  CourseAssessmentResultResponse,
  CourseDetailResponse,
  CourseLessonResponse,
  CourseProgressResponse,
  SaveLessonStepInput,
  SaveCourseAssessmentAnswerInput,
} from '@hanzi/shared'
import { lessonStatusForScore } from '@hanzi/shared'
import type { PrivateCourse, PrivateLesson } from '@hanzi/course-content'
import { createHash } from 'node:crypto'
import { AppError } from '../../errors.js'
import { Prisma } from '../../generated/prisma/client.js'
import type { Clock } from '../study/clock.js'
import { canonicalJson } from '../study/study.service.js'
import { presentCourseCatalog, presentCourseDetail, presentCourseLesson } from './course.presenter.js'
import { CourseRepository } from './course.repository.js'
import { CourseAssessmentService } from './course-assessment.js'
import { bindCourseEnrollment } from './course-version.js'

export type CourseCatalogItem = {
  id: string
  version: number
  title: string
  lessonCount: number
}

export type CourseContentProvider = {
  listCourses(): CourseCatalogItem[]
  getCourse(courseId: string): PrivateCourse | null
  getLesson(courseId: string, lessonId: string): PrivateLesson | null
}

export class InMemoryCourseContentProvider implements CourseContentProvider {
  constructor(private readonly courses: readonly PrivateCourse[]) {}

  listCourses(): CourseCatalogItem[] {
    return this.courses.map((course) => ({
      id: course.id,
      version: course.version,
      title: course.title,
      lessonCount: course.lessons.length,
    }))
  }

  getCourse(courseId: string): PrivateCourse | null {
    return this.courses.find((course) => course.id === courseId) ?? null
  }

  getLesson(courseId: string, lessonId: string): PrivateLesson | null {
    return this.getCourse(courseId)?.lessons.find((lesson) => lesson.id === lessonId) ?? null
  }
}

export class CourseService {
  private readonly assessments: CourseAssessmentService

  constructor(
    private readonly content: CourseContentProvider,
    private readonly repository: CourseRepository,
    private readonly clock: Clock,
  ) {
    this.assessments = new CourseAssessmentService(content, repository, clock)
  }

  async listCourses(userId: string): Promise<CourseCatalogResponse> {
    await this.requireUser(userId)
    return presentCourseCatalog(this.content.listCourses())
  }

  async getCourse(userId: string, courseId: string): Promise<CourseDetailResponse> {
    await this.requireUser(userId)
    const course = this.content.getCourse(courseId)
    if (!course) courseNotFound()
    return presentCourseDetail(course)
  }

  async getLesson(userId: string, courseId: string, lessonId: string): Promise<CourseLessonResponse> {
    await this.requireUser(userId)
    const course = this.content.getCourse(courseId)
    if (!course) courseNotFound()
    const lesson = this.content.getLesson(courseId, lessonId)
    if (!lesson) courseLessonNotFound()
    return presentCourseLesson(course, lesson)
  }

  async enroll(userId: string, courseId: string): Promise<CourseProgressResponse> {
    const course = this.requireCourse(courseId)
    const firstLesson = course.lessons[0]
    const firstStep = firstLesson?.steps[0]
    if (!firstLesson || !firstStep) courseNotFound()
    const now = this.clock.now()
    return this.repository.transaction(async (transaction) => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      const bound = await bindCourseEnrollment(this.repository, transaction, userId, course)
      if (!bound) {
        const enrollment = await this.repository.createEnrollment(transaction, {
          userId,
          courseId,
          courseVersion: course.version,
          status: 'IN_PROGRESS',
          currentLessonId: firstLesson.id,
          currentStepId: firstStep.id,
          startedAt: now,
          completedAt: null,
        })
        await this.repository.createLessonProgress(transaction, {
          userId,
          courseId,
          courseVersion: course.version,
          lessonVersion: firstLesson.version,
          lessonId: firstLesson.id,
          status: 'IN_PROGRESS',
          currentStepId: firstStep.id,
          startedAt: now,
          completedAt: null,
        })
        const created = await this.repository.findProgressInTransaction(transaction, userId, courseId)
        if (!created || created.id !== enrollment.id) internalError()
        return presentProgress(created, course.checkpoints, now)
      }
      const existing = await this.repository.findProgressInTransaction(transaction, userId, courseId)
      if (!existing || existing.id !== bound.id || existing.courseVersion !== course.version) enrollmentNotFound()
      return presentProgress(existing, course.checkpoints, now)
    })
  }

  async getProgress(userId: string, courseId: string): Promise<CourseProgressResponse> {
    const course = this.requireCourse(courseId)
    const now = this.clock.now()
    return this.repository.transaction(async (transaction) => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      const enrollment = await bindCourseEnrollment(this.repository, transaction, userId, course)
      if (!enrollment) enrollmentNotFound()
      const progress = await this.repository.findProgressInTransaction(transaction, userId, courseId)
      if (!progress || progress.id !== enrollment.id || progress.courseVersion !== course.version) enrollmentNotFound()
      return presentProgress(progress, course.checkpoints, now)
    })
  }

  async saveStep(
    userId: string,
    courseId: string,
    lessonId: string,
    stepId: string,
    idempotencyKey: string,
    input: SaveLessonStepInput,
  ): Promise<CourseProgressResponse> {
    const course = this.requireCourse(courseId)
    const lesson = course.lessons.find((item) => item.id === lessonId)
    if (!lesson) courseLessonNotFound()
    const stepIndex = lesson.steps.findIndex((item) => item.id === stepId)
    if (stepIndex < 0) courseStepNotFound()
    const nextStepId = lesson.steps[Math.min(stepIndex + 1, lesson.steps.length - 1)].id
    const normalizedKey = idempotencyKey.toLowerCase()
    const requestHash = courseProgressRequestHash({ userId, courseId, courseVersion: course.version, lessonId, lessonVersion: lesson.version, stepId, input })
    const now = this.clock.now()

    return this.repository.transaction(async (transaction) => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      const enrollment = await bindCourseEnrollment(this.repository, transaction, userId, course)
      if (!enrollment) enrollmentNotFound()
      let progressLock = await this.repository.lockLessonProgress(transaction, userId, courseId, lessonId)
      if (!progressLock) {
        progressLock = await this.repository.createLessonProgress(transaction, {
          userId,
          courseId,
          courseVersion: course.version,
          lessonVersion: lesson.version,
          lessonId,
          status: 'IN_PROGRESS',
          currentStepId: lesson.steps[0]!.id,
          startedAt: now,
          completedAt: null,
        })
      }
      await this.repository.lockStepProgress(transaction, progressLock.id, stepId)
      const existing = await this.repository.findMutationByKey(transaction, userId, normalizedKey)
      if (existing) {
        if (existing.requestHash !== requestHash) idempotencyConflict()
        if (existing.lessonProgressId !== progressLock.id || existing.stepId !== stepId || existing.canonicalStatus !== 200) internalError()
        const cutoff = legacyCheckpointCutoff(existing.canonicalOutcome)
        const attempts = cutoff
          ? await this.repository.findCheckpointAttemptsThrough(transaction, userId, courseId, cutoff)
          : []
        return parseStoredProgress(existing.canonicalOutcome, course.checkpoints, attempts, cutoff)
      }
      const progress = await this.repository.findLessonProgress(transaction, progressLock.id)
      if (!progress || progress.courseVersion !== course.version || progress.lessonVersion !== lesson.version) {
        enrollmentNotFound()
      }
      if (input.expectedRevision !== progress.revision) courseProgressStale()

      const nextRevision = progress.revision + 1
      await this.repository.upsertStep(transaction, {
        lessonProgressId: progress.id,
        stepId,
        completed: input.completed,
        score: input.score ?? null,
        state: input.state as Prisma.InputJsonObject,
        now,
      })
      await this.repository.advanceProgress(transaction, progress.id, {
        currentStepId: input.completed ? nextStepId : stepId,
        revision: nextRevision,
      })
      await this.repository.advanceEnrollment(transaction, enrollment.id, {
        currentLessonId: lessonId,
        currentStepId: input.completed ? nextStepId : stepId,
      })
      const response = await this.repository.findProgressInTransaction(transaction, userId, courseId)
      if (!response) internalError()
      const canonical = presentProgress(response, course.checkpoints, now)
      await this.repository.createMutation(transaction, {
        userId,
        lessonProgressId: progress.id,
        stepId,
        idempotencyKey: normalizedKey,
        requestHash,
        canonicalStatus: 200,
        canonicalOutcome: canonical as unknown as Prisma.InputJsonObject,
      })
      return canonical
    })
  }

  startAssessment(userId: string, courseId: string, lessonId: string, idempotencyKey: string): Promise<CourseAssessmentAttemptResponse> {
    return this.assessments.start(userId, courseId, lessonId, idempotencyKey)
  }

  startCheckpointAssessment(userId: string, courseId: string, checkpointId: string, idempotencyKey: string): Promise<CourseAssessmentAttemptResponse> {
    return this.assessments.startCheckpoint(userId, courseId, checkpointId, idempotencyKey)
  }

  saveAssessmentAnswer(
    userId: string,
    attemptId: string,
    questionIndex: number,
    idempotencyKey: string,
    input: SaveCourseAssessmentAnswerInput,
  ): Promise<CourseAssessmentAnswerResponse> {
    return this.assessments.answer(userId, attemptId, questionIndex, idempotencyKey, input)
  }

  submitAssessment(userId: string, attemptId: string, idempotencyKey: string): Promise<CourseAssessmentResultResponse> {
    return this.assessments.submit(userId, attemptId, idempotencyKey)
  }

  getAssessmentResult(userId: string, attemptId: string): Promise<CourseAssessmentResultResponse> {
    return this.assessments.result(userId, attemptId)
  }

  private async requireUser(userId: string): Promise<void> {
    if (!await this.repository.findUser(userId)) {
      throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required')
    }
  }

  private requireCourse(courseId: string): PrivateCourse {
    const course = this.content.getCourse(courseId)
    if (!course) courseNotFound()
    return course
  }
}

export function courseProgressRequestHash(value: {
  userId: string
  courseId: string
  courseVersion: number
  lessonId: string
  lessonVersion: number
  stepId: string
  input: SaveLessonStepInput
}): string {
  return createHash('sha256')
    .update('hanzi-course-progress:v1\0PUT /api/v1/courses/:courseId/lessons/:lessonId/steps/:stepId/progress\0')
    .update(`${value.userId}\0${value.courseId}\0${value.courseVersion}\0${value.lessonId}\0${value.lessonVersion}\0${value.stepId}\0${value.input.expectedRevision}\0`)
    .update(canonicalJson({ completed: value.input.completed, score: value.input.score ?? null, state: value.input.state }))
    .digest('hex')
}

type CheckpointAttemptProjection = {
  id: string
  checkpointId: string | null
  status: 'IN_PROGRESS' | 'SUBMITTED'
  score: number | null
  startedAt: Date
  submittedAt: Date | null
}

function presentProgress(progress: {
  courseId: string
  courseVersion: number
  id: string
  status: 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED'
  currentLessonId: string | null
  currentStepId: string | null
  startedAt: Date
  completedAt: Date | null
  lessons: Array<{
    lessonId: string
    status: 'NOT_STARTED' | 'IN_PROGRESS' | 'NEEDS_REVIEW' | 'COMPLETED' | 'MASTERED'
    currentStepId: string
    latestScore: number | null
    bestScore: number | null
    attemptCount: number
    studySeconds: number
    revision: number
    startedAt: Date
    completedAt: Date | null
    steps: Array<{
      stepId: string
      completed: boolean
      score: number | null
      state: Prisma.JsonValue
      startedAt: Date
      completedAt: Date | null
    }>
  }>
  checkpointAttempts: CheckpointAttemptProjection[]
}, checkpoints: readonly { id: string; order: number }[], now: Date): CourseProgressResponse {
  return {
    courseId: progress.courseId,
    courseVersion: progress.courseVersion,
    enrollment: {
      id: progress.id,
      status: progress.status,
      currentLessonId: progress.currentLessonId,
      currentStepId: progress.currentStepId,
      startedAt: progress.startedAt.toISOString(),
      completedAt: progress.completedAt?.toISOString() ?? null,
    },
    lessons: progress.lessons.map((lesson) => ({
      lessonId: lesson.lessonId,
      status: lesson.status,
      currentStepId: lesson.currentStepId,
      latestScore: lesson.latestScore,
      bestScore: lesson.bestScore,
      attemptCount: lesson.attemptCount,
      studySeconds: lesson.studySeconds,
      revision: lesson.revision,
      startedAt: lesson.startedAt.toISOString(),
      completedAt: lesson.completedAt?.toISOString() ?? null,
      steps: lesson.steps.map((step) => ({
        stepId: step.stepId,
        completed: step.completed,
        score: step.score,
        state: step.state as CourseProgressResponse['lessons'][number]['steps'][number]['state'],
        startedAt: step.startedAt.toISOString(),
        completedAt: step.completedAt?.toISOString() ?? null,
      })),
    })),
    checkpoints: presentCheckpointProgress(checkpoints, progress.checkpointAttempts),
    serverNow: now.toISOString(),
  }
}

function presentCheckpointProgress(
  checkpoints: readonly { id: string; order: number }[],
  checkpointAttempts: CheckpointAttemptProjection[],
): CourseProgressResponse['checkpoints'] {
  return checkpoints.toSorted((left, right) => left.order - right.order).map((checkpoint) => {
      const attempts = checkpointAttempts.filter((attempt) => attempt.checkpointId === checkpoint.id)
      const newestAttempt = attempts[0] ?? null
      const submitted = attempts
        .filter((attempt): attempt is typeof attempt & { status: 'SUBMITTED'; score: number; submittedAt: Date } => (
          attempt.status === 'SUBMITTED' && attempt.score !== null && attempt.submittedAt !== null
        ))
        .toSorted((left, right) => right.submittedAt.getTime() - left.submittedAt.getTime() || right.id.localeCompare(left.id))
      const latestSubmitted = submitted[0] ?? null
      return {
        checkpointId: checkpoint.id,
        state: !newestAttempt
          ? 'NOT_STARTED'
          : newestAttempt.status === 'IN_PROGRESS'
            ? 'IN_PROGRESS'
            : latestSubmitted
              ? lessonStatusForScore(latestSubmitted.score)
              : 'NOT_STARTED',
        latestScore: latestSubmitted?.score ?? null,
        bestScore: submitted.length ? Math.max(...submitted.map((attempt) => attempt.score)) : null,
        attemptCount: submitted.length,
        latestSubmittedAttemptId: latestSubmitted?.id ?? null,
        latestStartedAt: newestAttempt?.startedAt.toISOString() ?? null,
        latestSubmittedAt: latestSubmitted?.submittedAt.toISOString() ?? null,
      }
    })
}

function legacyCheckpointCutoff(value: Prisma.JsonValue): Date | null {
  if (!value || Array.isArray(value) || typeof value !== 'object') internalError()
  if ('checkpoints' in value) {
    if (!Array.isArray(value.checkpoints)) internalError()
    return null
  }
  if (typeof value.serverNow !== 'string') internalError()
  const cutoff = new Date(value.serverNow)
  if (Number.isNaN(cutoff.getTime())) internalError()
  return cutoff
}

function parseStoredProgress(
  value: Prisma.JsonValue,
  checkpoints: readonly { id: string; order: number }[],
  checkpointAttempts: CheckpointAttemptProjection[],
  cutoff: Date | null,
): CourseProgressResponse {
  if (!value || Array.isArray(value) || typeof value !== 'object') internalError()
  if ('checkpoints' in value) {
    if (!Array.isArray(value.checkpoints)) internalError()
    return value as unknown as CourseProgressResponse
  }
  if (!cutoff) internalError()
  const historicalAttempts = checkpointAttempts.map((attempt) => (
    attempt.submittedAt && attempt.submittedAt.getTime() <= cutoff.getTime()
      ? attempt
      : { ...attempt, status: 'IN_PROGRESS' as const, score: null, submittedAt: null }
  ))
  return {
    ...(value as unknown as Omit<CourseProgressResponse, 'checkpoints'>),
    checkpoints: presentCheckpointProgress(checkpoints, historicalAttempts),
  }
}

function courseNotFound(): never {
  throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found')
}

function courseLessonNotFound(): never {
  throw new AppError(404, 'COURSE_LESSON_NOT_FOUND', 'Course lesson not found')
}
function courseStepNotFound(): never { throw new AppError(404, 'COURSE_STEP_NOT_FOUND', 'Course step not found') }
function enrollmentNotFound(): never { throw new AppError(404, 'COURSE_ENROLLMENT_NOT_FOUND', 'Course enrollment not found') }
function courseProgressStale(): never { throw new AppError(409, 'COURSE_PROGRESS_STALE', 'Course progress revision is stale') }
function idempotencyConflict(): never { throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was reused with a different request') }
function authRequired(): never { throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required') }
function internalError(): never { throw new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred') }
