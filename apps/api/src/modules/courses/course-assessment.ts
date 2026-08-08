import {
  type CourseAssessmentAnswerResponse,
  type CourseAssessmentAttemptResponse,
  type CourseAssessmentResultResponse,
  lessonStatusForScore,
  type LessonProgressStatus,
  type SaveCourseAssessmentAnswerInput,
} from '@hanzi/shared'
import type { PrivateCheckpoint, PrivateLesson } from '@hanzi/course-content'
import { createHash, randomUUID } from 'node:crypto'
import { AppError } from '../../errors.js'
import { Prisma } from '../../generated/prisma/client.js'
import { calculateStreakUpdate, type Clock } from '../study/clock.js'
import { canonicalJson } from '../study/study.service.js'
import type { CourseContentProvider } from './course.service.js'
import { CourseRepository } from './course.repository.js'
import { bindCourseEnrollment } from './course-version.js'

type PrivateQuestionSnapshot = {
  id: string
  index: number
  sourceQuestionId: string
  lessonId: string | null
  kind: 'LISTENING' | 'READING' | 'VOCABULARY' | 'GRAMMAR'
  prompt: string
  audio: Array<{ id: string; url: string }>
  options: Array<{ id: string; sourceOptionId: string; text: string }>
  correctOptionId: string
  explanation: string
  sourceDeckId: string | null
  sourceCardId: string | null
}

type AttemptRecord = {
  id: string
  courseId: string
  courseVersion: number
  lessonVersion: number | null
  lessonId: string | null
  checkpointId: string | null
  kind: 'LESSON' | 'CHECKPOINT'
  status: 'IN_PROGRESS' | 'SUBMITTED'
  revision: number
  startedAt: Date
  submittedAt: Date | null
  questionSnapshot: Prisma.JsonValue
  resultSnapshot?: Prisma.JsonValue | null
  answers: Array<{ questionIndex: number; selectedOptionId: string | null; revision: number; answeredAt: Date | null; isCorrect?: boolean | null }>
}

type WithoutServerNow<T> = T extends unknown ? Omit<T, 'serverNow'> : never
type CanonicalAttempt = WithoutServerNow<CourseAssessmentAttemptResponse>
type CanonicalAnswer = WithoutServerNow<CourseAssessmentAnswerResponse>
type CanonicalResult = WithoutServerNow<CourseAssessmentResultResponse>
type AssessmentPublicIdIssuer = (namespace: string, ...parts: string[]) => string

export class CourseAssessmentService {
  constructor(
    private readonly content: CourseContentProvider,
    private readonly repository: CourseRepository,
    private readonly clock: Clock,
  ) {}

  start(userId: string, courseId: string, lessonId: string, idempotencyKey: string): Promise<CourseAssessmentAttemptResponse> {
    return this.startTarget(userId, courseId, { kind: 'LESSON', lessonId }, idempotencyKey)
  }

  startCheckpoint(userId: string, courseId: string, checkpointId: string, idempotencyKey: string): Promise<CourseAssessmentAttemptResponse> {
    return this.startTarget(userId, courseId, { kind: 'CHECKPOINT', checkpointId }, idempotencyKey)
  }

  private async startTarget(
    userId: string,
    courseId: string,
    target: { kind: 'LESSON'; lessonId: string } | { kind: 'CHECKPOINT'; checkpointId: string },
    idempotencyKey: string,
  ): Promise<CourseAssessmentAttemptResponse> {
    const normalizedKey = idempotencyKey.toLowerCase()
    const requestHash = mutationHash('start', target.kind === 'LESSON'
      ? { userId, courseId, lessonId: target.lessonId }
      : { userId, courseId, checkpointId: target.checkpointId })
    const now = this.clock.now()
    const attemptId = randomUUID()
    // The repository may retry this callback after a serialization conflict. Keep
    // one random mapping for the whole issuance, then persist it in the snapshot.
    const issuePublicId = createAssessmentPublicIdIssuer()

    const canonical = await this.repository.transaction(async (transaction) => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      // Stored mutations remain replayable even when current content has changed or been removed.
      const existing = await this.repository.findAssessmentMutationByKey(transaction, userId, normalizedKey)
      if (existing) {
        if (existing.requestHash !== requestHash || existing.kind !== 'START') idempotencyConflict()
        return parseCanonicalAttempt(existing.canonicalOutcome)
      }
      const course = this.content.getCourse(courseId)
      if (!course) courseNotFound()
      const lesson = target.kind === 'LESSON'
        ? course.lessons.find((item) => item.id === target.lessonId) ?? null
        : null
      const checkpoint = target.kind === 'CHECKPOINT'
        ? course.checkpoints.find((item) => item.id === target.checkpointId) ?? null
        : null
      if (target.kind === 'LESSON' && !lesson) courseLessonNotFound()
      if (target.kind === 'CHECKPOINT' && !checkpoint) courseCheckpointNotFound()
      const enrollmentState = await bindCourseEnrollment(this.repository, transaction, userId, course)
      if (!enrollmentState) enrollmentNotFound()
      let progress: { id: string } | null = null
      let assessmentStepId: string | null = null
      if (lesson) {
        assessmentStepId = assessmentStep(lesson)
        progress = await this.repository.lockLessonProgress(transaction, userId, courseId, lesson.id)
        if (!progress) {
          progress = await this.repository.createLessonProgress(transaction, {
            userId,
            courseId,
            courseVersion: course.version,
            lessonVersion: lesson.version,
            lessonId: lesson.id,
            status: 'IN_PROGRESS',
            currentStepId: lesson.steps[0]!.id,
            startedAt: now,
            completedAt: null,
          })
        }
      }
      const inProgress = await this.repository.findCanonicalInProgressAssessment(
        transaction,
        userId,
        courseId,
        target,
      )
      if (inProgress) {
        const snapshot = parseSnapshot(inProgress.questionSnapshot)
        const response = canonicalAttempt(inProgress)
        assertPublicAssessment(response, snapshot)
        await this.repository.createAssessmentMutation(transaction, {
          userId,
          attemptId: inProgress.id,
          kind: 'START',
          questionIndex: null,
          idempotencyKey: normalizedKey,
          requestHash,
          canonicalStatus: 201,
          canonicalOutcome: response as unknown as Prisma.InputJsonObject,
        })
        return response
      }
      const snapshot = lesson
        ? buildAssessmentSnapshot(attemptId, lesson, course.audio, issuePublicId)
        : buildCheckpointAssessmentSnapshot(attemptId, checkpoint!, course.lessons, course.audio, issuePublicId)
      const attempt = await this.repository.createAssessmentAttempt(transaction, {
        id: attemptId,
        userId,
        courseId,
        courseVersion: course.version,
        lessonVersion: lesson?.version ?? null,
        lessonId: lesson?.id ?? null,
        checkpointId: checkpoint?.id ?? null,
        kind: target.kind,
        status: 'IN_PROGRESS',
        questionSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        startedAt: now,
      })
      const response = canonicalAttempt(attempt)
      assertPublicAssessment(response, snapshot)
      await this.repository.createAssessmentMutation(transaction, {
        userId,
        attemptId,
        kind: 'START',
        questionIndex: null,
        idempotencyKey: normalizedKey,
        requestHash,
        canonicalStatus: 201,
        canonicalOutcome: response as unknown as Prisma.InputJsonObject,
      })
      if (progress && assessmentStepId) {
        await this.repository.upsertStep(transaction, {
          lessonProgressId: progress.id,
          stepId: assessmentStepId,
          completed: false,
          score: null,
          state: {},
          now,
        })
      }
      return response
    })
    return withServerNow(canonical, now)
  }

  async answer(
    userId: string,
    attemptId: string,
    questionIndex: number,
    idempotencyKey: string,
    input: SaveCourseAssessmentAnswerInput,
  ): Promise<CourseAssessmentAnswerResponse> {
    const hint = await this.repository.findAssessmentHint(userId, attemptId)
    if (!hint) assessmentNotFound()
    const normalizedKey = idempotencyKey.toLowerCase()
    const requestHash = mutationHash('answer', { userId, attemptId, questionIndex, input })
    const now = this.clock.now()
    const canonical = await this.repository.transaction(async (transaction) => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      const attempt = await this.repository.lockAssessmentAttempt(transaction, userId, attemptId)
      if (!attempt) assessmentNotFound()
      await this.repository.lockAssessmentAnswers(transaction, attempt.id)
      const existing = await this.repository.findAssessmentMutationByKey(transaction, userId, normalizedKey)
      if (existing) {
        if (existing.requestHash !== requestHash || existing.attemptId !== attemptId || existing.kind !== 'ANSWER' || existing.questionIndex !== questionIndex) idempotencyConflict()
        return parseCanonicalAnswer(existing.canonicalOutcome)
      }
      if (attempt.status !== 'IN_PROGRESS') assessmentSubmitted()
      const questions = parseSnapshot(attempt.questionSnapshot)
      const question = questions[questionIndex]
      if (!question) assessmentQuestionNotFound()
      if (!question.options.some((option) => option.id === input.selectedOptionId)) validation('selectedOptionId')
      if (attempt.revision !== input.expectedRevision) assessmentStale()
      const revision = attempt.revision + 1
      await this.repository.upsertAssessmentAnswer(transaction, {
        attemptId, questionIndex, selectedOptionId: input.selectedOptionId, revision, answeredAt: now,
      })
      await this.repository.updateAssessmentAttempt(transaction, attemptId, { revision })
      const response: CanonicalAnswer = {
        attemptId, questionIndex, selectedOptionId: input.selectedOptionId, revision, answeredAt: now.toISOString(),
      }
      await this.repository.createAssessmentMutation(transaction, {
        userId, attemptId, kind: 'ANSWER', questionIndex, idempotencyKey: normalizedKey,
        requestHash, canonicalStatus: 200, canonicalOutcome: response as unknown as Prisma.InputJsonObject,
      })
      return response
    })
    return withServerNow(canonical, now)
  }

  async submit(userId: string, attemptId: string, idempotencyKey: string): Promise<CourseAssessmentResultResponse> {
    const normalizedKey = idempotencyKey.toLowerCase()
    const requestHash = mutationHash('submit', { userId, attemptId })
    const now = this.clock.now()
    const canonical = await this.repository.transaction(async (transaction) => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      const existing = await this.repository.findAssessmentMutationByKey(transaction, userId, normalizedKey)
      if (existing) {
        if (existing.requestHash !== requestHash || existing.attemptId !== attemptId || existing.kind !== 'SUBMIT') idempotencyConflict()
        return parseCanonicalResult(existing.canonicalOutcome)
      }
      const replayAttempt = await this.repository.findAssessmentInTransaction(transaction, userId, attemptId)
      if (!replayAttempt) assessmentNotFound()
      if (replayAttempt.status === 'SUBMITTED') {
        const stored = parseCanonicalResult(replayAttempt.resultSnapshot)
        await this.repository.createAssessmentMutation(transaction, {
          userId, attemptId, kind: 'SUBMIT', questionIndex: null, idempotencyKey: normalizedKey,
          requestHash, canonicalStatus: 200, canonicalOutcome: stored as unknown as Prisma.InputJsonObject,
        })
        return stored
      }
      const course = this.content.getCourse(replayAttempt.courseId)
      if (!course) courseNotFound()
      const lesson = replayAttempt.kind === 'LESSON' && replayAttempt.lessonId
        ? course.lessons.find((item) => item.id === replayAttempt.lessonId) ?? null
        : null
      const checkpoint = replayAttempt.kind === 'CHECKPOINT' && replayAttempt.checkpointId
        ? course.checkpoints.find((item) => item.id === replayAttempt.checkpointId) ?? null
        : null
      if (replayAttempt.kind === 'LESSON' && !lesson) courseLessonNotFound()
      if (replayAttempt.kind === 'CHECKPOINT' && !checkpoint) courseCheckpointNotFound()
      const enrollment = await bindCourseEnrollment(this.repository, transaction, userId, course)
      if (!enrollment) enrollmentNotFound()
      // Keep the assessment path's order stable: user, enrollment, lesson progress, attempt, then answers.
      let progress: Awaited<ReturnType<CourseRepository['lockLessonProgress']>> = null
      let progressState: Awaited<ReturnType<CourseRepository['findLessonProgress']>> = null
      let stepId: string | null = null
      if (lesson) {
        stepId = assessmentStep(lesson)
        progress = await this.repository.lockLessonProgress(transaction, userId, course.id, lesson.id)
        if (!progress) courseLessonNotFound()
        progressState = await this.repository.findLessonProgress(transaction, progress.id)
        if (!progressState) courseLessonNotFound()
      }
      const attempt = await this.repository.lockAssessmentAttempt(transaction, userId, attemptId)
      if (!attempt || attempt.courseId !== course.id || attempt.courseVersion > course.version) assessmentNotFound()
      if (lesson && (attempt.kind !== 'LESSON' || attempt.lessonId !== lesson.id || attempt.checkpointId !== null || attempt.lessonVersion !== lesson.version)) assessmentNotFound()
      if (checkpoint && (attempt.kind !== 'CHECKPOINT' || attempt.checkpointId !== checkpoint.id || attempt.lessonId !== null || attempt.lessonVersion !== null)) assessmentNotFound()
      await this.repository.lockAssessmentAnswers(transaction, attempt.id)
      if (attempt.status === 'SUBMITTED') {
        const stored = parseCanonicalResult(attempt.resultSnapshot)
        await this.repository.createAssessmentMutation(transaction, {
          userId, attemptId, kind: 'SUBMIT', questionIndex: null, idempotencyKey: normalizedKey,
          requestHash, canonicalStatus: 200, canonicalOutcome: stored as unknown as Prisma.InputJsonObject,
        })
        return stored
      }

      const questions = parseSnapshot(attempt.questionSnapshot)
      const answers = new Map(attempt.answers.map((answer) => [answer.questionIndex, answer]))
      if (questions.some((question) => !answers.get(question.index)?.selectedOptionId)) assessmentIncomplete()
      const answered = questions.map((question) => {
        const answer = answers.get(question.index)
        if (!answer?.selectedOptionId) assessmentIncomplete()
        return { question, selectedOptionId: answer.selectedOptionId, isCorrect: answer.selectedOptionId === question.correctOptionId }
      })
      const score = Math.round(answered.filter((answer) => answer.isCorrect).length * 100 / answered.length)
      const lessonStatus = lessonStatusForAssessmentScore(score)
      const submittedAt = now.toISOString()
      const result: CanonicalResult = {
        attemptId,
        status: 'SUBMITTED',
        submittedAt,
        score,
        lessonStatus,
        questions: answered.map(({ question, selectedOptionId, isCorrect }) => ({
          id: question.id, index: question.index, ...(question.lessonId ? { lessonId: question.lessonId } : {}), kind: question.kind, prompt: question.prompt,
          audio: question.audio,
          options: question.options.map(({ id, text }) => ({ id, text })), selectedOptionId,
          revision: answers.get(question.index)?.revision ?? 0,
          correctOptionId: question.correctOptionId, explanation: question.explanation, isCorrect,
        })),
      }
      const cardIdsByDeck = new Map<string, string[]>()
      for (const { question } of answered) {
        if (!question.sourceDeckId || !question.sourceCardId) continue
        const ids = cardIdsByDeck.get(question.sourceDeckId) ?? []
        ids.push(question.sourceCardId)
        cardIdsByDeck.set(question.sourceDeckId, ids)
      }
      const sourceCards = (await Promise.all([...cardIdsByDeck].map(([deckId, cardIds]) => (
        this.repository.findCourseSourceCards(transaction, deckId, cardIds)
      )))).flat()
      const validCardIds = new Set(sourceCards.map((card) => card.id))
      for (const answer of answered) {
        await this.repository.updateAssessmentAnswerCorrectness(transaction, attemptId, answer.question.index, answer.isCorrect)
        if (!answer.isCorrect && answer.question.sourceCardId && validCardIds.has(answer.question.sourceCardId)) {
          await this.repository.upsertDueReviewWithoutPostponingEarlier(transaction, userId, answer.question.sourceCardId, now)
        }
      }
      await this.repository.createCourseStudyAttempts(transaction, answered.map(({ question, selectedOptionId, isCorrect }) => ({
        userId,
        deckId: question.sourceDeckId && question.sourceCardId && validCardIds.has(question.sourceCardId) ? question.sourceDeckId : null,
        cardId: question.sourceCardId && validCardIds.has(question.sourceCardId) ? question.sourceCardId : null,
        sessionId: null,
        mode: 'COURSE',
        rating: null,
        isCorrect,
        metadata: {
          courseId: course.id,
          lessonId: question.lessonId,
          checkpointId: attempt.checkpointId,
          assessmentAttemptId: attemptId,
          questionId: question.id,
        },
        answeredAt: now,
        idempotencyKey: deterministicUuid('course-study-attempt', attemptId, question.id),
        requestHash: mutationHash('course-study-attempt', { attemptId, questionId: question.id, selectedOptionId }),
        resultSnapshot: { assessmentAttemptId: attemptId, questionId: question.id, answeredAt: submittedAt },
      })))
      if (lesson && progress && progressState && stepId) {
        const bestScore = Math.max(progressState.bestScore ?? 0, score)
        await this.repository.updateAssessmentLessonProgress(transaction, progress.id, {
          status: lessonStatus, latestScore: score, bestScore, attemptCount: progressState.attemptCount + 1,
          revision: progressState.revision + 1, currentStepId: stepId, completedAt: now,
        })
        await this.repository.upsertStep(transaction, {
          lessonProgressId: progress.id, stepId, completed: true, score,
          state: { assessmentAttemptId: attemptId }, now,
        })
        const completesCourse = course.completionLessonId === lesson.id && course.lessons.some((item) => item.id === course.completionLessonId)
        await this.repository.updateEnrollmentForAssessment(transaction, enrollment.id, {
          status: completesCourse ? 'COMPLETED' : 'IN_PROGRESS', currentLessonId: lesson.id, currentStepId: stepId,
          completedAt: completesCourse ? now : null,
        })
      }
      await this.repository.updateUserStreak(transaction, userId, {
        currentStreak: calculateStreakUpdate({ currentStreak: user.currentStreak, lastStudyDate: user.lastStudyDate, now, timeZone: user.timezone }),
        lastStudyDate: now,
      })
      await this.repository.updateAssessmentAttempt(transaction, attemptId, {
        status: 'SUBMITTED', score, submittedAt: now, resultSnapshot: result as unknown as Prisma.InputJsonObject,
      })
      await this.repository.createAssessmentMutation(transaction, {
        userId, attemptId, kind: 'SUBMIT', questionIndex: null, idempotencyKey: normalizedKey,
        requestHash, canonicalStatus: 200, canonicalOutcome: result as unknown as Prisma.InputJsonObject,
      })
      return result
    })
    return withServerNow(canonical, now)
  }

  async result(userId: string, attemptId: string): Promise<CourseAssessmentResultResponse> {
    const attempt = await this.repository.findAssessmentById(userId, attemptId)
    if (!attempt) assessmentNotFound()
    if (attempt.status !== 'SUBMITTED') assessmentNotSubmitted()
    return withServerNow(parseCanonicalResult(attempt.resultSnapshot), this.clock.now())
  }

}

export function buildAssessmentSnapshot(
  attemptId: string,
  lesson: Pick<PrivateLesson, 'assessment'> & { id?: string; deck?: { id: string } },
  audioAssets: Array<{ id: string; runtimePath: string }> = [],
  issuePublicId: AssessmentPublicIdIssuer = createAssessmentPublicIdIssuer(),
): PrivateQuestionSnapshot[] {
  return buildQuestionSnapshots(attemptId, lesson.assessment.questions.map((question) => ({
    question,
    lessonId: lesson.id ?? null,
    sourceDeckId: lesson.deck?.id ?? null,
  })), audioAssets, issuePublicId)
}

export function buildCheckpointAssessmentSnapshot(
  attemptId: string,
  checkpoint: PrivateCheckpoint,
  lessons: PrivateLesson[],
  audioAssets: Array<{ id: string; runtimePath: string }> = [],
  issuePublicId: AssessmentPublicIdIssuer = createAssessmentPublicIdIssuer(),
): PrivateQuestionSnapshot[] {
  const lessonById = new Map(lessons.map((lesson) => [lesson.id, lesson]))
  return buildQuestionSnapshots(attemptId, checkpoint.questions.map((question) => ({
    question,
    lessonId: question.lessonId,
    sourceDeckId: lessonById.get(question.lessonId)?.deck.id ?? null,
  })), audioAssets, issuePublicId)
}

function buildQuestionSnapshots(
  attemptId: string,
  inputs: Array<{
    question: {
      id: string
      sourceQuestionId?: string
      kind: PrivateQuestionSnapshot['kind']
      prompt: string
      audioAssetIds?: string[]
      options: Array<{ id: string; text: string }>
      correctOptionId: string
      explanation: string
      sourceCardId: string | null
    }
    lessonId: string | null
    sourceDeckId: string | null
  }>,
  audioAssets: Array<{ id: string; runtimePath: string }>,
  issuePublicId: AssessmentPublicIdIssuer,
): PrivateQuestionSnapshot[] {
  const audioById = new Map(audioAssets.flatMap(({ id, runtimePath }) => (
    /^course-media\/[a-z0-9][a-z0-9/_-]*\.mp3$/.test(runtimePath) ? [[id, `/${runtimePath}`] as const] : []
  )))
  return inputs.map(({ question, lessonId, sourceDeckId }, index) => ({
    id: issuePublicId('question', attemptId, question.id),
    index,
    sourceQuestionId: question.sourceQuestionId ?? question.id,
    lessonId,
    kind: question.kind,
    prompt: question.prompt,
    audio: (question.audioAssetIds ?? []).flatMap((id) => {
      const url = audioById.get(id)
      return url ? [{ id, url }] : []
    }),
    options: question.options.map((option) => ({
      id: issuePublicId('option', attemptId, question.id, option.id), sourceOptionId: option.id, text: option.text,
    })).toSorted((left, right) => left.id.localeCompare(right.id)),
    correctOptionId: issuePublicId('option', attemptId, question.id, question.correctOptionId),
    explanation: question.explanation,
    sourceDeckId,
    sourceCardId: question.sourceCardId,
  }))
}

export function lessonStatusForAssessmentScore(score: number): Extract<LessonProgressStatus, 'NEEDS_REVIEW' | 'COMPLETED' | 'MASTERED'> {
  return lessonStatusForScore(score) as Extract<LessonProgressStatus, 'NEEDS_REVIEW' | 'COMPLETED' | 'MASTERED'>
}

export function presentAssessmentAttempt(attempt: AttemptRecord, now: Date): CourseAssessmentAttemptResponse {
  const response = canonicalAttempt(attempt)
  assertPublicAssessment(response, parseSnapshot(attempt.questionSnapshot))
  return withServerNow(response, now)
}

export function privacyAudit(value: unknown, sensitiveValues: readonly string[] = []): string[] {
  const sensitive = new Set(sensitiveValues)
  const findings: string[] = []
  const visit = (item: unknown, path: string) => {
    if (Array.isArray(item)) return item.forEach((child, index) => visit(child, `${path}[${index}]`))
    if (!item || typeof item !== 'object') {
      if (typeof item === 'string' && sensitive.has(item)) findings.push(path)
      return
    }
    for (const [key, child] of Object.entries(item)) {
      const childPath = `${path}.${key}`
      if (/(correct|explanation|source|private|card|path)/i.test(key)) findings.push(childPath)
      visit(child, childPath)
    }
  }
  visit(value, '$')
  return findings
}

function canonicalAttempt(attempt: AttemptRecord): CanonicalAttempt {
  const questions = parseSnapshot(attempt.questionSnapshot)
  const answers = new Map(attempt.answers.map((answer) => [answer.questionIndex, answer]))
  const common = {
    attemptId: attempt.id, courseId: attempt.courseId, courseVersion: attempt.courseVersion,
    status: attempt.status, revision: attempt.revision, startedAt: attempt.startedAt.toISOString(), submittedAt: attempt.submittedAt?.toISOString() ?? null,
    questions: questions.map((question) => ({
      id: question.id, index: question.index, ...(question.lessonId ? { lessonId: question.lessonId } : {}), kind: question.kind, prompt: question.prompt,
      audio: question.audio,
      options: question.options.map(({ id, text }) => ({ id, text })),
      selectedOptionId: answers.get(question.index)?.selectedOptionId ?? null,
      revision: answers.get(question.index)?.revision ?? 0,
    })),
  }
  if (attempt.kind === 'LESSON' && attempt.lessonId && attempt.checkpointId === null) {
    return { ...common, kind: 'LESSON', lessonId: attempt.lessonId, checkpointId: null }
  }
  if (attempt.kind === 'CHECKPOINT' && attempt.checkpointId && attempt.lessonId === null) {
    return { ...common, kind: 'CHECKPOINT', lessonId: null, checkpointId: attempt.checkpointId }
  }
  internalError()
}

function withServerNow<T extends object>(value: T, now: Date): T & { serverNow: string } {
  return { ...value, serverNow: now.toISOString() }
}

function assertPublicAssessment(value: unknown, snapshot: PrivateQuestionSnapshot[]): void {
  // The randomized public option ID for the correct choice must be present so it can be selected;
  // the private source option ID and the fact that it is correct never leave this boundary.
  if (assessmentPrivacyFindings(value, snapshot).length) internalError()
}

export function assessmentPrivacyFindings(value: unknown, snapshot: PrivateQuestionSnapshot[]): string[] {
  const sensitive = snapshot.flatMap((question) => [
    question.explanation,
    question.sourceQuestionId,
    question.sourceDeckId,
    question.sourceCardId,
    ...question.options.map((option) => option.sourceOptionId),
  ]).filter((item): item is string => item !== null)
  return privacyAudit(value, sensitive)
}

function parseSnapshot(value: Prisma.JsonValue): PrivateQuestionSnapshot[] {
  if (!Array.isArray(value)) internalError()
  const questions = value as unknown as PrivateQuestionSnapshot[]
  if (!questions.length || questions.some((question, index) => (
    !question || typeof question.id !== 'string' || question.index !== index || typeof question.correctOptionId !== 'string'
    || typeof question.explanation !== 'string' || (question.audio !== undefined && !Array.isArray(question.audio))
    || !Array.isArray(question.options) || question.options.length < 2
    || question.options.some((option) => typeof option.id !== 'string' || typeof option.text !== 'string')
  ))) internalError()
  return questions.map((question) => ({ ...question, lessonId: question.lessonId ?? null, audio: question.audio ?? [] }))
}

function parseCanonicalAttempt(value: Prisma.JsonValue): CanonicalAttempt {
  if (!value || Array.isArray(value) || typeof value !== 'object') internalError()
  return value as unknown as CanonicalAttempt
}

function parseCanonicalAnswer(value: Prisma.JsonValue): CanonicalAnswer {
  if (!value || Array.isArray(value) || typeof value !== 'object') internalError()
  return value as unknown as CanonicalAnswer
}

function parseCanonicalResult(value: Prisma.JsonValue | null | undefined): CanonicalResult {
  if (!value || Array.isArray(value) || typeof value !== 'object') internalError()
  return value as unknown as CanonicalResult
}

function assessmentStep(lesson: PrivateLesson): string {
  const step = lesson.steps.find((item) => item.type === 'ASSESSMENT')
  if (!step) courseLessonNotFound()
  return step.id
}

function mutationHash(operation: string, value: unknown): string {
  return createHash('sha256').update(`hanzi-course-assessment:v1\0${operation}\0`).update(canonicalJson(value)).digest('hex')
}

function deterministicUuid(namespace: string, ...parts: string[]): string {
  const bytes = createHash('sha256').update(`hanzi:${namespace}:v1\0${parts.join('\0')}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function createAssessmentPublicIdIssuer(): AssessmentPublicIdIssuer {
  const issued = new Map<string, string>()
  return (namespace, ...parts) => {
    const key = JSON.stringify([namespace, ...parts])
    const existing = issued.get(key)
    if (existing) return existing
    const id = randomUUID()
    issued.set(key, id)
    return id
  }
}

function validation(field: 'selectedOptionId'): never { throw new AppError(400, 'VALIDATION_FAILED', 'Request validation failed', [{ field }]) }
function authRequired(): never { throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required') }
function courseNotFound(): never { throw new AppError(404, 'COURSE_NOT_FOUND', 'Course not found') }
function courseLessonNotFound(): never { throw new AppError(404, 'COURSE_LESSON_NOT_FOUND', 'Course lesson not found') }
function courseCheckpointNotFound(): never { throw new AppError(404, 'COURSE_CHECKPOINT_NOT_FOUND', 'Course checkpoint not found') }
function enrollmentNotFound(): never { throw new AppError(404, 'COURSE_ENROLLMENT_NOT_FOUND', 'Course enrollment not found') }
function assessmentNotFound(): never { throw new AppError(404, 'COURSE_ASSESSMENT_NOT_FOUND', 'Course assessment not found') }
function assessmentQuestionNotFound(): never { throw new AppError(404, 'COURSE_ASSESSMENT_QUESTION_NOT_FOUND', 'Course assessment question not found') }
function assessmentStale(): never { throw new AppError(409, 'COURSE_ASSESSMENT_STALE', 'Course assessment revision is stale') }
function assessmentSubmitted(): never { throw new AppError(409, 'COURSE_ASSESSMENT_SUBMITTED', 'Course assessment was already submitted') }
function assessmentNotSubmitted(): never { throw new AppError(409, 'COURSE_ASSESSMENT_NOT_SUBMITTED', 'Course assessment has not been submitted') }
function assessmentIncomplete(): never { throw new AppError(409, 'COURSE_ASSESSMENT_INCOMPLETE', 'All assessment questions must be answered') }
function idempotencyConflict(): never { throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was reused with a different request') }
function internalError(): never { throw new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred') }
