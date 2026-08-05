import type { PrismaClient } from '../src/generated/prisma/client.js'

export async function resetDatabase(client: PrismaClient): Promise<void> {
  await client.$executeRawUnsafe(
    'TRUNCATE TABLE "Card", "Deck", "RefreshSession", "User" RESTART IDENTITY CASCADE',
  )
}
