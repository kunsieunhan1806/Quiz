import { PrismaPg } from '@prisma/adapter-pg'
import { pathToFileURL } from 'node:url'
import { PrismaClient } from '../apps/api/src/generated/prisma/client.js'
import { officialLessonOneDeckSeed } from './seed/hsk1-course.js'
import { hsk1Starter } from './seed/hsk1-starter.js'

const SYSTEM_OWNER_ID = '00000000-0000-4000-8000-000000000000'
const OFFICIAL_DECK_ID = '00000000-0000-4000-8000-000000000001'
const INACCESSIBLE_SEED_PASSWORD_HASH = '$argon2id$v=19$m=65536,p=4,t=3$6lNhub8FY4EPGo4MANEbyA$HvI6ZzhylJNSZnesppgugLtA7uG2o9KtrdCssGgAXBc'
const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647

function validateStarterData(): void {
  const uniqueHanzi = new Set(hsk1Starter.map((card) => card.hanzi))
  const hasEmptyField = hsk1Starter.some((card) => Object.values(card).some(
    (value) => !value.trim(),
  ))

  if (hsk1Starter.length !== 30 || uniqueHanzi.size !== 30 || hasEmptyField) {
    throw new Error('HSK 1 starter data must contain 30 unique, complete cards')
  }
}

async function moveCardsToVacantPositions(transaction: Pick<PrismaClient, 'card'>, deckId: string): Promise<void> {
  const cards = await transaction.card.findMany({
    where: { deckId },
    select: { id: true, position: true },
    orderBy: { id: 'asc' },
  })
  const occupiedPositions = new Set(cards.map((card) => card.position))
  const temporaryPositions: number[] = []
  let candidate = INT32_MIN

  while (temporaryPositions.length < cards.length) {
    if (!occupiedPositions.has(candidate)) {
      temporaryPositions.push(candidate)
      occupiedPositions.add(candidate)
    }
    if (candidate === INT32_MAX) break
    candidate += 1
  }
  if (temporaryPositions.length !== cards.length) {
    throw new Error(`No vacant signed 32-bit positions are available for deck ${deckId}`)
  }
  for (const [index, card] of cards.entries()) {
    await transaction.card.update({ where: { id: card.id }, data: { position: temporaryPositions[index] } })
  }
}

export async function seedDatabase(client: PrismaClient): Promise<void> {
  validateStarterData()
  const lessonOneDeck = await officialLessonOneDeckSeed()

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

    const starterCardIds = hsk1Starter.map((card) => card.id)
    const lessonOneCardIds = lessonOneDeck.cards.map((card) => card.id)
    const [existingStarterDeck, existingLessonOneDeck, cardCollisions] = await Promise.all([
      transaction.deck.findUnique({
        where: { id: OFFICIAL_DECK_ID },
        select: { ownerId: true, isOfficialSeed: true },
      }),
      transaction.deck.findUnique({
      where: { id: lessonOneDeck.id },
      select: { ownerId: true, isOfficialSeed: true },
      }),
      transaction.card.findMany({
        where: { id: { in: [...starterCardIds, ...lessonOneCardIds] } },
        select: { id: true, deckId: true },
      }),
    ])
    if (existingStarterDeck && (existingStarterDeck.ownerId !== owner.id || !existingStarterDeck.isOfficialSeed)) {
      throw new Error('Official starter deck already belongs to another owner or is not an official seed deck')
    }
    if (existingLessonOneDeck && (existingLessonOneDeck.ownerId !== owner.id || !existingLessonOneDeck.isOfficialSeed)) {
      throw new Error('Official Lesson 1 deck already belongs to another owner or is not an official seed deck')
    }
    if (cardCollisions.some((card) => starterCardIds.includes(card.id) && card.deckId !== OFFICIAL_DECK_ID)) {
      throw new Error('Official starter card IDs are already assigned to another deck')
    }
    if (cardCollisions.some((card) => lessonOneCardIds.includes(card.id) && card.deckId !== lessonOneDeck.id)) {
      throw new Error('Official Lesson 1 card IDs are already assigned to another deck')
    }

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

    await transaction.card.deleteMany({
      where: { deckId: OFFICIAL_DECK_ID, id: { notIn: starterCardIds } },
    })
    await moveCardsToVacantPositions(transaction, OFFICIAL_DECK_ID)
    for (const [index, card] of hsk1Starter.entries()) {
      await transaction.card.upsert({
        where: { id: card.id },
        update: { ...card, deckId: OFFICIAL_DECK_ID, position: index + 1 },
        create: { ...card, deckId: OFFICIAL_DECK_ID, position: index + 1 },
      })
    }
    await transaction.deck.upsert({
      where: { id: lessonOneDeck.id },
      update: {
        ownerId: owner.id,
        title: lessonOneDeck.title,
        description: lessonOneDeck.description,
        visibility: 'PUBLIC',
        hskLevel: 'HSK1',
        tags: ['lesson 1'],
        isOfficialSeed: true,
      },
      create: {
        id: lessonOneDeck.id,
        ownerId: owner.id,
        title: lessonOneDeck.title,
        description: lessonOneDeck.description,
        visibility: 'PUBLIC',
        hskLevel: 'HSK1',
        tags: ['lesson 1'],
        isOfficialSeed: true,
      },
    })
    await transaction.card.deleteMany({
      where: { deckId: lessonOneDeck.id, id: { notIn: lessonOneCardIds } },
    })
    await moveCardsToVacantPositions(transaction, lessonOneDeck.id)
    for (const [index, card] of lessonOneDeck.cards.entries()) {
      await transaction.card.upsert({
        where: { id: card.id },
        update: { ...card, deckId: lessonOneDeck.id, position: index + 1 },
        create: { ...card, deckId: lessonOneDeck.id, position: index + 1 },
      })
    }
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
