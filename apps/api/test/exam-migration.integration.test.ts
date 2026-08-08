import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { seedDatabase } from '../../../prisma/seed.js'
import { prisma } from '../src/db/prisma.js'
import { assertSafeTestDatabaseUrl } from './database.js'

const STUDY_MIGRATION = '20260806090000_add_study_loop'
const EXAM_MIGRATION = '20260806100000_add_practice_exams'
const MIGRATIONS_ROOT = new URL('../../../prisma/migrations/', import.meta.url)
const OFFICIAL_CARD_ID = '00000000-0000-4000-8100-000000000001'

describe('practice exam persistence migration', () => {
  afterEach(restoreLatestSchema)
  afterAll(() => prisma.$disconnect())

  it('sorts after study persistence and applies the complete chain to an empty safe schema', async () => {
    const migrations = await migrationDirectories()
    expect(migrations).toContain(EXAM_MIGRATION)
    expect(migrations.indexOf(EXAM_MIGRATION)).toBeGreaterThan(migrations.indexOf(STUDY_MIGRATION))

    await recreatePublicSchema()
    await applyAllMigrationsInLexicalOrder()

    const client = await migrationClient()
    try {
      const tables = await client.query<{ table_name: string }>(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
        ORDER BY table_name
      `, [['ExamAnswer', 'ExamAttempt', 'ExamMutation']])
      const enums = await client.query<{ name: string; values: string[] }>(`
        SELECT type.typname AS name,
               array_agg(value.enumlabel ORDER BY value.enumsortorder)::text[] AS values
        FROM pg_type type
        JOIN pg_enum value ON value.enumtypid = type.oid
        JOIN pg_namespace namespace ON namespace.oid = type.typnamespace
        WHERE namespace.nspname = 'public'
          AND type.typname = ANY($1::text[])
        GROUP BY type.typname
        ORDER BY type.typname
      `, [['ExamMutationKind', 'ExamStatus']])

      expect(tables.rows.map(({ table_name }) => table_name)).toEqual([
        'ExamAnswer',
        'ExamAttempt',
        'ExamMutation',
      ])
      expect(enums.rows).toEqual([
        { name: 'ExamMutationKind', values: ['START', 'ANSWER', 'PLAY', 'SUBMIT'] },
        { name: 'ExamStatus', values: ['IN_PROGRESS', 'SUBMITTED', 'EXPIRED'] },
      ])
    } finally {
      await client.end()
    }
  })

  it('upgrades the prior latest schema without losing seeded core or study data', async () => {
    await migrateThrough(STUDY_MIGRATION)
    const before = await insertPriorLatestFixture()

    await applyMigration(EXAM_MIGRATION)

    expect(await readPriorLatestFixture()).toEqual(before)
    expect(await examRowCounts()).toEqual({ attempts: 0n, answers: 0n, mutations: 0n })
  })

  it('recovers after an atomic migration failure and keeps reseeding idempotent', async () => {
    await migrateThrough(STUDY_MIGRATION)
    await seedDatabase(prisma)
    const sql = await migrationSql(EXAM_MIGRATION)
    const failedSql = sql.replace('COMMIT;', "SELECT 1 / 0 AS simulated_failure;\nCOMMIT;")
    expect(failedSql).not.toBe(sql)

    await expect(applySql(failedSql)).rejects.toMatchObject({ code: '22012' })
    expect(await examTableNames()).toEqual([])

    await applySql(sql)
    await seedDatabase(prisma)
    await seedDatabase(prisma)

    expect(await officialSeedCounts()).toEqual({ decks: 16n, cards: 193n })
    expect(await examRowCounts()).toEqual({ attempts: 0n, answers: 0n, mutations: 0n })
  })
})

async function insertPriorLatestFixture(): Promise<PriorLatestFixture> {
  await seedDatabase(prisma)
  const user = await prisma.user.create({
    data: {
      email: `${randomUUID()}@example.com`,
      passwordHash: 'hash',
      displayName: 'Exam migration learner',
    },
  })
  const review = await prisma.reviewState.create({
    data: {
      userId: user.id,
      cardId: OFFICIAL_CARD_ID,
      dueAt: new Date('2026-08-07T10:00:00.000Z'),
      intervalDays: 2,
      repetitions: 1,
    },
  })
  const session = await prisma.studySession.create({
    data: {
      userId: user.id,
      mode: 'QUIZ',
      startedAt: new Date('2026-08-06T10:00:00.000Z'),
    },
  })
  const attempt = await prisma.studyAttempt.create({
    data: {
      userId: user.id,
      cardId: OFFICIAL_CARD_ID,
      sessionId: session.id,
      mode: 'QUIZ',
      isCorrect: true,
      answeredAt: new Date('2026-08-06T10:01:00.000Z'),
      idempotencyKey: randomUUID(),
      requestHash: 'b'.repeat(64),
      resultSnapshot: { isCorrect: true },
    },
  })
  const issuance = await prisma.quizIssuance.create({
    data: {
      userId: user.id,
      sessionId: session.id,
      idempotencyKey: randomUUID(),
      requestHash: 'c'.repeat(64),
      responseCiphertext: Buffer.from('ciphertext'),
      responseNonce: Buffer.from('nonce'),
      responseTag: Buffer.from('tag'),
    },
  })
  const question = await prisma.quizQuestionSnapshot.create({
    data: {
      jti: randomUUID(),
      tokenHash: 'd'.repeat(64),
      issuanceId: issuance.id,
      userId: user.id,
      cardId: OFFICIAL_CARD_ID,
      sessionId: session.id,
      position: 0,
      type: 'HANZI_TO_MEANING',
      prompt: '你',
      options: [{ id: 'correct', text: 'bạn' }],
      correctOptionId: 'correct',
      explanation: '你 nghĩa là bạn',
      expiresAt: new Date('2026-08-06T10:10:00.000Z'),
    },
  })

  return {
    userId: user.id,
    reviewId: review.id,
    sessionId: session.id,
    attemptId: attempt.id,
    issuanceId: issuance.id,
    questionId: question.id,
    officialCardId: OFFICIAL_CARD_ID,
  }
}

async function readPriorLatestFixture(): Promise<PriorLatestFixture> {
  const rows = await prisma.$queryRaw<Array<{
    userId: string
    reviewId: string
    sessionId: string
    attemptId: string
    issuanceId: string
    questionId: string
    officialCardId: string
  }>>`
    SELECT
      learner.id::text AS "userId",
      review.id::text AS "reviewId",
      session.id::text AS "sessionId",
      attempt.id::text AS "attemptId",
      issuance.id::text AS "issuanceId",
      question.id::text AS "questionId",
      question."cardId"::text AS "officialCardId"
    FROM "User" learner
    JOIN "ReviewState" review ON review."userId" = learner.id
    JOIN "StudySession" session ON session."userId" = learner.id
    JOIN "StudyAttempt" attempt ON attempt."sessionId" = session.id
    JOIN "QuizIssuance" issuance ON issuance."sessionId" = session.id
    JOIN "QuizQuestionSnapshot" question ON question."issuanceId" = issuance.id
    WHERE learner."displayName" = 'Exam migration learner'
  `
  return rows[0]
}

async function examRowCounts(): Promise<{ attempts: bigint; answers: bigint; mutations: bigint }> {
  const client = await migrationClient()
  try {
    const result = await client.query<{ attempts: string; answers: string; mutations: string }>(`
      SELECT
        (SELECT COUNT(*) FROM "ExamAttempt")::text AS attempts,
        (SELECT COUNT(*) FROM "ExamAnswer")::text AS answers,
        (SELECT COUNT(*) FROM "ExamMutation")::text AS mutations
    `)
    return {
      attempts: BigInt(result.rows[0].attempts),
      answers: BigInt(result.rows[0].answers),
      mutations: BigInt(result.rows[0].mutations),
    }
  } finally {
    await client.end()
  }
}

async function officialSeedCounts(): Promise<{ decks: bigint; cards: bigint }> {
  const rows = await prisma.$queryRaw<Array<{ decks: bigint; cards: bigint }>>`
    SELECT
      COUNT(DISTINCT deck.id)::bigint AS decks,
      COUNT(card.id)::bigint AS cards
    FROM "Deck" deck
    LEFT JOIN "Card" card ON card."deckId" = deck.id
    WHERE deck."isOfficialSeed" = true
  `
  return rows[0]
}

async function examTableNames(): Promise<string[]> {
  const client = await migrationClient()
  try {
    const result = await client.query<{ table_name: string }>(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = ANY($1::text[])
      ORDER BY table_name
    `, [['ExamAnswer', 'ExamAttempt', 'ExamMutation']])
    return result.rows.map(({ table_name }) => table_name)
  } finally {
    await client.end()
  }
}

async function restoreLatestSchema(): Promise<void> {
  await recreatePublicSchema()
  await applyAllMigrationsInLexicalOrder()
}

async function recreatePublicSchema(): Promise<void> {
  assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL)
  const client = await migrationClient()
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  } finally {
    await client.end()
  }
}

async function applyAllMigrationsInLexicalOrder(): Promise<void> {
  for (const migration of await migrationDirectories()) await applyMigration(migration)
}

async function migrateThrough(lastMigration: string): Promise<void> {
  await recreatePublicSchema()
  const migrations = await migrationDirectories()
  const lastIndex = migrations.indexOf(lastMigration)
  if (lastIndex < 0) throw new Error(`Migration not found: ${lastMigration}`)
  for (const migration of migrations.slice(0, lastIndex + 1)) await applyMigration(migration)
}

async function applyMigration(name: string): Promise<void> {
  await applySql(await migrationSql(name))
}

async function migrationSql(name: string): Promise<string> {
  return readFile(new URL(`${name}/migration.sql`, MIGRATIONS_ROOT), 'utf8')
}

async function applySql(sql: string): Promise<void> {
  const client = await migrationClient()
  try {
    await client.query(sql)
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

type PriorLatestFixture = {
  userId: string
  reviewId: string
  sessionId: string
  attemptId: string
  issuanceId: string
  questionId: string
  officialCardId: string
}
