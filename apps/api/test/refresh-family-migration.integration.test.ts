import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterAll, describe, expect, it } from 'vitest'
import { prisma } from '../src/db/prisma.js'

const initialMigration = new URL(
  '../../../prisma/migrations/20260805170904_init_core/migration.sql',
  import.meta.url,
)
const familyMigration = new URL(
  '../../../prisma/migrations/20260806010000_add_refresh_session_families/migration.sql',
  import.meta.url,
)

describe('refresh session family migration', () => {
  afterAll(() => prisma.$disconnect())

  it('revokes active legacy sessions while preserving the family constraint and index', async () => {
    await prisma.$executeRawUnsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    await prisma.$executeRawUnsafe(await readFile(initialMigration, 'utf8'))

    const userId = randomUUID()
    const revokedId = randomUUID()
    const activeSuccessorId = randomUUID()
    const postUpgradeId = randomUUID()
    const postUpgradeFamilyId = randomUUID()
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

    const migrationSql = await readFile(familyMigration, 'utf8')
    const legacyRevokeMarker = '-- Legacy session chains have no reliable family linkage.'
    const [beforeLegacyRevoke, afterLegacyRevoke] = migrationSql.split(legacyRevokeMarker)
    expect(afterLegacyRevoke).toBeDefined()
    await prisma.$executeRawUnsafe(beforeLegacyRevoke)
    await prisma.$executeRaw`
      INSERT INTO "RefreshSession" ("id", "userId", "familyId", "tokenHash", "expiresAt", "revokedAt")
      VALUES (${postUpgradeId}::uuid, ${userId}::uuid, ${postUpgradeFamilyId}::uuid,
        'post-upgrade-active', CURRENT_TIMESTAMP + INTERVAL '30 days', NULL)
    `
    await prisma.$executeRawUnsafe(`${legacyRevokeMarker}${afterLegacyRevoke}`)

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
    const postUpgradeSession = await prisma.$queryRaw<Array<{ revokedAt: Date | null }>>`
      SELECT "revokedAt" FROM "RefreshSession" WHERE "id" = ${postUpgradeId}::uuid
    `

    expect(activeCount[0].count).toBe(1n)
    expect(postUpgradeSession).toEqual([{ revokedAt: null }])
    expect(familyColumn).toEqual([{ is_nullable: 'NO' }])
    expect(familyIndex).toEqual([{ indexname: 'RefreshSession_familyId_revokedAt_idx' }])
  })
})
