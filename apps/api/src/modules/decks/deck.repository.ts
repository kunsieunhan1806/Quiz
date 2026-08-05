import { Prisma, type HskLevel, type PrismaClient } from '../../generated/prisma/client.js'

const deckInclude = {
  owner: { select: { id: true, displayName: true } },
  cards: { orderBy: { position: 'asc' } },
} satisfies Prisma.DeckInclude

export type DeckRecord = Prisma.DeckGetPayload<{ include: typeof deckInclude }>
export type DeckWrite = Pick<Prisma.DeckUncheckedCreateInput, 'title' | 'description' | 'visibility' | 'hskLevel' | 'tags'>
export type CardWrite = Omit<Prisma.CardUncheckedCreateInput, 'deckId' | 'position'>
type LockedDeck = { id: string; ownerId: string; visibility: 'PRIVATE' | 'PUBLIC' }
export type OwnedMutation = DeckRecord | 'missing' | 'forbidden' | 'public_minimum'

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

  async updateOwned(id: string, ownerId: string, data: Prisma.DeckUpdateInput): Promise<OwnedMutation> {
    return this.client.$transaction(async (transaction) => {
      const deck = await lockDeck(transaction, id)
      if (!deck) return 'missing'
      if (deck.ownerId !== ownerId) return 'forbidden'
      const cardCount = await transaction.card.count({ where: { deckId: id } })
      const visibility = data.visibility === 'PUBLIC' ? 'PUBLIC' : data.visibility === 'PRIVATE' ? 'PRIVATE' : deck.visibility
      if (visibility === 'PUBLIC' && cardCount < 2) return 'public_minimum'
      return transaction.deck.update({ where: { id }, data, include: deckInclude })
    })
  }

  async deleteOwned(id: string, ownerId: string): Promise<'deleted' | 'missing' | 'forbidden'> {
    return this.client.$transaction(async (transaction) => {
      const deck = await lockDeck(transaction, id)
      if (!deck) return 'missing'
      if (deck.ownerId !== ownerId) return 'forbidden'
      await transaction.deck.delete({ where: { id } })
      return 'deleted'
    })
  }

  async replaceCardsOwned(id: string, ownerId: string, cards: CardWrite[]): Promise<OwnedMutation> {
    return this.client.$transaction(async (transaction) => {
      const deck = await lockDeck(transaction, id)
      if (!deck) return 'missing'
      if (deck.ownerId !== ownerId) return 'forbidden'
      if (deck.visibility === 'PUBLIC' && cards.length < 2) return 'public_minimum'
      await transaction.card.deleteMany({ where: { deckId: id } })
      if (cards.length) await transaction.card.createMany({ data: cards.map((card, index) => ({ ...card, deckId: id, position: index + 1 })) })
      return transaction.deck.findUniqueOrThrow({ where: { id }, include: deckInclude })
    })
  }

  async copyPublic(sourceId: string, ownerId: string): Promise<DeckRecord | null> {
    return this.client.$transaction(async (transaction) => {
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

async function lockDeck(transaction: Prisma.TransactionClient, id: string, visibility?: 'PUBLIC'): Promise<LockedDeck | null> {
  const rows = await transaction.$queryRaw<LockedDeck[]>(Prisma.sql`SELECT id, "ownerId", visibility FROM "Deck" WHERE id = ${id}${visibility ? Prisma.sql` AND visibility = ${visibility}::"DeckVisibility"` : Prisma.empty} FOR UPDATE`)
  return rows[0] ?? null
}
