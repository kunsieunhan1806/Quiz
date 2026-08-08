import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { Client } from 'pg'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'
import { seedDatabase } from '../../../prisma/seed.js'
import { officialCourseDeckSeeds } from '../../../prisma/seed/hsk1-course.js'

const LESSON_ONE_DECK_ID = '10000000-0000-4000-8101-000000000001'
const LESSON_ONE_CARD_IDS = [
  '10000000-0000-4000-8201-000000000001',
  '10000000-0000-4000-8201-000000000002',
  '10000000-0000-4000-8201-000000000003',
  '10000000-0000-4000-8201-000000000004',
  '10000000-0000-4000-8201-000000000005',
  '10000000-0000-4000-8201-000000000006',
] as const
const STARTER_DECK_ID = '00000000-0000-4000-8000-000000000001'
const STARTER_CARD_IDS = Array.from(
  { length: 30 },
  (_, index) => `00000000-0000-4000-8100-${String(index + 1).padStart(12, '0')}`,
)
const SEED_RACE_LOCK_ID = 1_827_364_981

async function waitForSeedAfterPreflight(client: Client): Promise<void> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const result = await client.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [SEED_RACE_LOCK_ID])
    if (!result.rows[0]?.acquired) return
    await client.query('SELECT pg_advisory_unlock($1::bigint)', [SEED_RACE_LOCK_ID])
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('seed did not enter the post-preflight synchronization point')
}

async function lessonOneSnapshot() {
  const deck = await prisma.deck.findUniqueOrThrow({
    where: { id: LESSON_ONE_DECK_ID },
    include: { cards: { orderBy: { position: 'asc' } } },
  })
  return {
    id: deck.id,
    ownerId: deck.ownerId,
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
  }
}

describe('seedDatabase', () => {
  beforeEach(async () => {
    await resetDatabase(prisma)
  })
  afterAll(() => prisma.$disconnect())

  it('preserves the 30-card starter deck and stays idempotent', async () => {
    await seedDatabase(prisma)
    const firstRun = await prisma.deck.findUniqueOrThrow({
      where: { id: STARTER_DECK_ID }, include: { cards: { orderBy: { position: 'asc' } } },
    })
    await seedDatabase(prisma)

    const decks = await prisma.deck.findMany({
      where: { isOfficialSeed: true },
      include: { cards: true },
    })

    expect(decks).toHaveLength(16)
    const starter = decks.find((deck) => deck.id === '00000000-0000-4000-8000-000000000001')
    expect(starter).toMatchObject({
      visibility: 'PUBLIC',
      hskLevel: 'HSK1',
      tags: ['hsk 1', 'starter'],
    })
    expect(starter?.cards).toHaveLength(30)
    expect(starter?.cards.every((card) =>
      card.exampleZh && card.examplePinyin && card.exampleVi,
    )).toBe(true)
    expect(starter?.cards.sort((a, b) => a.position - b.position).map((card) => card.id)).toEqual(
      firstRun.cards.map((card) => card.id),
    )
    expect(firstRun.cards.map((card) => card.id)).toEqual(
      Array.from({ length: 30 }, (_, index) => `00000000-0000-4000-8100-${String(index + 1).padStart(12, '0')}`),
    )
  })

  it('seeds Lesson 1 twice without changing IDs or duplicating rows', async () => {
    await seedDatabase(prisma)
    const first = await lessonOneSnapshot()
    await seedDatabase(prisma)

    expect(await lessonOneSnapshot()).toEqual(first)
    expect(first.cards).toHaveLength(6)
    expect(first.cards.map((card) => card.id)).toEqual(LESSON_ONE_CARD_IDS)
    expect(first.cards.map((card) => card.hanzi)).toEqual(['你', '好', '您', '你们', '对不起', '没关系'])
    expect(first.cards.map((card) => card.position)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('removes stale cards only from the official Lesson 1 deck', async () => {
    await seedDatabase(prisma)
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: 'seed@hanzi.local' } })
    const otherDeck = await prisma.deck.create({ data: { ownerId: owner.id, title: 'User content' } })
    await prisma.card.createMany({ data: [
      { id: '10000000-0000-4000-8201-000000000099', deckId: LESSON_ONE_DECK_ID, hanzi: '旧', pinyin: 'jiù', meaningVi: 'cũ', position: -999 },
      { id: '10000000-0000-4000-8201-000000000100', deckId: otherDeck.id, hanzi: 'giữ', pinyin: 'bǎo liú', meaningVi: 'giữ lại', position: 1 },
    ] })

    await seedDatabase(prisma)

    await expect(prisma.card.findUnique({ where: { id: '10000000-0000-4000-8201-000000000099' } })).resolves.toBeNull()
    await expect(prisma.card.findUniqueOrThrow({ where: { id: '10000000-0000-4000-8201-000000000100' } })).resolves.toMatchObject({ deckId: otherDeck.id })
  })

  it('rolls back rather than moving a user card that collides with an official Lesson 1 card ID', async () => {
    const user = await prisma.user.create({ data: {
      id: '10000000-0000-4000-8000-000000000101', email: 'learner@example.test', passwordHash: 'hash', displayName: 'Learner',
    } })
    const userDeck = await prisma.deck.create({ data: { ownerId: user.id, title: 'Learner deck' } })
    await prisma.card.create({ data: {
      id: LESSON_ONE_CARD_IDS[0], deckId: userDeck.id, hanzi: '私', pinyin: 'sī', meaningVi: 'riêng tư', position: 1,
    } })

    await expect(seedDatabase(prisma)).rejects.toThrow(/already assigned to another deck/i)

    await expect(prisma.card.findUniqueOrThrow({ where: { id: LESSON_ONE_CARD_IDS[0] } })).resolves.toMatchObject({ deckId: userDeck.id, hanzi: '私' })
    await expect(prisma.deck.findUnique({ where: { id: LESSON_ONE_DECK_ID } })).resolves.toBeNull()
    await expect(prisma.deck.findUnique({ where: { id: '00000000-0000-4000-8000-000000000001' } })).resolves.toBeNull()
  })

  it('rolls back rather than overwriting a user deck that collides with the official Lesson 1 deck ID', async () => {
    const user = await prisma.user.create({ data: {
      id: '10000000-0000-4000-8000-000000000102', email: 'deck-owner@example.test', passwordHash: 'hash', displayName: 'Deck owner',
    } })
    await prisma.deck.create({ data: {
      id: LESSON_ONE_DECK_ID, ownerId: user.id, title: 'Private deck', description: 'Must survive', visibility: 'PRIVATE', tags: ['private'],
    } })
    await prisma.card.create({ data: {
      id: '10000000-0000-4000-8201-000000000101', deckId: LESSON_ONE_DECK_ID, hanzi: '私', pinyin: 'sī', meaningVi: 'riêng tư', position: 1,
    } })

    await expect(seedDatabase(prisma)).rejects.toThrow(/already belongs to another owner/i)

    await expect(prisma.deck.findUniqueOrThrow({ where: { id: LESSON_ONE_DECK_ID } })).resolves.toMatchObject({
      ownerId: user.id, title: 'Private deck', visibility: 'PRIVATE', tags: ['private'],
    })
    await expect(prisma.card.findUniqueOrThrow({ where: { id: '10000000-0000-4000-8201-000000000101' } })).resolves.toMatchObject({ deckId: LESSON_ONE_DECK_ID, hanzi: '私' })
    await expect(prisma.deck.findUnique({ where: { id: '00000000-0000-4000-8000-000000000001' } })).resolves.toBeNull()
  })

  it('rolls back without overwriting a user deck that collides with the starter deck ID', async () => {
    const user = await prisma.user.create({ data: {
      id: '10000000-0000-4000-8000-000000000103', email: 'starter-deck-owner@example.test', passwordHash: 'hash', displayName: 'Starter deck owner',
    } })
    await prisma.deck.create({ data: {
      id: STARTER_DECK_ID, ownerId: user.id, title: 'Private starter collision', description: 'Must survive', visibility: 'PRIVATE', tags: ['private'],
    } })
    await prisma.card.create({ data: {
      id: '10000000-0000-4000-8100-000000000101', deckId: STARTER_DECK_ID, hanzi: '私', pinyin: 'sī', meaningVi: 'riêng tư', position: 1,
    } })

    await expect(seedDatabase(prisma)).rejects.toThrow(/starter deck already belongs to another owner/i)

    await expect(prisma.deck.findUniqueOrThrow({ where: { id: STARTER_DECK_ID } })).resolves.toMatchObject({
      ownerId: user.id, title: 'Private starter collision', visibility: 'PRIVATE', tags: ['private'],
    })
    await expect(prisma.card.findUniqueOrThrow({ where: { id: '10000000-0000-4000-8100-000000000101' } })).resolves.toMatchObject({ deckId: STARTER_DECK_ID, hanzi: '私' })
    await expect(prisma.deck.findUnique({ where: { id: LESSON_ONE_DECK_ID } })).resolves.toBeNull()
  })

  it('rolls back without moving a user card that collides with a starter card ID', async () => {
    const user = await prisma.user.create({ data: {
      id: '10000000-0000-4000-8000-000000000104', email: 'starter-card-owner@example.test', passwordHash: 'hash', displayName: 'Starter card owner',
    } })
    const userDeck = await prisma.deck.create({ data: { ownerId: user.id, title: 'User starter collision' } })
    await prisma.card.create({ data: {
      id: STARTER_CARD_IDS[0], deckId: userDeck.id, hanzi: '私', pinyin: 'sī', meaningVi: 'riêng tư', position: 1,
    } })

    await expect(seedDatabase(prisma)).rejects.toThrow(/starter card IDs are already assigned to another deck/i)

    await expect(prisma.card.findUniqueOrThrow({ where: { id: STARTER_CARD_IDS[0] } })).resolves.toMatchObject({ deckId: userDeck.id, hanzi: '私' })
    await expect(prisma.deck.findUnique({ where: { id: STARTER_DECK_ID } })).resolves.toBeNull()
    await expect(prisma.deck.findUnique({ where: { id: LESSON_ONE_DECK_ID } })).resolves.toBeNull()
  })

  it('normalizes canonical cards from signed 32-bit position boundaries', async () => {
    await seedDatabase(prisma)
    await prisma.card.update({ where: { id: STARTER_CARD_IDS[0] }, data: { position: 2_147_483_647 } })
    await prisma.card.update({ where: { id: LESSON_ONE_CARD_IDS[0] }, data: { position: -2_147_483_648 } })
    await prisma.card.create({ data: {
      id: '10000000-0000-4000-8201-000000000098', deckId: LESSON_ONE_DECK_ID, hanzi: '旧', pinyin: 'jiù', meaningVi: 'cũ', position: -999,
    } })

    await seedDatabase(prisma)

    const starter = await prisma.deck.findUniqueOrThrow({
      where: { id: STARTER_DECK_ID }, include: { cards: { orderBy: { position: 'asc' } } },
    })
    expect(starter.cards.map((card) => card.id)).toEqual(STARTER_CARD_IDS)
    expect(starter.cards.map((card) => card.position)).toEqual(Array.from({ length: 30 }, (_, index) => index + 1))
    expect((await lessonOneSnapshot()).cards.map((card) => card.position)).toEqual([1, 2, 3, 4, 5, 6])
    await expect(prisma.card.findUnique({ where: { id: '10000000-0000-4000-8201-000000000098' } })).resolves.toBeNull()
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

  it('rolls back all starter and lesson writes when a user deck owns the final lesson identity', async () => {
    const lessonFifteen = (await officialCourseDeckSeeds())[14]!
    const user = await prisma.user.create({ data: {
      id: '10000000-0000-4000-8000-000000000105', email: 'last-lesson-owner@example.test', passwordHash: 'hash', displayName: 'Last lesson owner',
    } })
    await prisma.deck.create({ data: {
      id: lessonFifteen.id, ownerId: user.id, title: 'Private last lesson', visibility: 'PRIVATE', tags: ['private'],
    } })

    await expect(seedDatabase(prisma)).rejects.toThrow(/already belongs to another owner/i)

    await expect(prisma.deck.findUnique({ where: { id: STARTER_DECK_ID } })).resolves.toBeNull()
    await expect(prisma.deck.findUnique({ where: { id: LESSON_ONE_DECK_ID } })).resolves.toBeNull()
    await expect(prisma.deck.findUniqueOrThrow({ where: { id: lessonFifteen.id } })).resolves.toMatchObject({ ownerId: user.id, title: 'Private last lesson' })
  })

  it('rolls back all seed writes when a user card owns a Lesson 2 fixed card identity', async () => {
    const lessonTwo = (await officialCourseDeckSeeds())[1]!
    const user = await prisma.user.create({ data: {
      id: '10000000-0000-4000-8000-000000000106', email: 'lesson-two-card@example.test', passwordHash: 'hash', displayName: 'Lesson two card owner',
    } })
    const userDeck = await prisma.deck.create({ data: { ownerId: user.id, title: 'Learner deck' } })
    await prisma.card.create({ data: {
      id: lessonTwo.cards[0]!.id, deckId: userDeck.id, hanzi: '私', pinyin: 'sī', meaningVi: 'riêng tư', position: 1,
    } })

    await expect(seedDatabase(prisma)).rejects.toThrow(/already assigned to another deck/i)

    await expect(prisma.card.findUniqueOrThrow({ where: { id: lessonTwo.cards[0]!.id } })).resolves.toMatchObject({ deckId: userDeck.id, hanzi: '私' })
    await expect(prisma.deck.findUnique({ where: { id: STARTER_DECK_ID } })).resolves.toBeNull()
    await expect(prisma.deck.findUnique({ where: { id: LESSON_ONE_DECK_ID } })).resolves.toBeNull()
  })

  it('fails closed when a system-owned Lesson 3 identity is not marked as an official seed', async () => {
    const lessonThree = (await officialCourseDeckSeeds())[2]!
    const owner = await prisma.user.create({ data: {
      id: '10000000-0000-4000-8000-000000000107', email: 'seed@hanzi.local', passwordHash: 'hash', displayName: 'System owner',
    } })
    await prisma.deck.create({ data: {
      id: lessonThree.id, ownerId: owner.id, title: 'Untrusted system deck', isOfficialSeed: false,
    } })

    await expect(seedDatabase(prisma)).rejects.toThrow(/is not an official seed deck/i)

    await expect(prisma.deck.findUniqueOrThrow({ where: { id: lessonThree.id } })).resolves.toMatchObject({
      ownerId: owner.id, title: 'Untrusted system deck', isOfficialSeed: false,
    })
    await expect(prisma.deck.findUnique({ where: { id: STARTER_DECK_ID } })).resolves.toBeNull()
  })

  it('removes stale cards only from the exact official Lesson 4 deck', async () => {
    const lessonFour = (await officialCourseDeckSeeds())[3]!
    await seedDatabase(prisma)
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: 'seed@hanzi.local' } })
    const userDeck = await prisma.deck.create({ data: { ownerId: owner.id, title: 'Unrelated user cards' } })
    await prisma.card.createMany({ data: [
      { id: '10000000-0000-4000-8204-000000000099', deckId: lessonFour.id, hanzi: '旧', pinyin: 'jiù', meaningVi: 'cũ', position: -999 },
      { id: '10000000-0000-4000-8204-000000000100', deckId: userDeck.id, hanzi: '保留', pinyin: 'bǎoliú', meaningVi: 'giữ lại', position: 1 },
    ] })

    await seedDatabase(prisma)

    await expect(prisma.card.findUnique({ where: { id: '10000000-0000-4000-8204-000000000099' } })).resolves.toBeNull()
    await expect(prisma.card.findUniqueOrThrow({ where: { id: '10000000-0000-4000-8204-000000000100' } })).resolves.toMatchObject({ deckId: userDeck.id })
  })

  it('normalizes Lesson 10 cards from both signed 32-bit position extremes', async () => {
    const lessonTen = (await officialCourseDeckSeeds())[9]!
    await seedDatabase(prisma)
    await prisma.card.update({ where: { id: lessonTen.cards[0]!.id }, data: { position: 2_147_483_647 } })
    await prisma.card.create({ data: {
      id: '10000000-0000-4000-8210-000000000099', deckId: lessonTen.id, hanzi: '旧', pinyin: 'jiù', meaningVi: 'cũ', position: -2_147_483_648,
    } })

    await seedDatabase(prisma)

    const deck = await prisma.deck.findUniqueOrThrow({
      where: { id: lessonTen.id }, include: { cards: { orderBy: { position: 'asc' } } },
    })
    expect(deck.cards.map((card) => card.id)).toEqual(lessonTen.cards.map((card) => card.id))
    expect(deck.cards.map((card) => card.position)).toEqual(lessonTen.cards.map((_, index) => index + 1))
    await expect(prisma.card.findUnique({ where: { id: '10000000-0000-4000-8210-000000000099' } })).resolves.toBeNull()
  })

  it('fails closed instead of taking over a Lesson 10 deck inserted after preflight', async () => {
    const lessonTen = (await officialCourseDeckSeeds())[9]!
    const user = await prisma.user.create({ data: {
      id: '10000000-0000-4000-8000-000000000108', email: 'race-owner@example.test', passwordHash: 'hash', displayName: 'Race owner',
    } })
    const connectionString = process.env.TEST_DATABASE_URL
    if (!connectionString) throw new Error('TEST_DATABASE_URL is required')
    const control = new Client({ connectionString })
    const racer = new Client({ connectionString })
    await Promise.all([control.connect(), racer.connect()])

    try {
      await control.query(`
        CREATE FUNCTION task2_pause_seed_after_preflight() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.id = '${STARTER_DECK_ID}' THEN
            PERFORM pg_advisory_xact_lock(${SEED_RACE_LOCK_ID});
            PERFORM pg_sleep(2);
          END IF;
          RETURN NEW;
        END;
        $$;
      `)
      await control.query(`
        CREATE TRIGGER task2_pause_seed_after_preflight
        BEFORE INSERT ON "Deck"
        FOR EACH ROW EXECUTE FUNCTION task2_pause_seed_after_preflight();
      `)

      const seed = seedDatabase(prisma)
      await waitForSeedAfterPreflight(control)
      await racer.query(
        'INSERT INTO "Deck" ("id", "ownerId", "title", "createdAt", "updatedAt") VALUES ($1, $2, $3, NOW(), NOW())',
        [lessonTen.id, user.id, 'Race-owned Lesson 10'],
      )

      await expect(seed).rejects.toThrow()
      await expect(prisma.deck.findUniqueOrThrow({ where: { id: lessonTen.id } })).resolves.toMatchObject({
        ownerId: user.id, title: 'Race-owned Lesson 10', isOfficialSeed: false,
      })
      await expect(prisma.deck.findUnique({ where: { id: STARTER_DECK_ID } })).resolves.toBeNull()
    } finally {
      await control.query('DROP TRIGGER IF EXISTS task2_pause_seed_after_preflight ON "Deck"')
      await control.query('DROP FUNCTION IF EXISTS task2_pause_seed_after_preflight()')
      await Promise.all([control.end(), racer.end()])
    }
  })
})
