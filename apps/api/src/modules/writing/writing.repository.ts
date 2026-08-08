import { Prisma, type PrismaClient } from '../../generated/prisma/client.js'
import type {
  LockedCard,
  LockedDeck,
  LockedStudySession,
} from '../study/study.repository.js'

export class WritingRepository {
  constructor(private readonly client: PrismaClient) {}

  async lockDeck(transaction: Prisma.TransactionClient, id: string): Promise<LockedDeck | null> {
    const rows = await transaction.$queryRaw<LockedDeck[]>(Prisma.sql`
      SELECT id, "ownerId", title, visibility, "isOfficialSeed", version
      FROM "Deck" WHERE id = ${id}::uuid FOR UPDATE
    `)
    return rows[0] ?? null
  }

  async lockStudySession(
    transaction: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedStudySession | null> {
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
}
