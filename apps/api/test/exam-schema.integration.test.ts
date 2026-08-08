import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../src/db/prisma.js'
import { assertSafeTestDatabaseUrl, resetDatabase } from './database.js'

const MIGRATIONS_ROOT = new URL('../../../prisma/migrations/', import.meta.url)
const STARTED_AT = new Date('2026-08-06T10:00:00.000Z')
const EXPIRES_AT = new Date('2026-08-06T10:10:00.000Z')
const FINALIZED_AT = new Date('2026-08-06T10:09:00.000Z')
const OPTION_ID = '00000000-0000-4000-9000-000000000001'
const REQUEST_HASH = 'a'.repeat(64)
const QUESTION_SNAPSHOT = [{
  id: '00000000-0000-4000-9100-000000000001',
  section: 'LISTENING',
  kind: 'LISTENING_WORD',
  promptVi: 'Nghe và chọn đáp án',
  speechText: '你好',
  sourceCardId: '00000000-0000-4000-8100-000000000001',
  options: [{ id: OPTION_ID, text: '你好' }],
  correctOptionId: OPTION_ID,
  explanation: 'Lời chào',
}]

describe('practice exam persistence schema', () => {
  beforeEach(async () => {
    await ensureLatestSchema()
    await resetDatabase(prisma)
  })

  afterAll(async () => {
    await ensureLatestSchema()
    await prisma.$disconnect()
  })

  it('persists explicit Clock timestamps, defaults, and User inverse relations', async () => {
    const user = await createUser('exam-schema')
    const attempt = await prisma.examAttempt.create({
      data: {
        userId: user.id,
        hskLevel: 'HSK1',
        questionCount: 10,
        startedAt: STARTED_AT,
        expiresAt: EXPIRES_AT,
        questionSnapshot: QUESTION_SNAPSHOT,
      },
    })
    const answer = await prisma.examAnswer.create({
      data: { attemptId: attempt.id, questionIndex: 0 },
    })
    const mutation = await prisma.examMutation.create({
      data: {
        attemptId: attempt.id,
        userId: user.id,
        kind: 'START',
        idempotencyKey: randomUUID(),
        requestHash: REQUEST_HASH,
        canonicalStatus: 201,
        canonicalOutcome: { attemptId: attempt.id },
      },
    })

    expect(attempt).toMatchObject({
      userId: user.id,
      hskLevel: 'HSK1',
      questionCount: 10,
      status: 'IN_PROGRESS',
      startedAt: STARTED_AT,
      expiresAt: EXPIRES_AT,
      finalizedAt: null,
      totalScore: null,
      listeningScore: null,
      readingScore: null,
      questionSnapshot: QUESTION_SNAPSHOT,
    })
    expect(answer).toMatchObject({
      attemptId: attempt.id,
      questionIndex: 0,
      selectedOptionId: null,
      revision: 0,
      isCorrect: null,
      answeredAt: null,
      playCount: 0,
    })
    expect(attempt.createdAt).toBeInstanceOf(Date)
    expect(attempt.updatedAt).toBeInstanceOf(Date)
    expect(mutation.createdAt).toBeInstanceOf(Date)

    await expect(prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      include: { examAttempts: true, examMutations: true },
    })).resolves.toMatchObject({
      examAttempts: [{ id: attempt.id }],
      examMutations: [{ id: mutation.id }],
    })
  })

  it('enforces one answer row per attempt question and one immutable user mutation key', async () => {
    const user = await createUser('exam-unique')
    const attemptId = await insertAttempt(user.id)
    const answerId = await insertAnswer(attemptId, { questionIndex: 3 })
    const idempotencyKey = randomUUID()
    const mutationId = await insertMutation(user.id, attemptId, { idempotencyKey })

    await expectDatabaseConstraint(
      () => insertAnswer(attemptId, { questionIndex: 3 }),
      '23505',
      'ExamAnswer_attemptId_questionIndex_key',
    )
    await expectDatabaseConstraint(
      () => insertMutation(user.id, attemptId, { idempotencyKey, kind: 'ANSWER', questionIndex: 3 }),
      '23505',
      'ExamMutation_userId_idempotencyKey_key',
    )
    await expectDatabaseConstraint(
      () => executeSql('UPDATE "ExamMutation" SET "canonicalStatus" = 202 WHERE id = $1::uuid', [mutationId]),
      '23514',
      'ExamMutation_immutable',
    )
    await expectDatabaseConstraint(
      () => executeSql('DELETE FROM "ExamMutation" WHERE id = $1::uuid', [mutationId]),
      '23514',
      'ExamMutation_immutable',
    )

    expect(await countRows('ExamAnswer', answerId)).toBe(1)
    expect(await countRows('ExamMutation', mutationId)).toBe(1)
  })

  it('cascades user-owned exam attempts, answers, and immutable mutations', async () => {
    const user = await createUser('exam-cascade')
    const attemptId = await insertAttempt(user.id)
    const answerId = await insertAnswer(attemptId)
    const mutationId = await insertMutation(user.id, attemptId)

    await prisma.user.delete({ where: { id: user.id } })

    expect(await countRows('ExamAttempt', attemptId)).toBe(0)
    expect(await countRows('ExamAnswer', answerId)).toBe(0)
    expect(await countRows('ExamMutation', mutationId)).toBe(0)
  })

  it('binds each mutation user to the owner of its attempt', async () => {
    const owner = await createUser('exam-owner')
    const otherUser = await createUser('exam-other-user')
    const attemptId = await insertAttempt(owner.id)

    await expectDatabaseConstraint(
      () => insertMutation(otherUser.id, attemptId),
      '23503',
      'ExamMutation_userId_attemptId_fkey',
    )
  })

  it('accepts the valid maximum question, score, play, and canonical-status boundaries', async () => {
    const user = await createUser('exam-valid-boundaries')
    const attemptId = await insertAttempt(user.id, finalizedAttempt({
      status: 'EXPIRED',
      questionCount: 20,
      totalScore: 0,
      listeningScore: 100,
      readingScore: 50,
    }))
    const answerId = await insertAnswer(attemptId, answeredSelection({
      revision: 2,
      isCorrect: false,
      playCount: 2,
    }))
    const mutationId = await insertMutation(user.id, attemptId, {
      kind: 'PLAY',
      questionIndex: 0,
      canonicalStatus: 499,
    })

    expect(await countRows('ExamAttempt', attemptId)).toBe(1)
    expect(await countRows('ExamAnswer', answerId)).toBe(1)
    expect(await countRows('ExamMutation', mutationId)).toBe(1)
  })

  it.each([
    ['question count 9', 'ExamAttempt_questionCount_check', { questionCount: 9 }],
    ['question count 11', 'ExamAttempt_questionCount_check', { questionCount: 11 }],
    ['question count 21', 'ExamAttempt_questionCount_check', { questionCount: 21 }],
    ['equal start and expiry', 'ExamAttempt_expiresAt_check', { expiresAt: STARTED_AT }],
    ['expiry before start', 'ExamAttempt_expiresAt_check', { expiresAt: new Date('2026-08-06T09:59:59.999Z') }],
    ['negative total score', 'ExamAttempt_totalScore_check', finalizedAttempt({ totalScore: -1 })],
    ['total score above 100', 'ExamAttempt_totalScore_check', finalizedAttempt({ totalScore: 101 })],
    ['negative listening score', 'ExamAttempt_listeningScore_check', finalizedAttempt({ listeningScore: -1 })],
    ['listening score above 100', 'ExamAttempt_listeningScore_check', finalizedAttempt({ listeningScore: 101 })],
    ['negative reading score', 'ExamAttempt_readingScore_check', finalizedAttempt({ readingScore: -1 })],
    ['reading score above 100', 'ExamAttempt_readingScore_check', finalizedAttempt({ readingScore: 101 })],
    ['in-progress finalized timestamp', 'ExamAttempt_status_check', { finalizedAt: FINALIZED_AT }],
    ['in-progress partial scores', 'ExamAttempt_status_check', { totalScore: 80 }],
    ['submitted missing final fields', 'ExamAttempt_status_check', { status: 'SUBMITTED' }],
    ['expired missing final fields', 'ExamAttempt_status_check', { status: 'EXPIRED' }],
  ] as const)(
    'rejects invalid attempt state: %s',
    async (_label, constraint, overrides) => {
      const user = await createUser(`attempt-${randomUUID()}`)
      await expectDatabaseConstraint(
        () => insertAttempt(user.id, overrides),
        '23514',
        constraint,
      )
    },
  )

  it.each([
    ['negative question index', 'ExamAnswer_questionIndex_check', { questionIndex: -1 }],
    ['negative revision', 'ExamAnswer_revision_check', answeredSelection({ revision: -1 })],
    ['negative play count', 'ExamAnswer_playCount_check', { playCount: -1 }],
    ['third play', 'ExamAnswer_playCount_check', { playCount: 3 }],
    ['revision without selection', 'ExamAnswer_selection_check', { revision: 1 }],
    ['selection without positive revision', 'ExamAnswer_selection_check', answeredSelection({ revision: 0 })],
    ['selection without answered timestamp', 'ExamAnswer_selection_check', answeredSelection({ answeredAt: null })],
    ['correctness without selection', 'ExamAnswer_selection_check', { isCorrect: true }],
  ] as const)(
    'rejects invalid answer state: %s',
    async (_label, constraint, overrides) => {
      const user = await createUser(`answer-${randomUUID()}`)
      const attemptId = await insertAttempt(user.id)
      await expectDatabaseConstraint(
        () => insertAnswer(attemptId, overrides),
        '23514',
        constraint,
      )
    },
  )

  it.each([
    ['negative question index', 'ExamMutation_questionIndex_check', { questionIndex: -1 }],
    ['short request hash', 'ExamMutation_requestHash_check', { requestHash: 'short' }],
    ['HTTP status below 200', 'ExamMutation_canonicalStatus_check', { canonicalStatus: 199 }],
    ['HTTP status above 499', 'ExamMutation_canonicalStatus_check', { canonicalStatus: 500 }],
  ] as const)(
    'rejects invalid mutation state: %s',
    async (_label, constraint, overrides) => {
      const user = await createUser(`mutation-${randomUUID()}`)
      const attemptId = await insertAttempt(user.id)
      await expectDatabaseConstraint(
        () => insertMutation(user.id, attemptId, overrides),
        '23514',
        constraint,
      )
    },
  )
})

type AttemptOverrides = Partial<{
  questionCount: number
  status: 'IN_PROGRESS' | 'SUBMITTED' | 'EXPIRED'
  expiresAt: Date
  finalizedAt: Date | null
  totalScore: number | null
  listeningScore: number | null
  readingScore: number | null
}>

type AnswerOverrides = Partial<{
  questionIndex: number
  selectedOptionId: string | null
  revision: number
  isCorrect: boolean | null
  answeredAt: Date | null
  playCount: number
}>

type MutationOverrides = Partial<{
  kind: 'START' | 'ANSWER' | 'PLAY' | 'SUBMIT'
  questionIndex: number | null
  idempotencyKey: string
  requestHash: string
  canonicalStatus: number
}>

function finalizedAttempt(overrides: AttemptOverrides): AttemptOverrides {
  return {
    status: 'SUBMITTED',
    finalizedAt: FINALIZED_AT,
    totalScore: 80,
    listeningScore: 80,
    readingScore: 80,
    ...overrides,
  }
}

function answeredSelection(overrides: AnswerOverrides): AnswerOverrides {
  return {
    selectedOptionId: OPTION_ID,
    revision: 1,
    answeredAt: FINALIZED_AT,
    ...overrides,
  }
}

async function createUser(label: string) {
  return prisma.user.create({
    data: {
      email: `${label}-${randomUUID()}@example.com`,
      passwordHash: 'hash',
      displayName: 'Exam learner',
    },
  })
}

async function insertAttempt(userId: string, overrides: AttemptOverrides = {}): Promise<string> {
  const values = {
    id: randomUUID(),
    questionCount: 10,
    status: 'IN_PROGRESS' as const,
    expiresAt: EXPIRES_AT,
    finalizedAt: null,
    totalScore: null,
    listeningScore: null,
    readingScore: null,
    ...overrides,
  }
  await executeSql(`
    INSERT INTO "ExamAttempt" (
      "id", "userId", "hskLevel", "questionCount", "status",
      "startedAt", "expiresAt", "finalizedAt", "questionSnapshot",
      "totalScore", "listeningScore", "readingScore", "updatedAt"
    ) VALUES (
      $1::uuid, $2::uuid, 'HSK1', $3, $4::"ExamStatus",
      $5, $6, $7, $8::jsonb, $9, $10, $11, $5
    )
  `, [
    values.id,
    userId,
    values.questionCount,
    values.status,
    STARTED_AT,
    values.expiresAt,
    values.finalizedAt,
    JSON.stringify(QUESTION_SNAPSHOT),
    values.totalScore,
    values.listeningScore,
    values.readingScore,
  ])
  return values.id
}

async function insertAnswer(attemptId: string, overrides: AnswerOverrides = {}): Promise<string> {
  const values = {
    id: randomUUID(),
    questionIndex: 0,
    selectedOptionId: null,
    revision: 0,
    isCorrect: null,
    answeredAt: null,
    playCount: 0,
    ...overrides,
  }
  await executeSql(`
    INSERT INTO "ExamAnswer" (
      "id", "attemptId", "questionIndex", "selectedOptionId",
      "revision", "isCorrect", "answeredAt", "playCount"
    ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8)
  `, [
    values.id,
    attemptId,
    values.questionIndex,
    values.selectedOptionId,
    values.revision,
    values.isCorrect,
    values.answeredAt,
    values.playCount,
  ])
  return values.id
}

async function insertMutation(userId: string, attemptId: string, overrides: MutationOverrides = {}): Promise<string> {
  const values = {
    id: randomUUID(),
    kind: 'START' as const,
    questionIndex: null,
    idempotencyKey: randomUUID(),
    requestHash: REQUEST_HASH,
    canonicalStatus: 201,
    ...overrides,
  }
  await executeSql(`
    INSERT INTO "ExamMutation" (
      "id", "userId", "attemptId", "kind", "questionIndex",
      "idempotencyKey", "requestHash", "canonicalStatus", "canonicalOutcome"
    ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::"ExamMutationKind", $5,
      $6::uuid, $7, $8, $9::jsonb)
  `, [
    values.id,
    userId,
    attemptId,
    values.kind,
    values.questionIndex,
    values.idempotencyKey,
    values.requestHash,
    values.canonicalStatus,
    JSON.stringify({ ok: true }),
  ])
  return values.id
}

async function expectDatabaseConstraint(
  operation: () => Promise<unknown>,
  code: string,
  constraint: string,
): Promise<void> {
  try {
    await operation()
    throw new Error(`Expected database constraint ${constraint}`)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Expected database constraint')) throw error
    expect(error).toMatchObject({ code, constraint })
  }
}

async function countRows(table: 'ExamAttempt' | 'ExamAnswer' | 'ExamMutation', id: string): Promise<number> {
  const result = await executeSql<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM "${table}" WHERE id = $1::uuid`,
    [id],
  )
  return Number(result.rows[0].count)
}

async function executeSql<Row extends Record<string, unknown> = Record<string, unknown>>(
  text: string,
  values: unknown[] = [],
) {
  const client = await migrationClient()
  try {
    return await client.query<Row>(text, values)
  } finally {
    await client.end()
  }
}

async function ensureLatestSchema(): Promise<void> {
  assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL)
  const client = await migrationClient()
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    for (const migration of await migrationDirectories()) {
      const sql = await readFile(new URL(`${migration}/migration.sql`, MIGRATIONS_ROOT), 'utf8')
      await client.query(sql)
    }
  } finally {
    await client.end()
  }
}

async function migrationDirectories(): Promise<string[]> {
  const entries = await readdir(MIGRATIONS_ROOT, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory() && /^\d+_/.test(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right))
}

async function migrationClient(): Promise<Client> {
  const connectionString = process.env.TEST_DATABASE_URL
  if (!connectionString) throw new Error('TEST_DATABASE_URL is required')
  const client = new Client({ connectionString })
  await client.connect()
  return client
}
