import { PrismaPg } from '@prisma/adapter-pg'
import { pathToFileURL } from 'node:url'
import { PrismaClient } from '../apps/api/src/generated/prisma/client.js'
import { officialCourseDeckSeeds } from './seed/hsk1-course.js'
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

async function seedOfficialLessonDeck(
  transaction: Pick<PrismaClient, 'deck' | 'card'>,
  ownerId: string,
  lessonDeck: Awaited<ReturnType<typeof officialCourseDeckSeeds>>[number],
  order: number,
): Promise<void> {
  const cardIds = lessonDeck.cards.map((card) => card.id)
  await transaction.deck.upsert({
    where: { id: lessonDeck.id },
    update: {
      ownerId,
      title: lessonDeck.title,
      description: lessonDeck.description,
      visibility: 'PUBLIC',
      hskLevel: 'HSK1',
      tags: [`lesson ${order}`],
      isOfficialSeed: true,
    },
    create: {
      id: lessonDeck.id,
      ownerId,
      title: lessonDeck.title,
      description: lessonDeck.description,
      visibility: 'PUBLIC',
      hskLevel: 'HSK1',
      tags: [`lesson ${order}`],
      isOfficialSeed: true,
    },
  })
  await transaction.card.deleteMany({ where: { deckId: lessonDeck.id, id: { notIn: cardIds } } })
  await moveCardsToVacantPositions(transaction, lessonDeck.id)
  for (const [index, card] of lessonDeck.cards.entries()) {
    await transaction.card.upsert({
      where: { id: card.id },
      update: { ...card, deckId: lessonDeck.id, position: index + 1 },
      create: { ...card, deckId: lessonDeck.id, position: index + 1 },
    })
  }
}

export async function seedDatabase(client: PrismaClient): Promise<void> {
  validateStarterData()
  const lessonDecks = await officialCourseDeckSeeds()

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
    const officialDecks = [
      { id: OFFICIAL_DECK_ID, label: 'Official starter deck' },
      ...lessonDecks.map((deck, index) => ({ id: deck.id, label: `Official Lesson ${index + 1} deck` })),
    ]
    const expectedCardDeckIds = new Map([
      ...starterCardIds.map((id) => [id, OFFICIAL_DECK_ID]),
      ...lessonDecks.flatMap((deck) => deck.cards.map((card) => [card.id, deck.id] as const)),
    ])
    const [existingDecks, cardCollisions] = await Promise.all([
      transaction.deck.findMany({
        where: { id: { in: officialDecks.map((deck) => deck.id) } },
        select: { id: true, ownerId: true, isOfficialSeed: true },
      }),
      transaction.card.findMany({
        where: { id: { in: [...expectedCardDeckIds.keys()] } },
        select: { id: true, deckId: true },
      }),
    ])
    const existingDeckById = new Map(existingDecks.map((deck) => [deck.id, deck]))
    for (const deck of officialDecks) {
      const existing = existingDeckById.get(deck.id)
      if (existing && (existing.ownerId !== owner.id || !existing.isOfficialSeed)) {
        throw new Error(`${deck.label} already belongs to another owner or is not an official seed deck`)
      }
    }
    if (cardCollisions.some((card) => expectedCardDeckIds.get(card.id) !== card.deckId)) {
      const starterCardCollision = cardCollisions.some((card) => starterCardIds.includes(card.id) && card.deckId !== OFFICIAL_DECK_ID)
      throw new Error(starterCardCollision
        ? 'Official starter card IDs are already assigned to another deck'
        : 'Official lesson card IDs are already assigned to another deck')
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
    for (const [index, lessonDeck] of lessonDecks.entries()) {
      await seedOfficialLessonDeck(transaction, owner.id, lessonDeck, index + 1)
    }
  }, { isolationLevel: 'Serializable' })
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
