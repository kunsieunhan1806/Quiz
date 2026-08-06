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
    const firstRun = await prisma.deck.findFirstOrThrow({
      where: { isOfficialSeed: true }, include: { cards: { orderBy: { position: 'asc' } } },
    })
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
      tags: ['hsk 1', 'starter'],
    })
    expect(decks[0].cards).toHaveLength(30)
    expect(decks[0].cards.every((card) =>
      card.exampleZh && card.examplePinyin && card.exampleVi,
    )).toBe(true)
    expect(decks[0].cards.sort((a, b) => a.position - b.position).map((card) => card.id)).toEqual(
      firstRun.cards.map((card) => card.id),
    )
    expect(firstRun.cards.map((card) => card.id)).toEqual(
      Array.from({ length: 30 }, (_, index) => `00000000-0000-4000-8100-${String(index + 1).padStart(12, '0')}`),
    )
  })

  it('keeps the official deck discoverable by its normalized exact tag', async () => {
    await seedDatabase(prisma)
    const tagged = await prisma.deck.findMany({ where: { visibility: 'PUBLIC', tags: { has: 'hsk 1' } } })
    expect(tagged).toEqual([expect.objectContaining({ id: '00000000-0000-4000-8000-000000000001' })])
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
