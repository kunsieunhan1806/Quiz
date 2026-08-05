import { Prisma, type HskLevel, type PrismaClient } from '../../generated/prisma/client.js'

const deckInclude = {
  owner: { select: { id: true, displayName: true } },
  cards: { orderBy: { position: 'asc' } },
} satisfies Prisma.DeckInclude

export type DeckRecord = Prisma.DeckGetPayload<{ include: typeof deckInclude }>
export type DeckWrite = Pick<Prisma.DeckUncheckedCreateInput, 'title' | 'description' | 'visibility' | 'hskLevel' | 'tags'>
export type CardWrite = Omit<Prisma.CardUncheckedCreateInput, 'deckId' | 'position'>

export class DeckRepository {
  constructor(private readonly client: PrismaClient) {}

  findVisibleById(id: string, viewerId: string | undefined): Promise<DeckRecord | null> {
    return this.client.deck.findFirst({
      where: viewerId ? { id, OR: [{ ownerId: viewerId }, { visibility: 'PUBLIC' }] } : { id, visibility: 'PUBLIC' },
      include: deckInclude,
    })
  }

  findById(id: string): Promise<{ id: string; ownerId: string } | null> {
    return this.client.deck.findUnique({ where: { id }, select: { id: true, ownerId: true } })
  }

  findOwnedById(id: string, ownerId: string): Promise<DeckRecord | null> {
    return this.client.deck.findFirst({ where: { id, ownerId }, include: deckInclude })
  }

  listOwned(ownerId: string): Promise<DeckRecord[]> {
    return this.client.deck.findMany({ where: { ownerId }, include: deckInclude, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] })
  }

  create(ownerId: string, data: DeckWrite): Promise<DeckRecord> {
    return this.client.deck.create({ data: { ...data, ownerId }, include: deckInclude })
  }

  updateOwned(id: string, ownerId: string, data: Prisma.DeckUpdateInput): Promise<DeckRecord> {
    return this.client.deck.update({ where: { id, ownerId }, data, include: deckInclude })
  }

  deleteOwned(id: string, ownerId: string): Promise<void> {
    return this.client.deck.delete({ where: { id, ownerId } }).then(() => undefined)
  }

  async replaceCardsOwned(id: string, ownerId: string, cards: CardWrite[]): Promise<DeckRecord> {
    return this.client.$transaction(async (transaction) => {
      const deck = await transaction.deck.findFirst({ where: { id, ownerId }, select: { id: true } })
      if (!deck) throw new Error('OWNERSHIP_LOST')
      await transaction.card.deleteMany({ where: { deckId: id } })
      if (cards.length) await transaction.card.createMany({ data: cards.map((card, index) => ({ ...card, deckId: id, position: index + 1 })) })
      return transaction.deck.findUniqueOrThrow({ where: { id }, include: deckInclude })
    })
  }

  async copy(source: DeckRecord, ownerId: string): Promise<DeckRecord> {
    return this.client.$transaction(async (transaction) => {
      const copy = await transaction.deck.create({
        data: { ownerId, title: `${source.title} \u2014 B\u1ea3n sao`, description: source.description, hskLevel: source.hskLevel, tags: source.tags, sourceDeckId: source.id },
        include: deckInclude,
      })
      if (source.cards.length) await transaction.card.createMany({
        data: source.cards.map(({ id: _id, deckId: _deckId, position: _position, createdAt: _createdAt, updatedAt: _updatedAt, ...card }, index) => ({ ...card, deckId: copy.id, position: index + 1 })),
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
