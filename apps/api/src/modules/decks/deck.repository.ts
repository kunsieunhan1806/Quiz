import { Prisma, type HskLevel, type PrismaClient } from '../../generated/prisma/client.js'

const deckInclude = {
  owner: { select: { id: true, displayName: true } },
  cards: { orderBy: { position: 'asc' } },
} satisfies Prisma.DeckInclude

export type DeckRecord = Prisma.DeckGetPayload<{ include: typeof deckInclude }>
export type DeckWrite = Pick<Prisma.DeckUncheckedCreateInput, 'title' | 'description' | 'visibility' | 'hskLevel' | 'tags'>
export type CardWrite = Pick<Prisma.CardUncheckedCreateInput, 'id' | 'hanzi' | 'pinyin' | 'meaningVi' | 'exampleZh' | 'examplePinyin' | 'exampleVi'> & { id: string }
type LockedDeck = { id: string; ownerId: string; visibility: 'PRIVATE' | 'PUBLIC'; version: number }
export type OwnedMutation = DeckRecord | 'user_missing' | 'missing' | 'forbidden' | 'public_minimum' | 'card_conflict' | 'version_conflict'

class CardIdentityConflict extends Error {}

export class DeckRepository {
  constructor(private readonly client: PrismaClient) {}

  findVisibleById(id: string, viewerId: string | undefined): Promise<DeckRecord | null> {
    return this.client.deck.findFirst({
      where: viewerId ? { id, OR: [{ ownerId: viewerId }, { visibility: 'PUBLIC' }] } : { id, visibility: 'PUBLIC' },
      include: deckInclude,
    })
  }

  listOwned(ownerId: string): Promise<DeckRecord[]> {
    return this.client.deck.findMany({ where: { ownerId }, include: deckInclude, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] })
  }

  create(ownerId: string, data: DeckWrite): Promise<DeckRecord> {
    return this.client.deck.create({ data: { ...data, ownerId }, include: deckInclude })
  }

  async createAggregate(ownerId: string, data: DeckWrite, cards: CardWrite[]): Promise<OwnedMutation> {
    try {
      return await this.client.$transaction(async (transaction) => {
        if (!await lockActingUser(transaction, ownerId)) return 'user_missing'
        if (await hasForeignCardId(transaction, cards.map((card) => card.id))) return 'card_conflict'
        const deck = await transaction.deck.create({ data: { ...data, ownerId } })
        if (!await synchronizeCards(transaction, deck.id, cards)) throw new CardIdentityConflict()
        return transaction.deck.findUniqueOrThrow({ where: { id: deck.id }, include: deckInclude })
      })
    } catch (error) {
      if (error instanceof CardIdentityConflict || isUniqueConstraint(error)) return 'card_conflict'
      throw error
    }
  }

  async updateAggregateOwned(id: string, ownerId: string, version: number, data: DeckWrite, cards: CardWrite[]): Promise<OwnedMutation> {
    const userLockHints = await findDestructiveDeckUserLockHints(this.client, id, ownerId)
    try {
      return await this.client.$transaction(async (transaction) => {
        if (!await lockUsersBeforeDeck(transaction, userLockHints, ownerId)) return 'user_missing'
        const deck = await lockDeck(transaction, id)
        if (!deck) return 'missing'
        if (deck.ownerId !== ownerId) return 'forbidden'
        if (deck.version !== version) return 'version_conflict'
        const visibility = data.visibility ?? deck.visibility
        if (visibility === 'PUBLIC' && cards.length < 2) return 'public_minimum'
        if (!await synchronizeCards(transaction, id, cards)) return 'card_conflict'
        await transaction.deck.update({ where: { id }, data: { ...data, version: { increment: 1 } } })
        return transaction.deck.findUniqueOrThrow({ where: { id }, include: deckInclude })
      })
    } catch (error) {
      if (isUniqueConstraint(error)) return 'card_conflict'
      throw error
    }
  }

  async updateOwned(id: string, ownerId: string, data: Prisma.DeckUpdateInput): Promise<OwnedMutation> {
    return this.client.$transaction(async (transaction) => {
      if (!await lockActingUser(transaction, ownerId)) return 'user_missing'
      const deck = await lockDeck(transaction, id)
      if (!deck) return 'missing'
      if (deck.ownerId !== ownerId) return 'forbidden'
      const cardCount = await transaction.card.count({ where: { deckId: id } })
      const visibility = data.visibility === 'PUBLIC' ? 'PUBLIC' : data.visibility === 'PRIVATE' ? 'PRIVATE' : deck.visibility
      if (visibility === 'PUBLIC' && cardCount < 2) return 'public_minimum'
      return transaction.deck.update({ where: { id }, data: { ...data, version: { increment: 1 } }, include: deckInclude })
    })
  }

  async deleteOwned(id: string, ownerId: string): Promise<'deleted' | 'user_missing' | 'missing' | 'forbidden'> {
    const userLockHints = await findDestructiveDeckUserLockHints(this.client, id, ownerId)
    return this.client.$transaction(async (transaction) => {
      if (!await lockUsersBeforeDeck(transaction, userLockHints, ownerId)) return 'user_missing'
      const deck = await lockDeck(transaction, id)
      if (!deck) return 'missing'
      if (deck.ownerId !== ownerId) return 'forbidden'
      await transaction.deck.delete({ where: { id } })
      return 'deleted'
    })
  }

  async replaceCardsOwned(id: string, ownerId: string, cards: CardWrite[]): Promise<OwnedMutation> {
    const userLockHints = await findDestructiveDeckUserLockHints(this.client, id, ownerId)
    try {
      return await this.client.$transaction(async (transaction) => {
        if (!await lockUsersBeforeDeck(transaction, userLockHints, ownerId)) return 'user_missing'
        const deck = await lockDeck(transaction, id)
        if (!deck) return 'missing'
        if (deck.ownerId !== ownerId) return 'forbidden'
        if (deck.visibility === 'PUBLIC' && cards.length < 2) return 'public_minimum'
        if (!await synchronizeCards(transaction, id, cards)) return 'card_conflict'
        await transaction.deck.update({ where: { id }, data: { version: { increment: 1 } } })
        return transaction.deck.findUniqueOrThrow({ where: { id }, include: deckInclude })
      })
    } catch (error) {
      if (isUniqueConstraint(error)) return 'card_conflict'
      throw error
    }
  }

  async copyPublic(sourceId: string, ownerId: string): Promise<DeckRecord | 'user_missing' | null> {
    return this.client.$transaction(async (transaction) => {
      if (!await lockActingUser(transaction, ownerId)) return 'user_missing'
      const source = await lockDeck(transaction, sourceId, 'PUBLIC')
      if (!source) return null
      const sourceRecord = await transaction.deck.findUniqueOrThrow({ where: { id: source.id }, include: deckInclude })
      const suffix = ' \u2014 B\u1ea3n sao'
      const title = `${sourceRecord.title.slice(0, 120 - suffix.length)}${suffix}`
      const copy = await transaction.deck.create({
        data: { ownerId, title, description: sourceRecord.description, hskLevel: sourceRecord.hskLevel, tags: sourceRecord.tags, sourceDeckId: sourceRecord.id },
        include: deckInclude,
      })
      if (sourceRecord.cards.length) await transaction.card.createMany({
        data: sourceRecord.cards.map(({ id: _id, deckId: _deckId, position: _position, createdAt: _createdAt, updatedAt: _updatedAt, ...card }, index) => ({ ...card, deckId: copy.id, position: index + 1 })),
      })
      return transaction.deck.findUniqueOrThrow({ where: { id: copy.id }, include: deckInclude })
    })
  }

  async searchPublic(options: { query?: string; tag?: string; hskLevel?: HskLevel; skip: number; take: number }): Promise<{ records: DeckRecord[]; total: number }> {
    const where: Prisma.DeckWhereInput = {
      visibility: 'PUBLIC',
      ...(options.hskLevel ? { hskLevel: options.hskLevel } : {}),
      ...(options.tag ? { tags: { has: options.tag } } : {}),
      ...(options.query ? { OR: [{ title: { contains: options.query, mode: 'insensitive' } }, { description: { contains: options.query, mode: 'insensitive' } }] } : {}),
    }
    const [records, total] = await this.client.$transaction([
      this.client.deck.findMany({ where, include: deckInclude, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip: options.skip, take: options.take }),
      this.client.deck.count({ where }),
    ])
    return { records, total }
  }
}

async function synchronizeCards(transaction: Prisma.TransactionClient, deckId: string, cards: CardWrite[]): Promise<boolean> {
  const ids = cards.map((card) => card.id)
  if (await hasForeignCardId(transaction, ids, deckId)) return false
  const existing = new Set((await transaction.card.findMany({ where: { deckId }, select: { id: true } })).map((card) => card.id))
  await transaction.card.updateMany({ where: { deckId }, data: { position: { increment: 1000 } } })
  for (const [index, card] of cards.entries()) {
    const data = { ...card, deckId, position: index + 1 }
    if (existing.has(card.id)) await transaction.card.update({ where: { id: card.id }, data })
    else await transaction.card.create({ data })
  }
  await transaction.card.deleteMany({ where: { deckId, ...(ids.length ? { id: { notIn: ids } } : {}) } })
  return true
}

async function hasForeignCardId(transaction: Prisma.TransactionClient, ids: string[], deckId?: string): Promise<boolean> {
  if (!ids.length) return false
  return Boolean(await transaction.card.findFirst({
    where: { id: { in: ids }, ...(deckId ? { deckId: { not: deckId } } : {}) },
    select: { id: true },
  }))
}

function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}

async function lockActingUser(transaction: Prisma.TransactionClient, id: string): Promise<boolean> {
  const rows = await transaction.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM "User" WHERE id = ${id}::uuid FOR UPDATE
  `)
  return rows.length === 1
}

async function lockUsersBeforeDeck(
  transaction: Prisma.TransactionClient,
  userIds: string[],
  actingUserId: string,
): Promise<boolean> {
  let actingUserExists = false
  for (const userId of [...new Set(userIds)].sort()) {
    const exists = await lockActingUser(transaction, userId)
    if (userId === actingUserId) actingUserExists = exists
  }
  return actingUserExists
}

async function findDestructiveDeckUserLockHints(
  client: PrismaClient,
  deckId: string,
  actingUserId: string,
): Promise<string[]> {
  const deckHint = await client.deck.findUnique({ where: { id: deckId }, select: { ownerId: true } })
  if (!deckHint || deckHint.ownerId !== actingUserId) return [actingUserId]
  const rows = await client.$queryRaw<{ userId: string }[]>(Prisma.sql`
    SELECT DISTINCT affected."userId"
    FROM (
      SELECT session."userId"
      FROM "StudySession" session
      WHERE session."deckId" = ${deckId}::uuid
      UNION
      SELECT attempt."userId"
      FROM "StudyAttempt" attempt
      WHERE attempt."deckId" = ${deckId}::uuid
         OR attempt."cardId" IN (SELECT id FROM "Card" WHERE "deckId" = ${deckId}::uuid)
      UNION
      SELECT snapshot."userId"
      FROM "QuizQuestionSnapshot" snapshot
      WHERE snapshot."deckId" = ${deckId}::uuid
         OR snapshot."cardId" IN (SELECT id FROM "Card" WHERE "deckId" = ${deckId}::uuid)
      UNION
      SELECT copy."ownerId" AS "userId"
      FROM "Deck" copy
      WHERE copy."sourceDeckId" = ${deckId}::uuid
    ) affected
    ORDER BY affected."userId"
  `)
  return [actingUserId, ...rows.map((row) => row.userId)]
}

async function lockDeck(transaction: Prisma.TransactionClient, id: string, visibility?: 'PUBLIC'): Promise<LockedDeck | null> {
  const rows = await transaction.$queryRaw<LockedDeck[]>(Prisma.sql`SELECT id, "ownerId", visibility, version FROM "Deck" WHERE id = ${id}${visibility ? Prisma.sql` AND visibility = ${visibility}::"DeckVisibility"` : Prisma.empty} FOR UPDATE`)
  return rows[0] ?? null
}
