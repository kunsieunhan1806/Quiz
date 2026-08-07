import { Prisma, type PrismaClient } from '../../generated/prisma/client.js'

export type LockedUser = {
  id: string
  timezone: string
  currentStreak: number
  lastStudyDate: Date | null
}

export type LockedDeck = {
  id: string
  ownerId: string
  title: string
  visibility: 'PRIVATE' | 'PUBLIC'
  isOfficialSeed: boolean
  version: number
}

export type LockedStudySession = {
  id: string
  userId: string
  deckId: string | null
  mode: 'FLASHCARD' | 'QUIZ' | 'REVIEW' | 'WRITING' | 'COURSE'
  startedAt: Date
  endedAt: Date | null
  durationSeconds: number | null
  completedItems: number
}

export type LockedCard = {
  id: string
  deckId: string
  hanzi: string
  pinyin: string
  meaningVi: string
  exampleZh: string | null
  examplePinyin: string | null
  exampleVi: string | null
  position: number
}

export type LockedReviewState = {
  id: string
  userId: string
  cardId: string
  dueAt: Date
  intervalDays: number
  easeFactor: number
  repetitions: number
  lapses: number
}

export type LockedQuizQuestionSnapshot = {
  id: string
  jti: string
  issuanceId: string
  userId: string
  deckId: string | null
  cardId: string | null
  sessionId: string | null
  position: number
  type: 'HANZI_TO_MEANING' | 'MEANING_TO_HANZI' | 'PINYIN_TO_HANZI'
  prompt: string
  options: Prisma.JsonValue
  correctOptionId: string
  explanation: string
  tokenHash: string
  expiresAt: Date
}

const quizIssuanceSelect = {
  id: true,
  userId: true,
  sessionId: true,
  idempotencyKey: true,
  requestHash: true,
  responseCiphertext: true,
  responseNonce: true,
  responseTag: true,
  createdAt: true,
} satisfies Prisma.QuizIssuanceSelect

export type QuizIssuanceRecord = Prisma.QuizIssuanceGetPayload<{ select: typeof quizIssuanceSelect }>

const dueReviewInclude = {
  card: { include: { deck: true } },
} satisfies Prisma.ReviewStateInclude

export type DueReviewRecord = Prisma.ReviewStateGetPayload<{ include: typeof dueReviewInclude }>

export type RecentDeckRecord = {
  id: string
  title: string
  cardCount: number
  dueCount: number
  lastStudiedAt: Date
}

export class StudyRepository {
  constructor(private readonly client: PrismaClient) {}

  transaction<T>(run: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.client.$transaction(run)
  }

  findSessionLockHint(id: string) {
    return this.client.studySession.findUnique({ where: { id }, select: { id: true, deckId: true } })
  }

  findCardLockHint(id: string) {
    return this.client.card.findUnique({ where: { id }, select: { id: true, deckId: true } })
  }

  findQuizQuestionLockHint(jti: string) {
    return this.client.quizQuestionSnapshot.findUnique({
      where: { jti },
      select: { id: true, deckId: true, sessionId: true },
    })
  }

  findQuizQuestionByTokenHashLockHint(tokenHash: string) {
    return this.client.quizQuestionSnapshot.findUnique({
      where: { tokenHash },
      select: { id: true, deckId: true, sessionId: true },
    })
  }

  findVisibleDeck(id: string, userId: string) {
    return this.client.deck.findFirst({
      where: { id, OR: [{ ownerId: userId }, { visibility: 'PUBLIC' }] },
      select: { id: true },
    })
  }

  async lockUser(transaction: Prisma.TransactionClient, id: string): Promise<LockedUser | null> {
    const rows = await transaction.$queryRaw<LockedUser[]>(Prisma.sql`
      SELECT id, timezone, "currentStreak", "lastStudyDate"
      FROM "User" WHERE id = ${id}::uuid FOR UPDATE
    `)
    return rows[0] ?? null
  }

  async lockDeck(transaction: Prisma.TransactionClient, id: string): Promise<LockedDeck | null> {
    const rows = await transaction.$queryRaw<LockedDeck[]>(Prisma.sql`
      SELECT id, "ownerId", title, visibility, "isOfficialSeed", version
      FROM "Deck" WHERE id = ${id}::uuid FOR UPDATE
    `)
    return rows[0] ?? null
  }

  async lockStudySession(transaction: Prisma.TransactionClient, id: string): Promise<LockedStudySession | null> {
    const rows = await transaction.$queryRaw<LockedStudySession[]>(Prisma.sql`
      SELECT id, "userId", "deckId", mode, "startedAt", "endedAt", "durationSeconds", "completedItems"
      FROM "StudySession" WHERE id = ${id}::uuid FOR UPDATE
    `)
    return rows[0] ?? null
  }

  async lockCard(transaction: Prisma.TransactionClient, id: string): Promise<LockedCard | null> {
    const rows = await transaction.$queryRaw<LockedCard[]>(Prisma.sql`
      SELECT id, "deckId", hanzi, pinyin, "meaningVi", "exampleZh", "examplePinyin", "exampleVi", position
      FROM "Card" WHERE id = ${id}::uuid FOR UPDATE
    `)
    return rows[0] ?? null
  }

  async lockReviewState(
    transaction: Prisma.TransactionClient,
    userId: string,
    cardId: string,
  ): Promise<LockedReviewState | null> {
    const rows = await transaction.$queryRaw<LockedReviewState[]>(Prisma.sql`
      SELECT id, "userId", "cardId", "dueAt", "intervalDays", "easeFactor", repetitions, lapses
      FROM "ReviewState"
      WHERE "userId" = ${userId}::uuid AND "cardId" = ${cardId}::uuid
      FOR UPDATE
    `)
    return rows[0] ?? null
  }

  async lockQuizQuestionSnapshot(
    transaction: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedQuizQuestionSnapshot | null> {
    const rows = await transaction.$queryRaw<LockedQuizQuestionSnapshot[]>(Prisma.sql`
      SELECT id, jti, "tokenHash", "issuanceId", "userId", "deckId", "cardId", "sessionId",
             position, type, prompt, options, "correctOptionId", explanation, "expiresAt"
      FROM "QuizQuestionSnapshot" WHERE id = ${id}::uuid FOR UPDATE
    `)
    return rows[0] ?? null
  }

  lockQuizQuestionSnapshotsByIssuance(
    transaction: Prisma.TransactionClient,
    issuanceId: string,
  ): Promise<LockedQuizQuestionSnapshot[]> {
    return transaction.$queryRaw<LockedQuizQuestionSnapshot[]>(Prisma.sql`
      SELECT id, jti, "tokenHash", "issuanceId", "userId", "deckId", "cardId", "sessionId",
             position, type, prompt, options, "correctOptionId", explanation, "expiresAt"
      FROM "QuizQuestionSnapshot"
      WHERE "issuanceId" = ${issuanceId}::uuid
      ORDER BY position ASC
      FOR UPDATE
    `)
  }

  findAttemptByKey(transaction: Prisma.TransactionClient, userId: string, idempotencyKey: string) {
    return transaction.studyAttempt.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
      select: { requestHash: true, resultSnapshot: true },
    })
  }

  findAttemptByQuizJti(transaction: Prisma.TransactionClient, userId: string, quizQuestionJti: string) {
    return transaction.studyAttempt.findUnique({
      where: { userId_quizQuestionJti: { userId, quizQuestionJti } },
      select: { requestHash: true, resultSnapshot: true },
    })
  }

  createAttempt(transaction: Prisma.TransactionClient, data: Prisma.StudyAttemptUncheckedCreateInput) {
    return transaction.studyAttempt.create({ data })
  }

  findQuizIssuanceByKey(
    transaction: Prisma.TransactionClient,
    userId: string,
    idempotencyKey: string,
  ): Promise<QuizIssuanceRecord | null> {
    return transaction.quizIssuance.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
      select: quizIssuanceSelect,
    })
  }

  findQuizIssuanceBySession(
    transaction: Prisma.TransactionClient,
    sessionId: string,
  ): Promise<QuizIssuanceRecord | null> {
    return transaction.quizIssuance.findUnique({ where: { sessionId }, select: quizIssuanceSelect })
  }

  findQuizIssuanceById(
    transaction: Prisma.TransactionClient,
    id: string,
  ): Promise<QuizIssuanceRecord | null> {
    return transaction.quizIssuance.findUnique({ where: { id }, select: quizIssuanceSelect })
  }

  createQuizIssuance(
    transaction: Prisma.TransactionClient,
    data: Prisma.QuizIssuanceUncheckedCreateInput,
  ): Promise<QuizIssuanceRecord> {
    return transaction.quizIssuance.create({ data, select: quizIssuanceSelect })
  }

  createQuizQuestionSnapshots(
    transaction: Prisma.TransactionClient,
    data: Prisma.QuizQuestionSnapshotCreateManyInput[],
  ) {
    if (!data.length) return Promise.resolve({ count: 0 })
    return transaction.quizQuestionSnapshot.createMany({ data })
  }

  findCardsForQuiz(transaction: Prisma.TransactionClient, deckId: string) {
    return transaction.card.findMany({
      where: { deckId },
      select: { id: true, hanzi: true, pinyin: true, meaningVi: true },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    })
  }

  updateStreak(
    transaction: Prisma.TransactionClient,
    userId: string,
    data: { currentStreak: number; lastStudyDate: Date },
  ) {
    return transaction.user.update({ where: { id: userId }, data })
  }

  createSession(transaction: Prisma.TransactionClient, data: Prisma.StudySessionUncheckedCreateInput) {
    return transaction.studySession.create({ data })
  }

  updateSession(
    transaction: Prisma.TransactionClient,
    id: string,
    data: Pick<Prisma.StudySessionUpdateInput, 'endedAt' | 'durationSeconds' | 'completedItems'>,
  ) {
    return transaction.studySession.update({ where: { id }, data })
  }

  upsertReviewState(transaction: Prisma.TransactionClient, data: {
    userId: string
    cardId: string
    dueAt: Date
    intervalDays: number
    easeFactor: number
    repetitions: number
    lapses: number
  }) {
    const { userId, cardId, ...state } = data
    return transaction.reviewState.upsert({
      where: { userId_cardId: { userId, cardId } },
      create: data,
      update: state,
    })
  }

  findDueReviews(input: { userId: string; deckId?: string; now: Date; limit: number }): Promise<DueReviewRecord[]> {
    return this.client.reviewState.findMany({
      where: {
        userId: input.userId,
        dueAt: { lte: input.now },
        card: input.deckId
          ? {
              deckId: input.deckId,
              deck: { OR: [{ ownerId: input.userId }, { visibility: 'PUBLIC' }] },
            }
          : { deck: { OR: [{ ownerId: input.userId }, { isOfficialSeed: true }] } },
      },
      include: dueReviewInclude,
      orderBy: [{ dueAt: 'asc' }, { cardId: 'asc' }],
      take: input.limit,
    })
  }

  findStatsUser(userId: string) {
    return this.client.user.findUnique({
      where: { id: userId },
      select: { id: true, timezone: true, currentStreak: true, lastStudyDate: true },
    })
  }

  findAttemptsInWindow(userId: string, start: Date, end: Date) {
    return this.client.studyAttempt.findMany({
      where: { userId, answeredAt: { gte: start, lt: end } },
      select: { answeredAt: true, isCorrect: true },
      orderBy: { answeredAt: 'asc' },
    })
  }

  findSessionsInWindow(userId: string, start: Date, end: Date) {
    return this.client.studySession.findMany({
      where: {
        userId,
        endedAt: { not: null, gte: start, lt: end },
        durationSeconds: { not: null },
      },
      select: { endedAt: true, durationSeconds: true },
      orderBy: { endedAt: 'asc' },
    })
  }

  countGlobalDue(userId: string, now: Date) {
    return this.client.reviewState.count({
      where: {
        userId,
        dueAt: { lte: now },
        card: { deck: { OR: [{ ownerId: userId }, { isOfficialSeed: true }] } },
      },
    })
  }

  findRecentDecks(userId: string, now: Date): Promise<RecentDeckRecord[]> {
    return this.client.$queryRaw<RecentDeckRecord[]>(Prisma.sql`
      SELECT deck.id,
             deck.title,
             COUNT(DISTINCT card.id)::int AS "cardCount",
             COUNT(DISTINCT review.id) FILTER (WHERE review."dueAt" <= ${now})::int AS "dueCount",
             MAX(attempt."answeredAt") AS "lastStudiedAt"
      FROM "StudyAttempt" attempt
      JOIN "Deck" deck ON deck.id = attempt."deckId"
      LEFT JOIN "Card" card ON card."deckId" = deck.id
      LEFT JOIN "ReviewState" review ON review."cardId" = card.id AND review."userId" = ${userId}::uuid
      WHERE attempt."userId" = ${userId}::uuid
        AND (deck."ownerId" = ${userId}::uuid OR deck.visibility = 'PUBLIC'::"DeckVisibility")
      GROUP BY deck.id, deck.title
      ORDER BY MAX(attempt."answeredAt") DESC, deck.id ASC
      LIMIT 5
    `)
  }
}
