import { Prisma, type PrismaClient } from '../../generated/prisma/client.js'

const attemptWithAnswers = {
  answers: { orderBy: { questionIndex: 'asc' as const } },
} as const

export type ExamAttemptRecord = Prisma.ExamAttemptGetPayload<{
  include: typeof attemptWithAnswers
}>

export class ExamRepository {
  constructor(private readonly client: PrismaClient) {}

  transaction<T>(run: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.client.$transaction(run)
  }

  async lockUser(transaction: Prisma.TransactionClient, userId: string): Promise<{ id: string } | null> {
    const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE
    `)
    return rows[0] ?? null
  }

  findMutationByKey(
    transaction: Prisma.TransactionClient,
    userId: string,
    idempotencyKey: string,
  ) {
    return transaction.examMutation.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    })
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
    await Promise.all(input.correctness.map(({ questionIndex, isCorrect }) => (
      transaction.examAnswer.update({
        where: { attemptId_questionIndex: { attemptId, questionIndex } },
        data: { isCorrect },
      })
    )))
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
