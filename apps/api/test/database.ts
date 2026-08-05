import type { PrismaClient } from '../src/generated/prisma/client.js'
export { assertSafeTestDatabaseUrl } from '../src/db/test-database-safety.js'
import { assertSafeTestDatabaseUrl } from '../src/db/test-database-safety.js'

export async function resetDatabase(client: PrismaClient): Promise<void> {
  assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL)
  await client.$executeRawUnsafe(
    'TRUNCATE TABLE "Card", "Deck", "RefreshSession", "User" RESTART IDENTITY CASCADE',
  )
}
