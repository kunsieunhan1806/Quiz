import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { officialCourseDeckSeeds } from '../../../prisma/seed/hsk1-course.js'
import { seedDatabase } from '../../../prisma/seed.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'

async function officialDeckSnapshot(deckIds: readonly string[]) {
  const decks = await prisma.deck.findMany({
    where: { isOfficialSeed: true, id: { in: [...deckIds] } },
    include: { cards: { orderBy: { position: 'asc' } } },
    orderBy: { id: 'asc' },
  })
  return decks.map((deck) => ({
    id: deck.id,
    title: deck.title,
    description: deck.description,
    cards: deck.cards.map((card) => ({
      id: card.id,
      hanzi: card.hanzi,
      pinyin: card.pinyin,
      meaningVi: card.meaningVi,
      exampleZh: card.exampleZh,
      examplePinyin: card.examplePinyin,
      exampleVi: card.exampleVi,
      position: card.position,
    })),
  }))
}

describe('official HSK 1 course deck links', () => {
  beforeEach(async () => {
    await resetDatabase(prisma)
  })
  afterAll(() => prisma.$disconnect())

  it('resolves every registered lesson deck and vocabulary card to the seeded database records in order', async () => {
    const seeds = await officialCourseDeckSeeds()
    await seedDatabase(prisma)

    for (const seed of seeds) {
      const deck = await prisma.deck.findUniqueOrThrow({
        where: { id: seed.id },
        include: { cards: { orderBy: { position: 'asc' } } },
      })
      expect(deck.isOfficialSeed).toBe(true)
      expect(deck.title).toBe(seed.title)
      expect(deck.description).toBe(seed.description)
      expect(deck.cards.map((card) => card.id)).toEqual(seed.cards.map((card) => card.id))
      expect(deck.cards.map((card) => card.position)).toEqual(seed.cards.map((_, index) => index + 1))
      expect(deck.cards.map(({ deckId: _deckId, position: _position, createdAt: _createdAt, updatedAt: _updatedAt, ...card }) => card)).toEqual(seed.cards)
    }
  })

  it('produces a byte-stable fifteen-lesson official deck snapshot across two seed runs', async () => {
    const deckIds = (await officialCourseDeckSeeds()).map((seed) => seed.id)
    await seedDatabase(prisma)
    const first = JSON.stringify(await officialDeckSnapshot(deckIds))
    await seedDatabase(prisma)

    expect(JSON.stringify(await officialDeckSnapshot(deckIds))).toBe(first)
    expect(JSON.parse(first)).toHaveLength(15)
  })
})
