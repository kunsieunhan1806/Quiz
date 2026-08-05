import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'
import { seedDatabase } from '../../../prisma/seed.js'

describe('seedDatabase', () => {
  beforeEach(async () => {
    await resetDatabase(prisma)
  })
  afterAll(() => prisma.$disconnect())

  it('creates one public 30-card starter deck and stays idempotent', async () => {
    await seedDatabase(prisma)
    await seedDatabase(prisma)

    const decks = await prisma.deck.findMany({
      where: { isOfficialSeed: true },
      include: { cards: true },
    })

    expect(decks).toHaveLength(1)
    expect(decks[0]).toMatchObject({
      title: 'HSK 1 — Khởi đầu',
      visibility: 'PUBLIC',
      hskLevel: 'HSK1',
    })
    expect(decks[0].cards).toHaveLength(30)
    expect(decks[0].cards.every((card) =>
      card.exampleZh && card.examplePinyin && card.exampleVi,
    )).toBe(true)
  })

  it('uses a pre-existing system owner identified by the seed email', async () => {
    const ownerId = '10000000-0000-4000-8000-000000000000'
    await prisma.user.create({
      data: {
        id: ownerId,
        email: 'seed@hanzi.local',
        passwordHash: 'existing-user-hash',
        displayName: 'Existing starter owner',
      },
    })

    await seedDatabase(prisma)

    await expect(prisma.deck.findUniqueOrThrow({
      where: { id: '00000000-0000-4000-8000-000000000001' },
    })).resolves.toMatchObject({ ownerId })
  })
})
