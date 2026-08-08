import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { prisma } from '../src/db/prisma.js'
import { assertSafeTestDatabaseUrl } from './database.js'

const migrationsRoot = new URL('../../../prisma/migrations/', import.meta.url)
const initialMigration = new URL(
  '../../../prisma/migrations/20260805170904_init_core/migration.sql',
  import.meta.url,
)
const familyMigration = new URL(
  '../../../prisma/migrations/20260806010000_add_refresh_session_families/migration.sql',
  import.meta.url,
)
const stableCardsMigration = new URL(
  '../../../prisma/migrations/20260806080000_stable_cards_and_deck_versions/migration.sql',
  import.meta.url,
)
describe('refresh session family migration', () => {
  afterAll(() => prisma.$disconnect())
  afterEach(ensureLatestSchema)

  it('adds deck versions while normalizing only official card identities and tags', async () => {
    await prisma.$executeRawUnsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    await prisma.$executeRawUnsafe(await readFile(initialMigration, 'utf8'))
    await applyMigration(await readFile(familyMigration, 'utf8'))

    const ownerId = randomUUID()
    const officialDeckId = '00000000-0000-4000-8000-000000000001'
    const userDeckId = randomUUID()
    const userCardId = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO "User" ("id", "email", "passwordHash", "displayName", "updatedAt")
      VALUES (${ownerId}::uuid, 'cards-upgrade@example.com', 'hash', 'Upgrade learner', CURRENT_TIMESTAMP)
    `
    await prisma.$executeRaw`
      INSERT INTO "Deck" ("id", "ownerId", "title", "tags", "isOfficialSeed", "updatedAt")
      VALUES
        (${officialDeckId}::uuid, ${ownerId}::uuid, 'Official', ARRAY['HSK1', ' Basics '], true, CURRENT_TIMESTAMP),
        (${userDeckId}::uuid, ${ownerId}::uuid, 'User deck', ARRAY['Personal'], false, CURRENT_TIMESTAMP)
    `
    await prisma.$executeRaw`
      INSERT INTO "Card" ("id", "deckId", "hanzi", "pinyin", "meaningVi", "position", "updatedAt")
      VALUES
        (${randomUUID()}::uuid, ${officialDeckId}::uuid, '一', 'yī', 'one', 1, CURRENT_TIMESTAMP),
        (${randomUUID()}::uuid, ${officialDeckId}::uuid, '二', 'èr', 'two', 2, CURRENT_TIMESTAMP),
        (${userCardId}::uuid, ${userDeckId}::uuid, '人', 'rén', 'person', 1, CURRENT_TIMESTAMP)
    `

    await applyMigration(await readFile(stableCardsMigration, 'utf8'))

    const decks = await prisma.$queryRaw<Array<{ id: string; tags: string[]; version: number }>>`
      SELECT id::text, tags, version FROM "Deck" ORDER BY title
    `
    const cards = await prisma.$queryRaw<Array<{ id: string; deckId: string; position: number }>>`
      SELECT id::text, "deckId"::text, position FROM "Card" ORDER BY "deckId", position
    `
    expect(decks[0]).toMatchObject({ id: officialDeckId, version: 1 })
    expect(decks[0].tags).toHaveLength(2)
    expect(decks[0].tags).toEqual(expect.arrayContaining(['basics', 'hsk1']))
    expect(decks[1]).toEqual({ id: userDeckId, tags: ['Personal'], version: 1 })
    expect(cards).toContainEqual({
      id: '00000000-0000-4000-8100-000000000001',
      deckId: officialDeckId,
      position: 1,
    })
    expect(cards).toContainEqual({
      id: '00000000-0000-4000-8100-000000000002',
      deckId: officialDeckId,
      position: 2,
    })
    expect(cards).toContainEqual({ id: userCardId, deckId: userDeckId, position: 1 })
  })

  it('revokes active legacy sessions while preserving the family constraint and index', async () => {
    await prisma.$executeRawUnsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    await prisma.$executeRawUnsafe(await readFile(initialMigration, 'utf8'))

    const userId = randomUUID()
    const revokedId = randomUUID()
    const activeSuccessorId = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO "User" ("id", "email", "passwordHash", "displayName", "updatedAt")
      VALUES (${userId}::uuid, 'legacy@example.com', 'hash', 'Legacy learner', CURRENT_TIMESTAMP)
    `
    await prisma.$executeRaw`
      INSERT INTO "RefreshSession" ("id", "userId", "tokenHash", "expiresAt", "revokedAt")
      VALUES
        (${revokedId}::uuid, ${userId}::uuid, 'legacy-revoked', CURRENT_TIMESTAMP + INTERVAL '30 days', CURRENT_TIMESTAMP),
        (${activeSuccessorId}::uuid, ${userId}::uuid, 'legacy-active-successor', CURRENT_TIMESTAMP + INTERVAL '30 days', NULL)
    `

    await applyMigration(await readFile(familyMigration, 'utf8'))

    const activeCount = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count FROM "RefreshSession" WHERE "revokedAt" IS NULL
    `
    const familyColumn = await prisma.$queryRaw<Array<{ is_nullable: string }>>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'RefreshSession' AND column_name = 'familyId'
    `
    const familyIndex = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'RefreshSession'
        AND indexname = 'RefreshSession_familyId_revokedAt_idx'
    `

    expect(activeCount[0].count).toBe(0n)
    expect(familyColumn).toEqual([{ is_nullable: 'NO' }])
    expect(familyIndex).toEqual([{ indexname: 'RefreshSession_familyId_revokedAt_idx' }])
  })

  it('restores the complete latest schema after an init-only migration failure', async () => {
    const earlyMigration = async () => {
      await prisma.$executeRawUnsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
      await prisma.$executeRawUnsafe(await readFile(initialMigration, 'utf8'))
      throw new Error('simulated failure after the initial migration')
    }

    await expect(earlyMigration()).rejects.toThrow('simulated failure after the initial migration')
    await ensureLatestSchema()

    const familyColumn = await prisma.$queryRaw<Array<{ is_nullable: string }>>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'RefreshSession' AND column_name = 'familyId'
    `
    const familyIndex = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'RefreshSession'
        AND indexname = 'RefreshSession_familyId_revokedAt_idx'
    `
    const latestTables = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('ReviewState', 'StudyAttempt', 'StudySession', 'QuizIssuance', 'QuizQuestionSnapshot')
      ORDER BY table_name
    `

    expect(familyColumn).toEqual([{ is_nullable: 'NO' }])
    expect(familyIndex).toEqual([{ indexname: 'RefreshSession_familyId_revokedAt_idx' }])
    expect(latestTables.map(({ table_name }) => table_name)).toEqual([
      'QuizIssuance',
      'QuizQuestionSnapshot',
      'ReviewState',
      'StudyAttempt',
      'StudySession',
    ])
  })

  it('atomically blocks an old-schema writer until family constraints are committed', async () => {
    await prisma.$executeRawUnsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    await prisma.$executeRawUnsafe(await readFile(initialMigration, 'utf8'))

    const userId = randomUUID()
    const legacySessionId = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO "User" ("id", "email", "passwordHash", "displayName", "updatedAt")
      VALUES (${userId}::uuid, 'atomic@example.com', 'hash', 'Atomic learner', CURRENT_TIMESTAMP)
    `
    await prisma.$executeRaw`
      INSERT INTO "RefreshSession" ("id", "userId", "tokenHash", "expiresAt", "revokedAt")
      VALUES (${legacySessionId}::uuid, ${userId}::uuid,
        'legacy-active-before-lock', CURRENT_TIMESTAMP + INTERVAL '30 days', NULL)
    `

    const migrationSql = await readFile(familyMigration, 'utf8')
    const notNullStatement = 'ALTER TABLE "RefreshSession" ALTER COLUMN "familyId" SET NOT NULL;'
    const [beforeNotNull, afterNotNull] = migrationSql.split(notNullStatement)
    expect(afterNotNull).toBeDefined()

    const connectionString = process.env.TEST_DATABASE_URL
    if (!connectionString) throw new Error('TEST_DATABASE_URL is required')
    const migrator = new Client({ connectionString })
    const legacyWriter = new Client({ connectionString })
    const observer = new Client({ connectionString })
    await Promise.all([migrator.connect(), legacyWriter.connect(), observer.connect()])

    try {
      await migrator.query(beforeNotNull)
      const backend = await legacyWriter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      const legacyInsert = legacyWriter.query({
        text: `
          INSERT INTO "RefreshSession" ("id", "userId", "tokenHash", "expiresAt", "revokedAt")
          VALUES ($1::uuid, $2::uuid, 'old-writer-token', CURRENT_TIMESTAMP + INTERVAL '30 days', NULL)
        `,
        values: [randomUUID(), userId],
      })

      await waitForBlockedLock(observer, backend.rows[0].pid)
      await expect(migrator.query(`${notNullStatement}${afterNotNull}`)).resolves.toBeDefined()
      await expect(legacyInsert).rejects.toMatchObject({ code: '23502' })

      const postUpgradeId = randomUUID()
      await prisma.$executeRaw`
        INSERT INTO "RefreshSession" ("id", "userId", "familyId", "tokenHash", "expiresAt", "revokedAt")
        VALUES (${postUpgradeId}::uuid, ${userId}::uuid, ${randomUUID()}::uuid,
          'post-migration-token', CURRENT_TIMESTAMP + INTERVAL '30 days', NULL)
      `

      const activeCount = await prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count FROM "RefreshSession" WHERE "revokedAt" IS NULL
      `
      const legacySession = await prisma.$queryRaw<Array<{ revokedAt: Date | null }>>`
        SELECT "revokedAt" FROM "RefreshSession" WHERE "id" = ${legacySessionId}::uuid
      `
      const familyColumn = await prisma.$queryRaw<Array<{ is_nullable: string }>>`
        SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'RefreshSession' AND column_name = 'familyId'
      `
      expect(activeCount[0].count).toBe(1n)
      expect(legacySession[0].revokedAt).toBeInstanceOf(Date)
      expect(familyColumn).toEqual([{ is_nullable: 'NO' }])
    } finally {
      await Promise.all([migrator.end(), legacyWriter.end(), observer.end()])
    }
  })
})

async function waitForBlockedLock(observer: Client, pid: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const blocked = await observer.query<{ blocked: boolean }>({
      text: 'SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted) AS blocked',
      values: [pid],
    })
    if (blocked.rows[0].blocked) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('old-schema writer did not block on the migration lock')
}

async function applyMigration(sql: string): Promise<void> {
  const client = new Client({ connectionString: testDatabaseUrl() })
  await client.connect()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

async function ensureLatestSchema(): Promise<void> {
  assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL)
  const client = new Client({ connectionString: testDatabaseUrl() })
  await client.connect()
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    for (const migration of await migrationDirectories()) {
      const sql = await readFile(new URL(`${migration}/migration.sql`, migrationsRoot), 'utf8')
      await client.query(sql)
    }
  } finally {
    await client.end()
  }
}

async function migrationDirectories(): Promise<string[]> {
  const entries = await readdir(migrationsRoot, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory() && /^\d+_/.test(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right))
}

function testDatabaseUrl(): string {
  const connectionString = process.env.TEST_DATABASE_URL
  if (!connectionString) throw new Error('TEST_DATABASE_URL is required')
  return connectionString
}
