import type { ApiValidationField, CardWriteInput, CreateDeckAggregateInput, DeckDetail, DeckInput, HskLevel, UpdateDeckAggregateInput } from '@hanzi/shared'
import { AppError } from '../../errors.js'
import type { HskLevel as DatabaseHskLevel } from '../../generated/prisma/client.js'
import { DeckRepository, type DeckRecord, type DeckWrite, type OwnedMutation } from './deck.repository.js'

type DeckPatch = Partial<DeckInput>

export class DeckService {
  constructor(private readonly repository: DeckRepository) {}

  async getDeckForViewer(id: string, viewerId?: string): Promise<DeckDetail> {
    const deck = await this.repository.findVisibleById(id, viewerId)
    if (!deck) throw notFound()
    return present(deck, viewerId)
  }

  async listOwned(ownerId: string): Promise<DeckDetail[]> {
    const decks = await this.repository.listOwned(ownerId)
    return decks.map((deck) => present(deck, ownerId))
  }

  async createDeck(ownerId: string, input: DeckInput): Promise<DeckDetail> {
    const data = normalizeDeck(input, true)
    if (data.visibility === 'PUBLIC') throw publishRequiresCards()
    return present(await this.repository.create(ownerId, data as DeckWrite), ownerId)
  }

  async createDeckAggregate(ownerId: string, input: CreateDeckAggregateInput): Promise<DeckDetail> {
    const data = normalizeDeck(input, true) as DeckWrite
    const cards = normalizeCards(input.cards)
    if (data.visibility === 'PUBLIC' && cards.length < 2) throw publishRequiresCards()
    return presentOwned(await this.repository.createAggregate(ownerId, data, cards), ownerId)
  }

  async updateDeck(id: string, ownerId: string, input: DeckPatch): Promise<DeckDetail> {
    const data = normalizeDeck(input, false)
    return presentOwned(await this.repository.updateOwned(id, ownerId, data), ownerId)
  }

  async updateDeckAggregate(id: string, ownerId: string, input: UpdateDeckAggregateInput): Promise<DeckDetail> {
    const data = normalizeDeck(input, true) as DeckWrite
    const cards = normalizeCards(input.cards)
    return presentOwned(await this.repository.updateAggregateOwned(id, ownerId, input.version, data, cards), ownerId)
  }

  async deleteDeck(id: string, ownerId: string): Promise<void> {
    const result = await this.repository.deleteOwned(id, ownerId)
    if (result === 'user_missing') throw authRequired()
    if (result === 'missing') throw notFound()
    if (result === 'forbidden') throw forbidden()
  }

  async replaceCards(id: string, ownerId: string, cards: CardWriteInput[]): Promise<DeckDetail> {
    const normalized = normalizeCards(cards)
    return presentOwned(await this.repository.replaceCardsOwned(id, ownerId, normalized), ownerId)
  }

  async copyDeck(id: string, ownerId: string): Promise<DeckDetail> {
    const copy = await this.repository.copyPublic(id, ownerId)
    if (copy === 'user_missing') throw authRequired()
    if (!copy) throw notFound()
    return present(copy, ownerId)
  }

  async searchPublicDecks(input: { q?: string; tag?: string; hskLevel?: HskLevel; page?: number; pageSize?: number }): Promise<{ items: DeckDetail[]; page: number; pageSize: number; total: number }> {
    const page = positiveInteger(input.page, 1)
    const pageSize = Math.min(positiveInteger(input.pageSize, 20), 50)
    const query = input.q?.trim()
    const tag = input.tag?.trim().toLowerCase()
    const { records, total } = await this.repository.searchPublic({ query: query || undefined, tag: tag || undefined, hskLevel: input.hskLevel as DatabaseHskLevel | undefined, skip: (page - 1) * pageSize, take: pageSize })
    return { items: records.map((deck) => present(deck)), page, pageSize, total }
  }

}

function normalizeDeck(input: DeckInput | DeckPatch, creating: boolean) {
  const output: Record<string, unknown> = {}
  if (creating || input.title !== undefined) output.title = requiredText(input.title, 120, 'title')
  if (creating || input.description !== undefined) output.description = optionalText(input.description ?? '', 1000, 'description') ?? ''
  if (input.visibility !== undefined) output.visibility = input.visibility
  if (input.hskLevel !== undefined) output.hskLevel = input.hskLevel as DatabaseHskLevel | null
  if (creating || input.tags !== undefined) {
    const tags = [...new Set((input.tags ?? []).map((tag) => tag.trim().toLowerCase()))]
    if (tags.some((tag) => !tag || tag.length > 30) || tags.length > 10) validation('tags')
    output.tags = tags
  }
  return output as { title?: string; description?: string; visibility?: 'PRIVATE' | 'PUBLIC'; hskLevel?: DatabaseHskLevel | null; tags?: string[] }
}

function normalizeCards(inputs: CardWriteInput[]) {
  const cards = inputs.map(normalizeCard)
  if (new Set(cards.map((card) => card.id)).size !== cards.length) validation('cards')
  return cards
}

function normalizeCard(input: CardWriteInput) {
  return {
    id: input.id,
    hanzi: requiredText(input.hanzi, 30, 'hanzi'), pinyin: requiredText(input.pinyin, 100, 'pinyin'), meaningVi: requiredText(input.meaningVi, 200, 'meaningVi'),
    exampleZh: optionalText(input.exampleZh, 300, 'exampleZh'), examplePinyin: optionalText(input.examplePinyin, 300, 'examplePinyin'), exampleVi: optionalText(input.exampleVi, 300, 'exampleVi'),
  }
}

function requiredText(value: string | undefined, maxLength: number, field: string): string {
  const result = value?.trim() ?? ''
  if (!result || result.length > maxLength) validation(field)
  return result
}

function optionalText(value: string | undefined, maxLength: number, field: string): string | null {
  if (value === undefined) return null
  const result = value.trim()
  if (result.length > maxLength) validation(field)
  return result || null
}

function validation(field: string): never { throw new AppError(400, 'VALIDATION_FAILED', 'Request validation failed', [{ field: field as ApiValidationField }]) }
function notFound(): AppError { return new AppError(404, 'DECK_NOT_FOUND', 'Deck not found') }
function forbidden(): AppError { return new AppError(403, 'DECK_FORBIDDEN', 'You do not have permission to modify this deck') }
function authRequired(): AppError { return new AppError(401, 'AUTH_REQUIRED', 'Authentication is required') }
function publishRequiresCards(): AppError { return new AppError(400, 'PUBLISH_REQUIRES_CARDS', 'A public deck requires at least two cards') }
function positiveInteger(value: number | undefined, fallback: number): number { return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback }

function present(deck: DeckRecord, viewerId?: string): DeckDetail {
  return {
    id: deck.id, title: deck.title, description: deck.description, visibility: deck.visibility,
    hskLevel: deck.hskLevel, tags: deck.tags, sourceDeckId: deck.sourceDeckId,
    owner: deck.owner, version: deck.version, createdAt: deck.createdAt.toISOString(), updatedAt: deck.updatedAt.toISOString(),
    cards: deck.cards.map((card) => ({
      id: card.id, position: card.position, hanzi: card.hanzi, pinyin: card.pinyin, meaningVi: card.meaningVi,
      ...(card.exampleZh === null ? {} : { exampleZh: card.exampleZh }),
      ...(card.examplePinyin === null ? {} : { examplePinyin: card.examplePinyin }),
      ...(card.exampleVi === null ? {} : { exampleVi: card.exampleVi }),
    })),
    canEdit: deck.ownerId === viewerId,
    canCopy: deck.visibility === 'PUBLIC',
  }
}

function presentOwned(result: OwnedMutation, ownerId: string): DeckDetail {
  if (result === 'user_missing') throw authRequired()
  if (result === 'missing') throw notFound()
  if (result === 'forbidden') throw forbidden()
  if (result === 'public_minimum') throw publishRequiresCards()
  if (result === 'card_conflict') throw new AppError(409, 'CARD_ID_CONFLICT', 'A card ID is already in use')
  if (result === 'version_conflict') throw new AppError(409, 'DECK_VERSION_CONFLICT', 'The deck was changed in another session')
  return present(result, ownerId)
}
