import { CreateDeckAggregateInput, DeckInput, ReplaceCardsInput, UpdateDeckAggregateInput } from '@hanzi/shared'
import { Type } from '@sinclair/typebox'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { prisma } from '../../db/prisma.js'
import { AppError } from '../../errors.js'
import { DeckRepository } from './deck.repository.js'
import { DeckService } from './deck.service.js'

const deckParams = Type.Object({ id: Type.String({ format: 'uuid' }) })
const deckPatch = Type.Partial(DeckInput)

export async function registerDeckRoutes(app: FastifyInstance): Promise<void> {
  const service = new DeckService(new DeckRepository(prisma))

  app.get('/api/v1/decks', { onRequest: [app.authenticate] }, async (request) => service.listOwned(request.user.id))
  app.post('/api/v1/decks/aggregate', { onRequest: [app.authenticate], schema: { body: CreateDeckAggregateInput } }, async (request, reply) => reply.code(201).send(await service.createDeckAggregate(request.user.id, request.body as typeof CreateDeckAggregateInput.static)))
  app.post('/api/v1/decks', { onRequest: [app.authenticate], schema: { body: DeckInput } }, async (request, reply) => reply.code(201).send(await service.createDeck(request.user.id, request.body as typeof DeckInput.static)))
  app.get('/api/v1/decks/:id', { schema: { params: deckParams } }, async (request) => service.getDeckForViewer((request.params as { id: string }).id, await optionalViewerId(request)))
  app.patch('/api/v1/decks/:id', { onRequest: [app.authenticate], schema: { params: deckParams, body: deckPatch } }, async (request) => service.updateDeck((request.params as { id: string }).id, request.user.id, request.body as Partial<typeof DeckInput.static>))
  app.put('/api/v1/decks/:id/aggregate', { onRequest: [app.authenticate], schema: { params: deckParams, body: UpdateDeckAggregateInput } }, async (request) => service.updateDeckAggregate((request.params as { id: string }).id, request.user.id, request.body as typeof UpdateDeckAggregateInput.static))
  app.delete('/api/v1/decks/:id', { onRequest: [app.authenticate], schema: { params: deckParams } }, async (request, reply) => { await service.deleteDeck((request.params as { id: string }).id, request.user.id); return reply.code(204).send() })
  app.put('/api/v1/decks/:id/cards', { onRequest: [app.authenticate], schema: { params: deckParams, body: ReplaceCardsInput } }, async (request) => service.replaceCards((request.params as { id: string }).id, request.user.id, (request.body as typeof ReplaceCardsInput.static).cards))
  app.post('/api/v1/decks/:id/copy', { onRequest: [app.authenticate], schema: { params: deckParams } }, async (request, reply) => reply.code(201).send(await service.copyDeck((request.params as { id: string }).id, request.user.id)))
  app.get('/api/v1/explore/decks', async (request) => service.searchPublicDecks(parseSearch(request.query)))
}

async function optionalViewerId(request: FastifyRequest): Promise<string | undefined> {
  if (!request.headers.authorization) return undefined
  try { await request.jwtVerify(); return request.user.id } catch { throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required') }
}

function parseSearch(query: unknown): { q?: string; tag?: string; hskLevel?: 'HSK1' | 'HSK2' | 'HSK3' | 'HSK4' | 'HSK5' | 'HSK6'; page?: number; pageSize?: number } {
  const values = query as Record<string, unknown>
  for (const key of ['q', 'tag', 'hskLevel', 'page', 'pageSize']) if (Array.isArray(values[key])) invalidQuery()
  const hsk = values.hskLevel === undefined ? undefined : typeof values.hskLevel === 'string' && ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6'].includes(values.hskLevel) ? values.hskLevel as 'HSK1' | 'HSK2' | 'HSK3' | 'HSK4' | 'HSK5' | 'HSK6' : invalidQuery()
  const tag = stringValue(values.tag)
  if (values.tag !== undefined && (!tag || !tag.trim())) invalidQuery()
  const page = positiveQuery(values.page)
  const pageSize = positiveQuery(values.pageSize)
  const effectivePageSize = Math.min(pageSize ?? 20, 50)
  if (!Number.isSafeInteger((page ?? 1) - 1) || !Number.isSafeInteger(((page ?? 1) - 1) * effectivePageSize)) invalidQuery()
  return { q: stringValue(values.q), tag, hskLevel: hsk, page, pageSize }
}

function stringValue(value: unknown): string | undefined { return typeof value === 'string' ? value : undefined }
function positiveQuery(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) invalidQuery()
  const number = Number(value)
  if (!Number.isSafeInteger(number)) invalidQuery()
  return number
}
function invalidQuery(): never { throw new AppError(400, 'VALIDATION_FAILED', 'Request validation failed') }
