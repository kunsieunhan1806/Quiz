import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { seedDatabase } from '../../../prisma/seed.js'
import { prisma } from '../src/db/prisma.js'
import { assertSafeTestDatabaseUrl } from './database.js'

const CORE_LATEST_MIGRATION = '20260806080000_stable_cards_and_deck_versions'
const STUDY_MIGRATION = '20260806090000_add_study_loop'
const EXAM_MIGRATION = '20260806100000_add_practice_exams'
const MIGRATIONS_ROOT = fileURLToPath(new URL('../../../prisma/migrations/', import.meta.url))
const STABLE_OFFICIAL_CARD_IDS = Array.from(
  { length: 30 },
  (_, index) => `00000000-0000-4000-8100-${String(index + 1).padStart(12, '0')}`,
)

describe('study persistence migration', () => {
  afterAll(() => prisma.$disconnect())
  afterEach(restoreLatestSchema)

  it('applies the complete sorted migration chain to an empty public schema', async () => {
    const migrations = await migrationDirectories()
    expect(migrations.indexOf(STUDY_MIGRATION)).toBeGreaterThan(migrations.indexOf(CORE_LATEST_MIGRATION))
    expect(migrations.indexOf(EXAM_MIGRATION)).toBeGreaterThan(migrations.indexOf(STUDY_MIGRATION))

    await recreatePublicSchema()
    await applyAllMigrationsInLexicalOrder()
    await expectStudyConstraints()
  })

  it('upgrades 20260806080000 data without changing user, deck, or card identity', async () => {
    await migrateThrough(CORE_LATEST_MIGRATION)
    const before = await insertUpgradeFixtureWithOfficialAndUserCards()

    await applyMigration(STUDY_MIGRATION)

    expect(await readIdentityFixture()).toEqual(before)
    expect(before.cardIds).toEqual(expect.arrayContaining(STABLE_OFFICIAL_CARD_IDS))
    expect(await prisma.reviewState.count()).toBe(0)
  })

  it('reseeds after upgrade without duplicate decks, cards, or study rows', async () => {
    await migrateThrough(CORE_LATEST_MIGRATION)
    await seedDatabase(prisma)
    await applyMigration(STUDY_MIGRATION)

    await seedDatabase(prisma)

    expect(await officialDeckCount()).toBe(16)
    expect(await officialCardIds()).toEqual(STABLE_OFFICIAL_CARD_IDS)
    expect(await prisma.reviewState.count()).toBe(0)
    expect(await prisma.studyAttempt.count()).toBe(0)
    expect(await prisma.studySession.count()).toBe(0)
    expect(await prisma.quizIssuance.count()).toBe(0)
    expect(await prisma.quizQuestionSnapshot.count()).toBe(0)
  })

  it('preserves an existing review state when the official seed is rerun', async () => {
    await migrateThrough(CORE_LATEST_MIGRATION)
    await seedDatabase(prisma)
    await applyMigration(STUDY_MIGRATION)
    const learner = await prisma.user.create({
      data: {
        email: `${randomUUID()}@example.com`,
        passwordHash: 'hash',
        displayName: 'Seed learner',
      },
    })
    const reviewState = await prisma.reviewState.create({
      data: {
        userId: learner.id,
        cardId: STABLE_OFFICIAL_CARD_IDS[0],
        dueAt: new Date('2026-08-06T10:00:00.000Z'),
        intervalDays: 3,
        easeFactor: 2.65,
        repetitions: 2,
        lapses: 1,
      },
    })

    await seedDatabase(prisma)

    await expect(prisma.reviewState.findUniqueOrThrow({ where: { id: reviewState.id } }))
      .resolves.toMatchObject({
        userId: learner.id,
        cardId: STABLE_OFFICIAL_CARD_IDS[0],
        intervalDays: 3,
        easeFactor: 2.65,
        repetitions: 2,
        lapses: 1,
      })
    expect(await officialCardIds()).toEqual(STABLE_OFFICIAL_CARD_IDS)
  })
})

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
  const sql = await readFile(`${MIGRATIONS_ROOT}/${name}/migration.sql`, 'utf8')
  const client = await migrationClient()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

async function insertUpgradeFixtureWithOfficialAndUserCards(): Promise<IdentityFixture> {
  await seedDatabase(prisma)
  const userId = randomUUID()
  const deckId = randomUUID()
  const cardIds = [randomUUID(), randomUUID()]
  await prisma.user.create({
    data: {
      id: userId,
      email: `${randomUUID()}@example.com`,
      passwordHash: 'hash',
      displayName: 'Upgrade learner',
    },
  })
  await prisma.deck.create({
    data: { id: deckId, ownerId: userId, title: 'User upgrade deck' },
  })
  await prisma.card.createMany({
    data: cardIds.map((id, position) => ({
      id,
      deckId,
      hanzi: position === 0 ? '一' : '二',
      pinyin: position === 0 ? 'yī' : 'èr',
      meaningVi: position === 0 ? 'một' : 'hai',
      position: position + 1,
    })),
  })
  return readIdentityFixture()
}

async function readIdentityFixture(): Promise<IdentityFixture> {
  const [users, decks, cards] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>`SELECT id::text FROM "User" ORDER BY id`,
    prisma.$queryRaw<Array<{ id: string }>>`SELECT id::text FROM "Deck" ORDER BY id`,
    prisma.$queryRaw<Array<{ id: string }>>`SELECT id::text FROM "Card" ORDER BY id`,
  ])
  return {
    userIds: users.map(({ id }) => id),
    deckIds: decks.map(({ id }) => id),
    cardIds: cards.map(({ id }) => id),
  }
}

async function officialDeckCount(): Promise<number> {
  return prisma.deck.count({ where: { isOfficialSeed: true } })
}

async function officialCardIds(): Promise<string[]> {
  const deck = await prisma.deck.findFirstOrThrow({
    where: { isOfficialSeed: true },
    select: { cards: { orderBy: { position: 'asc' }, select: { id: true } } },
  })
  return deck.cards.map(({ id }) => id)
}

async function expectStudyConstraints(): Promise<void> {
  const client = await migrationClient()
  try {
    const tables = await client.query<{ table_name: string }>(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = ANY($1::text[])
      ORDER BY table_name
    `, [['ReviewState', 'StudyAttempt', 'StudySession', 'QuizIssuance', 'QuizQuestionSnapshot']])
    expect(tables.rows.map(({ table_name }) => table_name)).toEqual([
      'QuizIssuance',
      'QuizQuestionSnapshot',
      'ReviewState',
      'StudyAttempt',
      'StudySession',
    ])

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
    `, [['StudyMode', 'ReviewRating', 'QuizQuestionType']])
    expect(enums.rows).toEqual([
      { name: 'QuizQuestionType', values: ['HANZI_TO_MEANING', 'MEANING_TO_HANZI', 'PINYIN_TO_HANZI'] },
      { name: 'ReviewRating', values: ['AGAIN', 'HARD', 'GOOD', 'EASY'] },
      { name: 'StudyMode', values: ['FLASHCARD', 'QUIZ', 'REVIEW', 'WRITING', 'COURSE'] },
    ])

    const columns = await client.query<{
      table_name: string
      column_name: string
      is_nullable: string
      column_default: string | null
      data_type: string
      character_maximum_length: number | null
    }>(`
      SELECT table_name, column_name, is_nullable, column_default,
             data_type, character_maximum_length
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (table_name, column_name) IN (
          ('StudySession', 'startedAt'),
          ('StudyAttempt', 'answeredAt'),
          ('StudyAttempt', 'requestHash'),
          ('StudyAttempt', 'resultSnapshot'),
          ('QuizIssuance', 'requestHash'),
          ('QuizIssuance', 'responseCiphertext'),
          ('QuizIssuance', 'responseNonce'),
          ('QuizIssuance', 'responseTag'),
          ('QuizQuestionSnapshot', 'tokenHash')
        )
      ORDER BY table_name, column_name
    `)
    expect(columns.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ table_name: 'StudySession', column_name: 'startedAt', is_nullable: 'NO', column_default: null }),
      expect.objectContaining({ table_name: 'StudyAttempt', column_name: 'answeredAt', is_nullable: 'NO', column_default: null }),
      expect.objectContaining({ table_name: 'StudyAttempt', column_name: 'requestHash', data_type: 'character', character_maximum_length: 64 }),
      expect.objectContaining({ table_name: 'StudyAttempt', column_name: 'resultSnapshot', data_type: 'jsonb', is_nullable: 'NO' }),
      expect.objectContaining({ table_name: 'QuizIssuance', column_name: 'requestHash', data_type: 'character', character_maximum_length: 64 }),
      expect.objectContaining({ table_name: 'QuizIssuance', column_name: 'responseCiphertext', data_type: 'bytea', is_nullable: 'NO' }),
      expect.objectContaining({ table_name: 'QuizIssuance', column_name: 'responseNonce', data_type: 'bytea', is_nullable: 'NO' }),
      expect.objectContaining({ table_name: 'QuizIssuance', column_name: 'responseTag', data_type: 'bytea', is_nullable: 'NO' }),
      expect.objectContaining({ table_name: 'QuizQuestionSnapshot', column_name: 'tokenHash', data_type: 'character', character_maximum_length: 64 }),
    ]))

    const indexes = await client.query<{ indexname: string }>(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = ANY($1::text[])
      ORDER BY indexname
    `, [['ReviewState', 'StudyAttempt', 'StudySession', 'QuizIssuance', 'QuizQuestionSnapshot']])
    expect(indexes.rows.map(({ indexname }) => indexname)).toEqual([
      'QuizIssuance_pkey',
      'QuizIssuance_sessionId_key',
      'QuizIssuance_userId_idempotencyKey_key',
      'QuizQuestionSnapshot_issuanceId_position_key',
      'QuizQuestionSnapshot_jti_key',
      'QuizQuestionSnapshot_pkey',
      'QuizQuestionSnapshot_tokenHash_key',
      'QuizQuestionSnapshot_userId_expiresAt_idx',
      'ReviewState_pkey',
      'ReviewState_userId_cardId_key',
      'ReviewState_userId_dueAt_idx',
      'StudyAttempt_cardId_idx',
      'StudyAttempt_pkey',
      'StudyAttempt_userId_answeredAt_idx',
      'StudyAttempt_userId_idempotencyKey_key',
      'StudyAttempt_userId_quizQuestionJti_key',
      'StudySession_pkey',
      'StudySession_userId_startedAt_idx',
    ])

    const foreignKeys = await client.query<{ name: string; delete_action: string }>(`
      SELECT constraint_name AS name, delete_rule AS delete_action
      FROM information_schema.referential_constraints
      WHERE constraint_schema = 'public'
        AND constraint_name LIKE ANY($1::text[])
      ORDER BY constraint_name
    `, [['ReviewState_%', 'StudyAttempt_%', 'StudySession_%', 'QuizIssuance_%', 'QuizQuestionSnapshot_%']])
    expect(foreignKeys.rows).toEqual([
      { name: 'QuizIssuance_sessionId_fkey', delete_action: 'CASCADE' },
      { name: 'QuizIssuance_userId_fkey', delete_action: 'CASCADE' },
      { name: 'QuizQuestionSnapshot_cardId_fkey', delete_action: 'SET NULL' },
      { name: 'QuizQuestionSnapshot_deckId_fkey', delete_action: 'SET NULL' },
      { name: 'QuizQuestionSnapshot_issuanceId_fkey', delete_action: 'CASCADE' },
      { name: 'QuizQuestionSnapshot_sessionId_fkey', delete_action: 'SET NULL' },
      { name: 'QuizQuestionSnapshot_userId_fkey', delete_action: 'CASCADE' },
      { name: 'ReviewState_cardId_fkey', delete_action: 'CASCADE' },
      { name: 'ReviewState_userId_fkey', delete_action: 'CASCADE' },
      { name: 'StudyAttempt_cardId_fkey', delete_action: 'SET NULL' },
      { name: 'StudyAttempt_deckId_fkey', delete_action: 'SET NULL' },
      { name: 'StudyAttempt_sessionId_fkey', delete_action: 'SET NULL' },
      { name: 'StudyAttempt_userId_fkey', delete_action: 'CASCADE' },
      { name: 'StudySession_deckId_fkey', delete_action: 'SET NULL' },
      { name: 'StudySession_userId_fkey', delete_action: 'CASCADE' },
    ])
  } finally {
    await client.end()
  }
}

async function restoreLatestSchema(): Promise<void> {
  await recreatePublicSchema()
  await applyAllMigrationsInLexicalOrder()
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

type IdentityFixture = {
  userIds: string[]
  deckIds: string[]
  cardIds: string[]
}
