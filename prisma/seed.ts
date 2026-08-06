import { PrismaPg } from '@prisma/adapter-pg'
import { pathToFileURL } from 'node:url'
import { PrismaClient } from '../apps/api/src/generated/prisma/client.js'
import { hsk1Starter } from './seed/hsk1-starter.js'

const SYSTEM_OWNER_ID = '00000000-0000-4000-8000-000000000000'
const OFFICIAL_DECK_ID = '00000000-0000-4000-8000-000000000001'
const INACCESSIBLE_SEED_PASSWORD_HASH = '$argon2id$v=19$m=65536,p=4,t=3$6lNhub8FY4EPGo4MANEbyA$HvI6ZzhylJNSZnesppgugLtA7uG2o9KtrdCssGgAXBc'

function validateStarterData(): void {
  const uniqueHanzi = new Set(hsk1Starter.map((card) => card.hanzi))
  const hasEmptyField = hsk1Starter.some((card) => Object.values(card).some(
    (value) => !value.trim(),
  ))

  if (hsk1Starter.length !== 30 || uniqueHanzi.size !== 30 || hasEmptyField) {
    throw new Error('HSK 1 starter data must contain 30 unique, complete cards')
  }
}

export async function seedDatabase(client: PrismaClient): Promise<void> {
  validateStarterData()

  await client.$transaction(async (transaction) => {
    const owner = await transaction.user.upsert({
      where: { email: 'seed@hanzi.local' },
      update: {
        passwordHash: INACCESSIBLE_SEED_PASSWORD_HASH,
        displayName: 'Hanzi Starter',
        timezone: 'Asia/Bangkok',
      },
      create: {
        id: SYSTEM_OWNER_ID,
        email: 'seed@hanzi.local',
        passwordHash: INACCESSIBLE_SEED_PASSWORD_HASH,
        displayName: 'Hanzi Starter',
        timezone: 'Asia/Bangkok',
      },
    })

    await transaction.deck.upsert({
      where: { id: OFFICIAL_DECK_ID },
      update: {
        ownerId: owner.id,
        title: 'HSK 1 — Khởi đầu',
        description: '30 từ vựng HSK 1 đầu tiên',
        visibility: 'PUBLIC',
        hskLevel: 'HSK1',
        tags: ['hsk 1', 'starter'],
        isOfficialSeed: true,
      },
      create: {
        id: OFFICIAL_DECK_ID,
        ownerId: owner.id,
        title: 'HSK 1 — Khởi đầu',
        description: '30 từ vựng HSK 1 đầu tiên',
        visibility: 'PUBLIC',
        hskLevel: 'HSK1',
        tags: ['hsk 1', 'starter'],
        isOfficialSeed: true,
      },
    })

    await transaction.card.updateMany({
      where: { deckId: OFFICIAL_DECK_ID },
      data: { position: { increment: 1000 } },
    })
    for (const [index, card] of hsk1Starter.entries()) {
      await transaction.card.upsert({
        where: { id: card.id },
        update: { ...card, deckId: OFFICIAL_DECK_ID, position: index + 1 },
        create: { ...card, deckId: OFFICIAL_DECK_ID, position: index + 1 },
      })
    }
    await transaction.card.deleteMany({
      where: { deckId: OFFICIAL_DECK_ID, id: { notIn: hsk1Starter.map((card) => card.id) } },
    })
  })
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL is required')
  }

  const client = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  })
  try {
    await seedDatabase(client)
  } finally {
    await client.$disconnect()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
