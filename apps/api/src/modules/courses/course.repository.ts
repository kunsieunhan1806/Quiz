import { Prisma, type PrismaClient } from '../../generated/prisma/client.js'

const transactionRetryDelays = [10, 25, 50] as const

export class CourseRepository {
  constructor(private readonly client: PrismaClient) {}

  async transaction<T>(run: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.client.$transaction(run, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        })
      } catch (error) {
        if (!isRetryableTransactionConflict(error) || attempt >= transactionRetryDelays.length) throw error
        await new Promise((resolve) => setTimeout(resolve, transactionRetryDelays[attempt]))
      }
    }
  }

  findUser(userId: string): Promise<{ id: string } | null> {
    return this.client.user.findUnique({
      where: { id: userId },
      select: { id: true },
    })
  }

  async lockUser(transaction: Prisma.TransactionClient, userId: string): Promise<{
    id: string; timezone: string; currentStreak: number; lastStudyDate: Date | null
  } | null> {
    const rows = await transaction.$queryRaw<Array<{
      id: string; timezone: string; currentStreak: number; lastStudyDate: Date | null
    }>>(Prisma.sql`
      SELECT id, timezone, "currentStreak", "lastStudyDate"
      FROM "User" WHERE id = ${userId}::uuid FOR UPDATE
    `)
    return rows[0] ?? null
  }

  async lockEnrollment(
    transaction: Prisma.TransactionClient,
    userId: string,
    courseId: string,
  ): Promise<{ id: string } | null> {
    const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "CourseEnrollment"
      WHERE "userId" = ${userId}::uuid AND "courseId" = ${courseId}
      FOR UPDATE
    `)
    return rows[0] ?? null
  }

  async lockLessonProgress(
    transaction: Prisma.TransactionClient,
    userId: string,
    courseId: string,
    lessonId: string,
  ): Promise<{ id: string } | null> {
    const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "LessonProgress"
      WHERE "userId" = ${userId}::uuid AND "courseId" = ${courseId} AND "lessonId" = ${lessonId}
      FOR UPDATE
    `)
    return rows[0] ?? null
  }

  async lockCourseLessonProgress(
    transaction: Prisma.TransactionClient,
    userId: string,
    courseId: string,
  ) {
    const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "LessonProgress"
      WHERE "userId" = ${userId}::uuid AND "courseId" = ${courseId}
      ORDER BY "lessonId" ASC FOR UPDATE
    `)
    if (!rows.length) return []
    return transaction.lessonProgress.findMany({
      where: { id: { in: rows.map(({ id }) => id) } },
      orderBy: { lessonId: 'asc' },
      include: { steps: { orderBy: { stepId: 'asc' } } },
    })
  }

  async lockStepProgress(
    transaction: Prisma.TransactionClient,
    lessonProgressId: string,
    stepId: string,
  ): Promise<void> {
    await transaction.$queryRaw(Prisma.sql`
      SELECT id FROM "LessonStepProgress"
      WHERE "lessonProgressId" = ${lessonProgressId}::uuid AND "stepId" = ${stepId}
      FOR UPDATE
    `)
  }

  findEnrollment(transaction: Prisma.TransactionClient, id: string) {
    return transaction.courseEnrollment.findUnique({ where: { id } })
  }

  findLessonProgress(transaction: Prisma.TransactionClient, id: string) {
    return transaction.lessonProgress.findUnique({
      where: { id },
      include: { steps: { orderBy: { createdAt: 'asc' } } },
    })
  }

  async findProgress(userId: string, courseId: string) {
    const enrollment = await this.client.courseEnrollment.findUnique({
      where: { userId_courseId: { userId, courseId } },
    })
    if (!enrollment) return null
    const [lessons, checkpointAttempts] = await Promise.all([
      this.client.lessonProgress.findMany({
        where: { userId, courseId },
        orderBy: { lessonId: 'asc' },
        include: { steps: { orderBy: { stepId: 'asc' } } },
      }),
      this.client.courseAssessmentAttempt.findMany({
        where: { userId, courseId, kind: 'CHECKPOINT' },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        select: { id: true, checkpointId: true, status: true, score: true, startedAt: true, submittedAt: true },
      }),
    ])
    return { ...enrollment, lessons, checkpointAttempts }
  }

  async findProgressInTransaction(transaction: Prisma.TransactionClient, userId: string, courseId: string) {
    const enrollment = await transaction.courseEnrollment.findUnique({
      where: { userId_courseId: { userId, courseId } },
    })
    if (!enrollment) return null
    const [lessons, checkpointAttempts] = await Promise.all([
      transaction.lessonProgress.findMany({
        where: { userId, courseId },
        orderBy: { lessonId: 'asc' },
        include: { steps: { orderBy: { stepId: 'asc' } } },
      }),
      transaction.courseAssessmentAttempt.findMany({
        where: { userId, courseId, kind: 'CHECKPOINT' },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        select: { id: true, checkpointId: true, status: true, score: true, startedAt: true, submittedAt: true },
      }),
    ])
    return { ...enrollment, lessons, checkpointAttempts }
  }

  findCheckpointAttemptsThrough(
    transaction: Prisma.TransactionClient,
    userId: string,
    courseId: string,
    through: Date,
  ) {
    return transaction.courseAssessmentAttempt.findMany({
      where: { userId, courseId, kind: 'CHECKPOINT', startedAt: { lte: through } },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, checkpointId: true, status: true, score: true, startedAt: true, submittedAt: true },
    })
  }

  createEnrollment(
    transaction: Prisma.TransactionClient,
    data: Prisma.CourseEnrollmentUncheckedCreateInput,
  ) {
    return transaction.courseEnrollment.create({ data })
  }

  createLessonProgress(
    transaction: Prisma.TransactionClient,
    data: Prisma.LessonProgressUncheckedCreateInput,
  ) {
    return transaction.lessonProgress.create({ data })
  }

  updateEnrollmentVersion(transaction: Prisma.TransactionClient, id: string, courseVersion: number) {
    return transaction.courseEnrollment.update({ where: { id }, data: { courseVersion } })
  }

  updateLessonProgressVersions(
    transaction: Prisma.TransactionClient,
    ids: string[],
    courseVersion: number,
  ) {
    if (!ids.length) return Promise.resolve({ count: 0 })
    return transaction.lessonProgress.updateMany({ where: { id: { in: ids } }, data: { courseVersion } })
  }

  upsertStep(
    transaction: Prisma.TransactionClient,
    input: {
      lessonProgressId: string
      stepId: string
      completed: boolean
      score: number | null
      state: Prisma.InputJsonObject
      now: Date
    },
  ) {
    return transaction.lessonStepProgress.upsert({
      where: { lessonProgressId_stepId: { lessonProgressId: input.lessonProgressId, stepId: input.stepId } },
      create: {
        lessonProgressId: input.lessonProgressId,
        stepId: input.stepId,
        completed: input.completed,
        score: input.score,
        state: input.state,
        startedAt: input.now,
        completedAt: input.completed ? input.now : null,
      },
      update: {
        completed: input.completed,
        score: input.score,
        state: input.state,
        completedAt: input.completed ? input.now : null,
      },
    })
  }

  advanceProgress(
    transaction: Prisma.TransactionClient,
    id: string,
    input: { currentStepId: string; revision: number },
  ) {
    return transaction.lessonProgress.update({ where: { id }, data: input })
  }

  advanceEnrollment(
    transaction: Prisma.TransactionClient,
    id: string,
    input: { currentLessonId: string; currentStepId: string },
  ) {
    return transaction.courseEnrollment.update({ where: { id }, data: input })
  }

  findMutationByKey(
    transaction: Prisma.TransactionClient,
    userId: string,
    idempotencyKey: string,
  ) {
    return transaction.courseProgressMutation.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    })
  }

  createMutation(
    transaction: Prisma.TransactionClient,
    data: Prisma.CourseProgressMutationUncheckedCreateInput,
  ) {
    return transaction.courseProgressMutation.create({ data })
  }

  findAssessmentHint(userId: string, id: string) {
    return this.client.courseAssessmentAttempt.findFirst({
      where: { id, userId },
      select: { id: true, courseId: true, lessonId: true },
    })
  }

  async lockAssessmentAttempt(
    transaction: Prisma.TransactionClient,
    userId: string,
    id: string,
  ): Promise<Prisma.CourseAssessmentAttemptGetPayload<{ include: { answers: true } }> | null> {
    const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "CourseAssessmentAttempt"
      WHERE id = ${id}::uuid AND "userId" = ${userId}::uuid FOR UPDATE
    `)
    if (!rows[0]) return null
    return transaction.courseAssessmentAttempt.findUnique({
      where: { id }, include: { answers: { orderBy: { questionIndex: 'asc' } } },
    })
  }

  lockAssessmentAnswers(transaction: Prisma.TransactionClient, attemptId: string) {
    return transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "CourseAssessmentAnswer" WHERE "attemptId" = ${attemptId}::uuid
      ORDER BY "questionIndex" ASC FOR UPDATE
    `)
  }

  findAssessmentById(userId: string, id: string) {
    return this.client.courseAssessmentAttempt.findFirst({
      where: { id, userId }, include: { answers: { orderBy: { questionIndex: 'asc' } } },
    })
  }

  findAssessmentInTransaction(transaction: Prisma.TransactionClient, userId: string, id: string) {
    return transaction.courseAssessmentAttempt.findFirst({
      where: { id, userId }, include: { answers: { orderBy: { questionIndex: 'asc' } } },
    })
  }

  createAssessmentAttempt(transaction: Prisma.TransactionClient, data: Prisma.CourseAssessmentAttemptUncheckedCreateInput) {
    return transaction.courseAssessmentAttempt.create({ data, include: { answers: true } })
  }

  findCanonicalInProgressAssessment(
    transaction: Prisma.TransactionClient,
    userId: string,
    courseId: string,
    target: { kind: 'LESSON'; lessonId: string } | { kind: 'CHECKPOINT'; checkpointId: string },
  ) {
    return transaction.courseAssessmentAttempt.findFirst({
      where: {
        userId,
        courseId,
        status: 'IN_PROGRESS',
        ...(target.kind === 'LESSON'
          ? { kind: 'LESSON', lessonId: target.lessonId, checkpointId: null }
          : { kind: 'CHECKPOINT', lessonId: null, checkpointId: target.checkpointId }),
      },
      orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
      include: { answers: { orderBy: { questionIndex: 'asc' } } },
    })
  }

  updateAssessmentAttempt(
    transaction: Prisma.TransactionClient,
    id: string,
    data: Prisma.CourseAssessmentAttemptUpdateInput,
  ) {
    return transaction.courseAssessmentAttempt.update({ where: { id }, data, include: { answers: { orderBy: { questionIndex: 'asc' } } } })
  }

  upsertAssessmentAnswer(transaction: Prisma.TransactionClient, data: {
    attemptId: string
    questionIndex: number
    selectedOptionId: string
    revision: number
    answeredAt: Date
  }) {
    return transaction.courseAssessmentAnswer.upsert({
      where: { attemptId_questionIndex: { attemptId: data.attemptId, questionIndex: data.questionIndex } },
      create: data,
      update: {
        selectedOptionId: data.selectedOptionId,
        revision: data.revision,
        answeredAt: data.answeredAt,
      },
    })
  }

  updateAssessmentAnswerCorrectness(
    transaction: Prisma.TransactionClient,
    attemptId: string,
    questionIndex: number,
    isCorrect: boolean,
  ) {
    return transaction.courseAssessmentAnswer.update({
      where: { attemptId_questionIndex: { attemptId, questionIndex } }, data: { isCorrect },
    })
  }

  findAssessmentMutationByKey(transaction: Prisma.TransactionClient, userId: string, idempotencyKey: string) {
    return transaction.courseAssessmentMutation.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    })
  }

  createAssessmentMutation(
    transaction: Prisma.TransactionClient,
    data: Prisma.CourseAssessmentMutationUncheckedCreateInput,
  ) {
    return transaction.courseAssessmentMutation.create({ data })
  }

  updateAssessmentLessonProgress(transaction: Prisma.TransactionClient, id: string, data: {
    status: 'NEEDS_REVIEW' | 'COMPLETED' | 'MASTERED'
    latestScore: number
    bestScore: number
    attemptCount: number
    revision: number
    currentStepId: string
    completedAt: Date
  }) {
    return transaction.lessonProgress.update({ where: { id }, data })
  }

  findCourseSourceCards(transaction: Prisma.TransactionClient, deckId: string, cardIds: string[]) {
    return transaction.card.findMany({
      where: { deckId, id: { in: cardIds } }, select: { id: true, deckId: true },
    })
  }

  upsertDueReviewWithoutPostponingEarlier(
    transaction: Prisma.TransactionClient,
    userId: string,
    cardId: string,
    dueAt: Date,
  ) {
    return transaction.$executeRaw(Prisma.sql`
      INSERT INTO "ReviewState" (id, "userId", "cardId", "dueAt", "intervalDays", "easeFactor", repetitions, lapses, "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), ${userId}::uuid, ${cardId}::uuid, ${dueAt}, 0, 2.5, 0, 0, ${dueAt}, ${dueAt})
      ON CONFLICT ("userId", "cardId") DO UPDATE
      SET "dueAt" = LEAST("ReviewState"."dueAt", EXCLUDED."dueAt"), "updatedAt" = EXCLUDED."updatedAt"
    `)
  }

  createCourseStudyAttempts(transaction: Prisma.TransactionClient, data: Prisma.StudyAttemptCreateManyInput[]) {
    if (!data.length) return Promise.resolve({ count: 0 })
    return transaction.studyAttempt.createMany({ data, skipDuplicates: true })
  }

  updateUserStreak(transaction: Prisma.TransactionClient, userId: string, data: { currentStreak: number; lastStudyDate: Date }) {
    return transaction.user.update({ where: { id: userId }, data })
  }

  findEnrollmentForCourse(transaction: Prisma.TransactionClient, userId: string, courseId: string) {
    return transaction.courseEnrollment.findUnique({ where: { userId_courseId: { userId, courseId } } })
  }

  updateEnrollmentForAssessment(transaction: Prisma.TransactionClient, id: string, data: {
    status: 'IN_PROGRESS' | 'COMPLETED'
    currentLessonId: string
    currentStepId: string
    completedAt: Date | null
  }) {
    return transaction.courseEnrollment.update({ where: { id }, data })
  }
}

function isRetryableTransactionConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2034') return true
    if (error.code !== 'P2010') return false
    const cause = (error.meta as Record<string, unknown> | undefined)?.driverAdapterError
    const nested = cause && typeof cause === 'object' ? (cause as Record<string, unknown>).cause : null
    return !!nested && typeof nested === 'object'
      && (nested as Record<string, unknown>).originalCode === '40001'
  }
  return error instanceof Error && error.name === 'DriverAdapterError'
    && (() => {
      const cause = (error as Error & { cause?: unknown }).cause
      return !!cause && typeof cause === 'object'
        && (cause as Record<string, unknown>).kind === 'TransactionWriteConflict'
    })()
}
