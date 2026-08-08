import { Prisma, type PrismaClient } from '../../generated/prisma/client.js'

const attemptWithAnswers = {
  answers: { orderBy: { questionIndex: 'asc' as const } },
} as const

export type ExamAttemptRecord = Prisma.ExamAttemptGetPayload<{
  include: typeof attemptWithAnswers
}>

export type ExamTransactionRetryOptions = {
  sleep?: (milliseconds: number) => Promise<void>
}

const productionRetryDelays = [10, 25, 50] as const

export class ExamRepository {
  private readonly sleep: (milliseconds: number) => Promise<void>
  private readonly retryDelays: readonly number[]

  constructor(
    private readonly client: PrismaClient,
    options: ExamTransactionRetryOptions = {},
  ) {
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)))
    this.retryDelays = productionRetryDelays
  }

  async transaction<T>(run: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.client.$transaction(run, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        })
      } catch (error) {
        const retryable = normalizeDriverTransactionConflict(error)
        if (!isRetryableTransactionConflict(retryable) || attempt >= this.retryDelays.length) throw error
        await this.sleep(this.retryDelays[attempt])
      }
    }
  }

  async lockUser(transaction: Prisma.TransactionClient, userId: string): Promise<{ id: string } | null> {
    const rows = await retryableRowLock(() => (
      transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE
      `)
    ))
    return rows[0] ?? null
  }

  async lockMutationByKey(
    transaction: Prisma.TransactionClient,
    userId: string,
    idempotencyKey: string,
  ) {
    await retryableRowLock(() => (
      transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM "ExamMutation"
        WHERE "userId" = ${userId}::uuid AND "idempotencyKey" = ${idempotencyKey}::uuid
        FOR UPDATE
      `)
    ))
    return transaction.examMutation.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    })
  }

  async lockOwnedAttempt(
    transaction: Prisma.TransactionClient,
    userId: string,
    attemptId: string,
  ): Promise<{ id: string } | null> {
    const rows = await retryableRowLock(() => (
      transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM "ExamAttempt"
        WHERE id = ${attemptId}::uuid AND "userId" = ${userId}::uuid
        FOR UPDATE
      `)
    ))
    return rows[0] ?? null
  }

  async lockAnswer(
    transaction: Prisma.TransactionClient,
    attemptId: string,
    questionIndex: number,
  ): Promise<{ id: string } | null> {
    const rows = await retryableRowLock(() => (
      transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM "ExamAnswer"
        WHERE "attemptId" = ${attemptId}::uuid AND "questionIndex" = ${questionIndex}
        FOR UPDATE
      `)
    ))
    return rows[0] ?? null
  }

  async lockAnswers(
    transaction: Prisma.TransactionClient,
    attemptId: string,
  ): Promise<Array<{ id: string }>> {
    return retryableRowLock(() => (
      transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM "ExamAnswer"
        WHERE "attemptId" = ${attemptId}::uuid
        ORDER BY "questionIndex" ASC
        FOR UPDATE
      `)
    ))
  }

  findOfficialHsk1Cards(transaction: Prisma.TransactionClient) {
    return transaction.deck.findFirst({
      where: {
        isOfficialSeed: true,
        visibility: 'PUBLIC',
        hskLevel: 'HSK1',
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        cards: {
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            hanzi: true,
            pinyin: true,
            meaningVi: true,
            exampleZh: true,
            examplePinyin: true,
            exampleVi: true,
          },
        },
      },
    })
  }

  createAttempt(
    transaction: Prisma.TransactionClient,
    data: Omit<Prisma.ExamAttemptUncheckedCreateInput, 'answers'> & { answerCount: number },
  ): Promise<ExamAttemptRecord> {
    const { answerCount, ...attempt } = data
    return transaction.examAttempt.create({
      data: {
        ...attempt,
        answers: {
          create: Array.from({ length: answerCount }, (_, questionIndex) => ({ questionIndex })),
        },
      },
      include: attemptWithAnswers,
    })
  }

  createMutation(
    transaction: Prisma.TransactionClient,
    data: Prisma.ExamMutationUncheckedCreateInput,
  ) {
    return transaction.examMutation.create({ data })
  }

  findOwnedAttempt(
    userId: string,
    attemptId: string,
  ): Promise<ExamAttemptRecord | null> {
    return this.client.examAttempt.findUnique({
      where: { userId_id: { userId, id: attemptId } },
      include: attemptWithAnswers,
    })
  }

  findOwnedAttemptInTransaction(
    transaction: Prisma.TransactionClient,
    userId: string,
    attemptId: string,
  ): Promise<ExamAttemptRecord | null> {
    return transaction.examAttempt.findUnique({
      where: { userId_id: { userId, id: attemptId } },
      include: attemptWithAnswers,
    })
  }

  updateAnswer(
    transaction: Prisma.TransactionClient,
    attemptId: string,
    questionIndex: number,
    data: Pick<Prisma.ExamAnswerUpdateInput, 'selectedOptionId' | 'revision' | 'answeredAt'>,
  ) {
    return transaction.examAnswer.update({
      where: { attemptId_questionIndex: { attemptId, questionIndex } },
      data,
    })
  }

  incrementPlay(
    transaction: Prisma.TransactionClient,
    attemptId: string,
    questionIndex: number,
  ) {
    return transaction.examAnswer.update({
      where: { attemptId_questionIndex: { attemptId, questionIndex } },
      data: { playCount: { increment: 1 } },
    })
  }

  async finalizeAttempt(
    transaction: Prisma.TransactionClient,
    attemptId: string,
    input: {
      status: 'SUBMITTED' | 'EXPIRED'
      finalizedAt: Date
      totalScore: number
      listeningScore: number
      readingScore: number
      correctness: Array<{ questionIndex: number; isCorrect: boolean | null }>
    },
  ): Promise<ExamAttemptRecord> {
    for (const { questionIndex, isCorrect } of input.correctness) {
      await transaction.examAnswer.update({
        where: { attemptId_questionIndex: { attemptId, questionIndex } },
        data: { isCorrect },
      })
    }
    return transaction.examAttempt.update({
      where: { id: attemptId },
      data: {
        status: input.status,
        finalizedAt: input.finalizedAt,
        totalScore: input.totalScore,
        listeningScore: input.listeningScore,
        readingScore: input.readingScore,
      },
      include: attemptWithAnswers,
    })
  }
}

function isRetryableTransactionConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034'
}

function normalizeDriverTransactionConflict(error: unknown): unknown {
  if (isRetryableTransactionConflict(error)) return error
  if (!isDriverTransactionConflict(error)) return error
  return new Prisma.PrismaClientKnownRequestError(error.message, {
    code: 'P2034',
    clientVersion: Prisma.prismaVersion.client,
  })
}

function isDriverTransactionConflict(
  error: unknown,
): error is Error & {
  name: 'DriverAdapterError'
  cause: { kind: 'TransactionWriteConflict'; originalCode: '40001' }
} {
  if (!(error instanceof Error) || error.name !== 'DriverAdapterError') return false
  const cause = (error as Error & { cause?: unknown }).cause
  return !!cause && typeof cause === 'object'
    && (cause as Record<string, unknown>).kind === 'TransactionWriteConflict'
    && (cause as Record<string, unknown>).originalCode === '40001'
}

async function retryableRowLock<T>(lock: () => Promise<T>): Promise<T> {
  try {
    return await lock()
  } catch (error) {
    if (!isRawSerializableConflict(error)) throw error
    throw new Prisma.PrismaClientKnownRequestError(error.message, {
      code: 'P2034',
      clientVersion: error.clientVersion,
      meta: error.meta,
    })
  }
}

function isRawSerializableConflict(
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError & { meta: {
  driverAdapterError: { cause: { originalCode: string; kind: string } }
} } {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2010') return false
  const meta = error.meta
  if (!meta || typeof meta !== 'object') return false
  const driverAdapterError = (meta as Record<string, unknown>).driverAdapterError
  if (!driverAdapterError || typeof driverAdapterError !== 'object') return false
  const cause = (driverAdapterError as Record<string, unknown>).cause
  if (!cause || typeof cause !== 'object') return false
  return (cause as Record<string, unknown>).originalCode === '40001'
    && (cause as Record<string, unknown>).kind === 'TransactionWriteConflict'
}
