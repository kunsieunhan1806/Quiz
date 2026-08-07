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

  async lockUser(transaction: Prisma.TransactionClient, userId: string): Promise<{ id: string } | null> {
    const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE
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
    const lessons = await this.client.lessonProgress.findMany({
      where: { userId, courseId },
      orderBy: { lessonId: 'asc' },
      include: { steps: { orderBy: { stepId: 'asc' } } },
    })
    return { ...enrollment, lessons }
  }

  async findProgressInTransaction(transaction: Prisma.TransactionClient, userId: string, courseId: string) {
    const enrollment = await transaction.courseEnrollment.findUnique({
      where: { userId_courseId: { userId, courseId } },
    })
    if (!enrollment) return null
    const lessons = await transaction.lessonProgress.findMany({
      where: { userId, courseId },
      orderBy: { lessonId: 'asc' },
      include: { steps: { orderBy: { stepId: 'asc' } } },
    })
    return { ...enrollment, lessons }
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
