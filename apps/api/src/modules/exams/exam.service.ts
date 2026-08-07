import type {
  ExamAnswerResponse,
  ExamAttemptResponse,
  ExamPlayResponse,
  ExamResultQuestion,
  ExamResultResponse,
  HskLevel,
  SaveExamAnswerInput,
  StartExamInput,
} from '@hanzi/shared'
import { createHash, randomUUID } from 'node:crypto'
import { AppError } from '../../errors.js'
import { Prisma } from '../../generated/prisma/client.js'
import type { Clock } from '../study/clock.js'
import { canonicalJson } from '../study/study.service.js'
import {
  assertExamQuestionPublic,
  assertExamSnapshot,
  ExamGenerationError,
  generateExamSnapshot,
  toPublicQuestion,
  type ExamQuestionSnapshot,
} from './exam-generator.js'
import { ExamRepository, type ExamAttemptRecord } from './exam.repository.js'

export type ExamAttemptCanonical = Omit<ExamAttemptResponse, 'serverNow'>
export type ExamAnswerCanonical = Omit<ExamAnswerResponse, 'serverNow'>
export type ExamPlayCanonical = Omit<ExamPlayResponse, 'serverNow'>
export type ExamResultCanonical = Omit<ExamResultResponse, 'serverNow'>

type CanonicalError = {
  code: string
  message: string
  details: null
}

type MutationExecution<T extends object> = {
  status: number
  outcome: T | CanonicalError
}

const canonicalAttemptKeys = [
  'attemptId',
  'effectiveStatus',
  'expiresAt',
  'finalizationRequired',
  'finalizedAt',
  'hskLevel',
  'questionCount',
  'questions',
  'startedAt',
  'status',
] as const
const canonicalAnswerKeys = ['answeredAt', 'attemptId', 'questionIndex', 'revision', 'selectedOptionId'] as const
const canonicalPlayKeys = ['playCount', 'remainingPlays', 'speechText'] as const
const canonicalResultKeys = [
  'attemptId', 'finalizedAt', 'listeningScore', 'questions', 'readingScore', 'status', 'totalScore',
] as const
const canonicalResultQuestionKeys = [
  'correctOptionId', 'explanation', 'id', 'index', 'isCorrect', 'kind', 'options', 'playCount',
  'promptVi', 'revision', 'section', 'selectedOptionId', 'speechText',
] as const
const recordedDomainErrors = {
  EXAM_QUESTION_NOT_FOUND: {
    status: 404, message: 'Exam question not found', kinds: ['ANSWER', 'PLAY'],
  },
  EXAM_FINALIZED: {
    status: 409, message: 'Exam attempt is already finalized', kinds: ['ANSWER', 'PLAY'],
  },
  EXAM_FINISHED: {
    status: 409, message: 'Exam attempt is finished', kinds: ['ANSWER', 'PLAY'],
  },
  EXAM_OPTION_INVALID: {
    status: 400, message: 'Selected option does not belong to this question', kinds: ['ANSWER'],
  },
  EXAM_ANSWER_STALE: {
    status: 409, message: 'Answer revision is stale', kinds: ['ANSWER'],
  },
  EXAM_QUESTION_NOT_LISTENING: {
    status: 409, message: 'Only listening questions can be played', kinds: ['PLAY'],
  },
  EXAM_PLAY_LIMIT: {
    status: 409, message: 'Listening play limit reached', kinds: ['PLAY'],
  },
} as const

export class ExamService {
  constructor(
    private readonly repository: ExamRepository,
    private readonly clock: Clock,
  ) {}

  async startExam(
    userId: string,
    idempotencyKey: string,
    input: StartExamInput,
  ): Promise<ExamAttemptCanonical> {
    const normalizedKey = normalizeIdempotencyKey(idempotencyKey)
    const requestHash = examRequestHash('START', input)

    return this.repository.transaction(async (transaction) => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()

      const existing = await this.repository.lockMutationByKey(transaction, userId, normalizedKey)
      if (existing) {
        if (existing.requestHash !== requestHash) idempotencyConflict()
        if (existing.kind !== 'START' || existing.canonicalStatus !== 201) internalError()
        const attempt = await this.repository.findOwnedAttemptInTransaction(
          transaction,
          userId,
          existing.attemptId,
        )
        if (!attempt) internalError()
        const snapshot = validateAttempt(attempt)
        const canonical = parseCanonicalAttempt(existing.canonicalOutcome)
        if (canonicalJson(canonical) !== canonicalJson(presentStartAttempt(attempt, snapshot))) internalError()
        return canonical
      }

      if (input.hskLevel !== 'HSK1') levelUnavailable()
      const officialDeck = await this.repository.findOfficialHsk1Cards(transaction)
      if (!officialDeck) insufficientCards()

      const attemptId = randomUUID()
      let snapshot: ExamQuestionSnapshot[]
      try {
        snapshot = generateExamSnapshot(officialDeck.cards.map((card) => ({
          ...card,
          exampleZh: card.exampleZh ?? '',
          examplePinyin: card.examplePinyin ?? '',
          exampleVi: card.exampleVi ?? '',
        })), {
          attemptId,
          questionCount: input.questionCount,
        })
      } catch (error) {
        if (error instanceof ExamGenerationError) insufficientCards()
        throw error
      }

      const startedAt = this.clock.now()
      const expiresAt = new Date(startedAt.getTime() + input.questionCount * 60_000)
      const attempt = await this.repository.createAttempt(transaction, {
        id: attemptId,
        userId,
        hskLevel: input.hskLevel,
        questionCount: input.questionCount,
        status: 'IN_PROGRESS',
        startedAt,
        expiresAt,
        questionSnapshot: snapshot as unknown as Prisma.InputJsonArray,
        answerCount: input.questionCount,
      })
      const canonical = presentStartAttempt(attempt, snapshot)
      await this.repository.createMutation(transaction, {
        userId,
        attemptId,
        kind: 'START',
        questionIndex: null,
        idempotencyKey: normalizedKey,
        requestHash,
        canonicalStatus: 201,
        canonicalOutcome: canonical as unknown as Prisma.InputJsonObject,
      })
      return canonical
    })
  }

  async getAttempt(userId: string, attemptId: string): Promise<ExamAttemptCanonical> {
    const attempt = await this.repository.findOwnedAttempt(userId, attemptId)
    if (!attempt) examNotFound()
    const snapshot = validateAttempt(attempt)
    return presentAttempt(attempt, snapshot, this.clock.now())
  }

  async saveAnswer(
    userId: string,
    attemptId: string,
    questionIndex: number,
    idempotencyKey: string,
    input: SaveExamAnswerInput,
  ): Promise<ExamAnswerCanonical> {
    const normalizedKey = normalizeIdempotencyKey(idempotencyKey)
    const requestHash = examRequestHash('ANSWER', { attemptId, questionIndex, ...input })
    const execution = await this.repository.transaction(async (transaction): Promise<MutationExecution<ExamAnswerCanonical>> => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      const lockedAttempt = await this.repository.lockOwnedAttempt(transaction, userId, attemptId)
      if (!lockedAttempt) examNotFound()
      await this.repository.lockAnswer(transaction, attemptId, questionIndex)
      const attempt = await this.repository.findOwnedAttemptInTransaction(transaction, userId, attemptId)
      if (!attempt) internalError()
      const existing = await this.repository.lockMutationByKey(transaction, userId, normalizedKey)
      if (existing) {
        if (existing.requestHash !== requestHash) idempotencyConflict()
        if (existing.kind !== 'ANSWER' || existing.questionIndex !== questionIndex) internalError()
        const snapshot = validateAttempt(attempt)
        const replay = parseRecordedMutation(
          'ANSWER', existing.canonicalStatus, existing.canonicalOutcome, parseCanonicalAnswer,
        )
        if (!('code' in replay.outcome)) {
          validateCanonicalAnswerReplay(replay.outcome, attempt, snapshot, questionIndex, input)
        }
        return replay
      }

      const snapshot = validateAttempt(attempt)
      const question = snapshot[questionIndex]
      if (!question) return this.recordDomainError(transaction, {
        userId, attemptId, kind: 'ANSWER', questionIndex, normalizedKey, requestHash,
      }, 404, 'EXAM_QUESTION_NOT_FOUND', 'Exam question not found')
      if (attempt.status !== 'IN_PROGRESS') return this.recordDomainError(transaction, {
        userId, attemptId, kind: 'ANSWER', questionIndex, normalizedKey, requestHash,
      }, 409, 'EXAM_FINALIZED', 'Exam attempt is already finalized')
      const now = this.clock.now()
      if (now.getTime() >= attempt.expiresAt.getTime()) return this.finalizeExpiredMutation(
        transaction,
        attempt,
        snapshot,
        { userId, attemptId, kind: 'ANSWER', questionIndex, normalizedKey, requestHash },
        now,
      )
      if (!question.options.some((option) => option.id === input.selectedOptionId)) {
        return this.recordDomainError(transaction, {
          userId, attemptId, kind: 'ANSWER', questionIndex, normalizedKey, requestHash,
        }, 400, 'EXAM_OPTION_INVALID', 'Selected option does not belong to this question')
      }

      const answer = attempt.answers[questionIndex]
      if (input.revision < answer.revision || (
        input.revision === answer.revision && input.selectedOptionId !== answer.selectedOptionId
      )) return this.recordDomainError(transaction, {
        userId, attemptId, kind: 'ANSWER', questionIndex, normalizedKey, requestHash,
      }, 409, 'EXAM_ANSWER_STALE', 'Answer revision is stale')

      const updated = input.revision === answer.revision
        ? answer
        : await this.repository.updateAnswer(transaction, attemptId, questionIndex, {
          selectedOptionId: input.selectedOptionId,
          revision: input.revision,
          answeredAt: now,
        })
      if (!updated.answeredAt || !updated.selectedOptionId) internalError()
      const canonical: ExamAnswerCanonical = {
        attemptId,
        questionIndex,
        selectedOptionId: updated.selectedOptionId,
        revision: updated.revision,
        answeredAt: updated.answeredAt.toISOString(),
      }
      await this.repository.createMutation(transaction, {
        userId, attemptId, kind: 'ANSWER', questionIndex,
        idempotencyKey: normalizedKey, requestHash, canonicalStatus: 200,
        canonicalOutcome: canonical as unknown as Prisma.InputJsonObject,
      })
      return { status: 200, outcome: canonical }
    })
    return unwrapMutation(execution)
  }

  async playQuestion(
    userId: string,
    attemptId: string,
    questionIndex: number,
    idempotencyKey: string,
  ): Promise<ExamPlayCanonical> {
    const normalizedKey = normalizeIdempotencyKey(idempotencyKey)
    const requestHash = examRequestHash('PLAY', { attemptId, questionIndex })
    const execution = await this.repository.transaction(async (transaction): Promise<MutationExecution<ExamPlayCanonical>> => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      const lockedAttempt = await this.repository.lockOwnedAttempt(transaction, userId, attemptId)
      if (!lockedAttempt) examNotFound()
      await this.repository.lockAnswer(transaction, attemptId, questionIndex)
      const attempt = await this.repository.findOwnedAttemptInTransaction(transaction, userId, attemptId)
      if (!attempt) internalError()
      const existing = await this.repository.lockMutationByKey(transaction, userId, normalizedKey)
      if (existing) {
        if (existing.requestHash !== requestHash) idempotencyConflict()
        if (existing.kind !== 'PLAY' || existing.questionIndex !== questionIndex) internalError()
        const snapshot = validateAttempt(attempt)
        const replay = parseRecordedMutation(
          'PLAY', existing.canonicalStatus, existing.canonicalOutcome, parseCanonicalPlay,
        )
        if (!('code' in replay.outcome)) {
          validateCanonicalPlayReplay(replay.outcome, attempt, snapshot, questionIndex)
        }
        return replay
      }

      const snapshot = validateAttempt(attempt)
      const question = snapshot[questionIndex]
      const record = { userId, attemptId, kind: 'PLAY' as const, questionIndex, normalizedKey, requestHash }
      if (!question) return this.recordDomainError(
        transaction, record, 404, 'EXAM_QUESTION_NOT_FOUND', 'Exam question not found',
      )
      if (attempt.status !== 'IN_PROGRESS') return this.recordDomainError(
        transaction, record, 409, 'EXAM_FINALIZED', 'Exam attempt is already finalized',
      )
      const now = this.clock.now()
      if (now.getTime() >= attempt.expiresAt.getTime()) return this.finalizeExpiredMutation(
        transaction, attempt, snapshot, record, now,
      )
      if (question.section !== 'LISTENING' || !question.speechText) return this.recordDomainError(
        transaction, record, 409, 'EXAM_QUESTION_NOT_LISTENING', 'Only listening questions can be played',
      )
      const answer = attempt.answers[questionIndex]
      if (answer.playCount >= 2) return this.recordDomainError(
        transaction, record, 409, 'EXAM_PLAY_LIMIT', 'Listening play limit reached',
      )
      const updated = await this.repository.incrementPlay(transaction, attemptId, questionIndex)
      const canonical: ExamPlayCanonical = {
        speechText: question.speechText,
        playCount: updated.playCount,
        remainingPlays: 2 - updated.playCount,
      }
      await this.repository.createMutation(transaction, {
        userId, attemptId, kind: 'PLAY', questionIndex,
        idempotencyKey: normalizedKey, requestHash, canonicalStatus: 200,
        canonicalOutcome: canonical as unknown as Prisma.InputJsonObject,
      })
      return { status: 200, outcome: canonical }
    })
    return unwrapMutation(execution)
  }

  async submitExam(
    userId: string,
    attemptId: string,
    idempotencyKey: string,
  ): Promise<ExamResultCanonical> {
    const normalizedKey = normalizeIdempotencyKey(idempotencyKey)
    const requestHash = examRequestHash('SUBMIT', { attemptId })
    const execution = await this.repository.transaction(async (transaction): Promise<MutationExecution<ExamResultCanonical>> => {
      const user = await this.repository.lockUser(transaction, userId)
      if (!user) authRequired()
      const lockedAttempt = await this.repository.lockOwnedAttempt(transaction, userId, attemptId)
      if (!lockedAttempt) examNotFound()
      await this.repository.lockAnswers(transaction, attemptId)
      let attempt = await this.repository.findOwnedAttemptInTransaction(transaction, userId, attemptId)
      if (!attempt) internalError()
      const existing = await this.repository.lockMutationByKey(transaction, userId, normalizedKey)
      if (existing) {
        if (existing.requestHash !== requestHash) idempotencyConflict()
        if (existing.kind !== 'SUBMIT' || existing.questionIndex !== null || existing.canonicalStatus !== 200) internalError()
        const snapshot = validateAttempt(attempt)
        const canonical = parseCanonicalResult(existing.canonicalOutcome)
        if (canonicalJson(canonical) !== canonicalJson(presentResult(attempt, snapshot))) internalError()
        return { status: 200, outcome: canonical }
      }

      const snapshot = validateAttempt(attempt)
      if (attempt.status === 'IN_PROGRESS') {
        const scores = calculateScores(attempt, snapshot)
        const now = this.clock.now()
        attempt = await this.repository.finalizeAttempt(transaction, attemptId, {
          status: now.getTime() >= attempt.expiresAt.getTime() ? 'EXPIRED' : 'SUBMITTED',
          finalizedAt: now,
          ...scores,
          correctness: snapshot.map((question, questionIndex) => ({
            questionIndex,
            isCorrect: attempt!.answers[questionIndex].selectedOptionId === null
              ? null
              : attempt!.answers[questionIndex].selectedOptionId === question.correctOptionId,
          })),
        })
        validateAttempt(attempt)
      }
      const canonical = presentResult(attempt, snapshot)
      await this.repository.createMutation(transaction, {
        userId, attemptId, kind: 'SUBMIT', questionIndex: null,
        idempotencyKey: normalizedKey, requestHash, canonicalStatus: 200,
        canonicalOutcome: canonical as unknown as Prisma.InputJsonObject,
      })
      return { status: 200, outcome: canonical }
    })
    return unwrapMutation(execution)
  }

  async getResult(userId: string, attemptId: string): Promise<ExamResultCanonical> {
    const attempt = await this.repository.findOwnedAttempt(userId, attemptId)
    if (!attempt) examNotFound()
    const snapshot = validateAttempt(attempt)
    if (attempt.status === 'IN_PROGRESS') resultUnavailable()
    return presentResult(attempt, snapshot)
  }

  private async finalizeExpiredMutation(
    transaction: Prisma.TransactionClient,
    attempt: ExamAttemptRecord,
    snapshot: ExamQuestionSnapshot[],
    record: {
      userId: string
      attemptId: string
      kind: 'ANSWER' | 'PLAY'
      questionIndex: number
      normalizedKey: string
      requestHash: string
    },
    now: Date,
  ): Promise<MutationExecution<never>> {
    const scores = calculateScores(attempt, snapshot)
    await this.repository.finalizeAttempt(transaction, attempt.id, {
      status: 'EXPIRED',
      finalizedAt: now,
      ...scores,
      correctness: snapshot.map((question, questionIndex) => ({
        questionIndex,
        isCorrect: attempt.answers[questionIndex].selectedOptionId === null
          ? null
          : attempt.answers[questionIndex].selectedOptionId === question.correctOptionId,
      })),
    })
    return this.recordDomainError(
      transaction, record, 409, 'EXAM_FINISHED', 'Exam attempt is finished',
    )
  }

  private async recordDomainError(
    transaction: Prisma.TransactionClient,
    record: {
      userId: string
      attemptId: string
      kind: 'ANSWER' | 'PLAY'
      questionIndex: number
      normalizedKey: string
      requestHash: string
    },
    status: number,
    code: string,
    message: string,
  ): Promise<MutationExecution<never>> {
    const specification = recordedDomainErrors[code as keyof typeof recordedDomainErrors]
    if (
      !specification
      || specification.status !== status
      || specification.message !== message
      || !(specification.kinds as readonly string[]).includes(record.kind)
    ) internalError()
    const outcome: CanonicalError = { code, message, details: null }
    await this.repository.createMutation(transaction, {
      userId: record.userId,
      attemptId: record.attemptId,
      kind: record.kind,
      questionIndex: record.questionIndex,
      idempotencyKey: record.normalizedKey,
      requestHash: record.requestHash,
      canonicalStatus: status,
      canonicalOutcome: outcome as unknown as Prisma.InputJsonObject,
    })
    return { status, outcome }
  }
}

export function examRequestHash(operation: 'START' | 'ANSWER' | 'PLAY' | 'SUBMIT', value: unknown): string {
  return createHash('sha256')
    .update(`hanzi-exam-mutation:v1\0${operation}\0`)
    .update(canonicalJson(value))
    .digest('hex')
}

function validateAttempt(attempt: ExamAttemptRecord): ExamQuestionSnapshot[] {
  try {
    if (
      attempt.hskLevel !== 'HSK1'
      || (attempt.questionCount !== 10 && attempt.questionCount !== 20)
      || attempt.expiresAt.getTime() !== attempt.startedAt.getTime() + attempt.questionCount * 60_000
    ) internalError()
    assertExamSnapshot(attempt.questionSnapshot)
    const snapshot = attempt.questionSnapshot as unknown as ExamQuestionSnapshot[]
    if (snapshot.length !== attempt.questionCount || attempt.answers.length !== snapshot.length) internalError()
    for (const [index, answer] of attempt.answers.entries()) {
      if (answer.questionIndex !== index) internalError()
      const optionIds = snapshot[index].options.map((option) => option.id)
      if (answer.selectedOptionId !== null && !optionIds.includes(answer.selectedOptionId)) internalError()
      if (attempt.status === 'IN_PROGRESS' && answer.isCorrect !== null) internalError()
      if (attempt.status !== 'IN_PROGRESS') {
        if (answer.selectedOptionId === null && answer.isCorrect !== null) internalError()
        if (answer.selectedOptionId !== null && typeof answer.isCorrect !== 'boolean') internalError()
        if (
          answer.selectedOptionId !== null
          && answer.isCorrect !== (answer.selectedOptionId === snapshot[index].correctOptionId)
        ) internalError()
      }
    }
    if (attempt.status === 'IN_PROGRESS') {
      if (attempt.finalizedAt || attempt.totalScore !== null || attempt.listeningScore !== null || attempt.readingScore !== null) {
        internalError()
      }
    } else if (
      !attempt.finalizedAt
      || !isScore(attempt.totalScore)
      || !isScore(attempt.listeningScore)
      || !isScore(attempt.readingScore)
    ) internalError()
    else {
      if (
        (attempt.status === 'SUBMITTED' && attempt.finalizedAt.getTime() >= attempt.expiresAt.getTime())
        || (attempt.status === 'EXPIRED' && attempt.finalizedAt.getTime() < attempt.expiresAt.getTime())
      ) internalError()
      const expected = calculateScores(attempt, snapshot)
      if (
        attempt.totalScore !== expected.totalScore
        || attempt.listeningScore !== expected.listeningScore
        || attempt.readingScore !== expected.readingScore
      ) internalError()
    }
    return snapshot
  } catch (error) {
    if (error instanceof AppError) throw error
    internalError()
  }
}

function presentStartAttempt(
  attempt: ExamAttemptRecord,
  snapshot: ExamQuestionSnapshot[],
): ExamAttemptCanonical {
  return {
    attemptId: attempt.id,
    hskLevel: 'HSK1',
    questionCount: attempt.questionCount as 10 | 20,
    status: 'IN_PROGRESS',
    effectiveStatus: 'IN_PROGRESS',
    startedAt: attempt.startedAt.toISOString(),
    expiresAt: attempt.expiresAt.toISOString(),
    finalizedAt: null,
    finalizationRequired: false,
    questions: snapshot.map((question, index) => toPublicQuestion(question, index, {
      selectedOptionId: null,
      revision: 0,
      playCount: 0,
    })),
  }
}

function validateCanonicalAnswerReplay(
  canonical: ExamAnswerCanonical,
  attempt: ExamAttemptRecord,
  snapshot: ExamQuestionSnapshot[],
  questionIndex: number,
  input: SaveExamAnswerInput,
): void {
  const question = snapshot[questionIndex]
  const current = attempt.answers[questionIndex]
  if (
    !question
    || !current
    || canonical.attemptId !== attempt.id
    || canonical.questionIndex !== questionIndex
    || canonical.selectedOptionId !== input.selectedOptionId
    || canonical.revision !== input.revision
    || !question.options.some((option) => option.id === canonical.selectedOptionId)
    || current.revision < canonical.revision
    || !current.answeredAt
    || new Date(canonical.answeredAt).getTime() > current.answeredAt.getTime()
    || (current.revision === canonical.revision && (
      current.selectedOptionId !== canonical.selectedOptionId
      || current.answeredAt.toISOString() !== canonical.answeredAt
    ))
  ) internalError()
}

function validateCanonicalPlayReplay(
  canonical: ExamPlayCanonical,
  attempt: ExamAttemptRecord,
  snapshot: ExamQuestionSnapshot[],
  questionIndex: number,
): void {
  const question = snapshot[questionIndex]
  const current = attempt.answers[questionIndex]
  if (
    !question
    || !current
    || question.section !== 'LISTENING'
    || canonical.speechText !== question.speechText
    || canonical.playCount > current.playCount
  ) internalError()
}

function calculateScores(attempt: ExamAttemptRecord, snapshot: ExamQuestionSnapshot[]) {
  let totalCorrect = 0
  let listeningCorrect = 0
  let readingCorrect = 0
  let listeningCount = 0
  let readingCount = 0
  for (const [index, question] of snapshot.entries()) {
    const correct = attempt.answers[index].selectedOptionId === question.correctOptionId
    if (question.section === 'LISTENING') {
      listeningCount += 1
      if (correct) listeningCorrect += 1
    } else {
      readingCount += 1
      if (correct) readingCorrect += 1
    }
    if (correct) totalCorrect += 1
  }
  return {
    totalScore: Math.round(100 * totalCorrect / snapshot.length),
    listeningScore: Math.round(100 * listeningCorrect / listeningCount),
    readingScore: Math.round(100 * readingCorrect / readingCount),
  }
}

function presentResult(
  attempt: ExamAttemptRecord,
  snapshot: ExamQuestionSnapshot[],
): ExamResultCanonical {
  if (
    attempt.status === 'IN_PROGRESS'
    || !attempt.finalizedAt
    || !isScore(attempt.totalScore)
    || !isScore(attempt.listeningScore)
    || !isScore(attempt.readingScore)
  ) internalError()
  const questions: ExamResultQuestion[] = snapshot.map((question, index) => {
    const answer = attempt.answers[index]
    const publicQuestion = toPublicQuestion(question, index, {
      selectedOptionId: answer.selectedOptionId,
      revision: answer.revision,
      playCount: answer.playCount,
    })
    return {
      ...publicQuestion,
      speechText: question.speechText,
      correctOptionId: question.correctOptionId,
      explanation: question.explanation,
      isCorrect: answer.isCorrect ?? false,
    }
  })
  return {
    attemptId: attempt.id,
    status: attempt.status,
    finalizedAt: attempt.finalizedAt.toISOString(),
    totalScore: attempt.totalScore,
    listeningScore: attempt.listeningScore,
    readingScore: attempt.readingScore,
    questions,
  }
}

function unwrapMutation<T extends object>(execution: MutationExecution<T>): T {
  if ('code' in execution.outcome) {
    throw new AppError(
      execution.status,
      execution.outcome.code,
      execution.outcome.message,
      execution.outcome.details,
    )
  }
  return execution.outcome
}

function parseRecordedMutation<T extends object>(
  kind: 'ANSWER' | 'PLAY',
  status: number,
  value: Prisma.JsonValue,
  parseSuccess: (value: Prisma.JsonValue) => T,
): MutationExecution<T> {
  if (status === 200) return { status, outcome: parseSuccess(value) }
  return { status, outcome: parseCanonicalError(kind, status, value) }
}

function parseCanonicalError(
  kind: 'ANSWER' | 'PLAY',
  status: number,
  value: Prisma.JsonValue,
): CanonicalError {
  if (
    !isRecord(value)
    || !hasExactKeys(value, ['code', 'details', 'message'])
    || typeof value.code !== 'string'
    || typeof value.message !== 'string'
    || value.details !== null
  ) internalError()
  const specification = recordedDomainErrors[value.code as keyof typeof recordedDomainErrors]
  if (
    !specification
    || specification.status !== status
    || specification.message !== value.message
    || !(specification.kinds as readonly string[]).includes(kind)
  ) internalError()
  return value as unknown as CanonicalError
}

function parseCanonicalAnswer(value: Prisma.JsonValue): ExamAnswerCanonical {
  if (!isRecord(value) || !hasExactKeys(value, canonicalAnswerKeys)) internalError()
  if (
    !isUuid(value.attemptId)
    || !Number.isInteger(value.questionIndex)
    || (value.questionIndex as number) < 0
    || (value.questionIndex as number) > 19
    || !isUuid(value.selectedOptionId)
    || !Number.isInteger(value.revision)
    || (value.revision as number) < 1
    || !isInstant(value.answeredAt)
  ) internalError()
  return value as unknown as ExamAnswerCanonical
}

function parseCanonicalPlay(value: Prisma.JsonValue): ExamPlayCanonical {
  if (!isRecord(value) || !hasExactKeys(value, canonicalPlayKeys)) internalError()
  if (
    typeof value.speechText !== 'string'
    || value.speechText.length === 0
    || !Number.isInteger(value.playCount)
    || ((value.playCount as number) !== 1 && (value.playCount as number) !== 2)
    || value.remainingPlays !== 2 - (value.playCount as number)
  ) internalError()
  return value as unknown as ExamPlayCanonical
}

function parseCanonicalResult(value: Prisma.JsonValue): ExamResultCanonical {
  if (!isRecord(value) || !hasExactKeys(value, canonicalResultKeys)) internalError()
  if (
    !isUuid(value.attemptId)
    || (value.status !== 'SUBMITTED' && value.status !== 'EXPIRED')
    || !isInstant(value.finalizedAt)
    || !isScore(value.totalScore)
    || !isScore(value.listeningScore)
    || !isScore(value.readingScore)
    || !Array.isArray(value.questions)
    || (value.questions.length !== 10 && value.questions.length !== 20)
  ) internalError()
  for (const item of value.questions) {
    if (!isRecord(item) || !hasExactKeys(item, canonicalResultQuestionKeys)) internalError()
    const publicQuestion = {
      id: item.id,
      index: item.index,
      section: item.section,
      kind: item.kind,
      promptVi: item.promptVi,
      options: item.options,
      selectedOptionId: item.selectedOptionId,
      revision: item.revision,
      playCount: item.playCount,
    }
    try {
      assertExamQuestionPublic(publicQuestion)
    } catch {
      internalError()
    }
    if (
      (item.speechText !== null && (typeof item.speechText !== 'string' || item.speechText.length === 0))
      || !isUuid(item.correctOptionId)
      || typeof item.explanation !== 'string'
      || item.explanation.length === 0
      || typeof item.isCorrect !== 'boolean'
    ) internalError()
  }
  return value as unknown as ExamResultCanonical
}

function presentAttempt(
  attempt: ExamAttemptRecord,
  snapshot: ExamQuestionSnapshot[],
  now: Date,
): ExamAttemptCanonical {
  const effectiveExpired = attempt.status === 'IN_PROGRESS' && now.getTime() >= attempt.expiresAt.getTime()
  const questions = snapshot.map((question, index) => {
    const answer = attempt.answers[index]
    return toPublicQuestion(question, index, {
      selectedOptionId: answer.selectedOptionId,
      revision: answer.revision,
      playCount: answer.playCount,
    })
  })
  return {
    attemptId: attempt.id,
    hskLevel: attempt.hskLevel,
    questionCount: attempt.questionCount as 10 | 20,
    status: attempt.status,
    effectiveStatus: effectiveExpired ? 'EXPIRED' : attempt.status,
    startedAt: attempt.startedAt.toISOString(),
    expiresAt: attempt.expiresAt.toISOString(),
    finalizedAt: attempt.finalizedAt?.toISOString() ?? null,
    finalizationRequired: effectiveExpired,
    questions,
  }
}

function parseCanonicalAttempt(value: Prisma.JsonValue): ExamAttemptCanonical {
  if (!isRecord(value) || !hasExactKeys(value, canonicalAttemptKeys)) internalError()
  const record = value as Record<string, unknown>
  if (
    typeof record.attemptId !== 'string'
    || !isHskLevel(record.hskLevel)
    || (record.questionCount !== 10 && record.questionCount !== 20)
    || !isExamStatus(record.status)
    || !isExamStatus(record.effectiveStatus)
    || !isInstant(record.startedAt)
    || !isInstant(record.expiresAt)
    || (record.finalizedAt !== null && !isInstant(record.finalizedAt))
    || typeof record.finalizationRequired !== 'boolean'
    || !Array.isArray(record.questions)
    || record.questions.length !== record.questionCount
  ) internalError()
  for (const question of record.questions) assertExamQuestionPublic(question)
  return value as unknown as ExamAttemptCanonical
}

function normalizeIdempotencyKey(value: string): string {
  return value.toLowerCase()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasExactKeys(record: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(record).sort()
  return keys.length === expected.length && keys.every((key, index) => key === expected[index])
}

function isHskLevel(value: unknown): value is HskLevel {
  return typeof value === 'string' && /^HSK[1-6]$/.test(value)
}

function isExamStatus(value: unknown): value is ExamAttemptCanonical['status'] {
  return value === 'IN_PROGRESS' || value === 'SUBMITTED' || value === 'EXPIRED'
}

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function isScore(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100
}

function authRequired(): never {
  throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required')
}

function idempotencyConflict(): never {
  throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was reused with a different request')
}

function levelUnavailable(): never {
  throw new AppError(422, 'EXAM_LEVEL_UNAVAILABLE', 'This HSK level is not available for practice exams')
}

function insufficientCards(): never {
  throw new AppError(422, 'EXAM_INSUFFICIENT_CARDS', 'The official deck cannot generate this exam')
}

function examNotFound(): never {
  throw new AppError(404, 'EXAM_NOT_FOUND', 'Exam attempt not found')
}

function resultUnavailable(): never {
  throw new AppError(409, 'EXAM_RESULT_UNAVAILABLE', 'Exam result is unavailable until finalization')
}

function internalError(): never {
  throw new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred')
}
