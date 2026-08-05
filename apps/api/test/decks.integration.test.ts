import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'

const secret = 'test-secret-that-is-at-least-thirty-two-characters-long'
const user = { email: 'deck-owner@example.com', password: 'correct horse battery staple', displayName: 'Deck Owner' }

describe('deck and card API', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []
  beforeEach(async () => { await resetDatabase(prisma) })
  afterAll(async () => { await Promise.all(apps.map((app) => app.close())); await prisma.$disconnect() })

  async function app() { const instance = await buildApp({ logger: false, jwtAccessSecret: secret }); apps.push(instance); return instance }
  async function token(instance: Awaited<ReturnType<typeof buildApp>>, data = user) {
    return (await instance.inject({ method: 'POST', url: '/api/v1/auth/register', payload: data })).json().accessToken as string
  }
  const auth = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` })

  it('creates, updates and deletes a normalized private deck for its owner', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const created = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(accessToken), payload: { title: '  My deck  ', description: '  Notes  ', tags: [' HSK 1 ', 'hsk 1', 'Travel'] } })
    expect(created.statusCode).toBe(201)
    expect(created.json()).toMatchObject({ title: 'My deck', description: 'Notes', visibility: 'PRIVATE', tags: ['hsk 1', 'travel'], canEdit: true, canCopy: false })
    const id = created.json().id as string
    const updated = await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: auth(accessToken), payload: { visibility: 'PUBLIC', title: ' Published ' } })
    expect(updated.statusCode).toBe(400)
    expect(updated.json().error).toMatchObject({ code: 'PUBLISH_REQUIRES_CARDS' })
    const deleted = await instance.inject({ method: 'DELETE', url: `/api/v1/decks/${id}`, headers: auth(accessToken) })
    expect(deleted.statusCode).toBe(204)
  })

  it('replaces cards in stable unique positions and requires two valid cards to publish', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const deck = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(accessToken), payload: { title: 'Cards' } })
    const id = deck.json().id as string
    const cards = [{ hanzi: '你', pinyin: ' nǐ ', meaningVi: ' bạn ' }, { hanzi: '好', pinyin: 'hǎo', meaningVi: ' tốt ', exampleZh: '你好' }]
    const replaced = await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(accessToken), payload: { cards } })
    expect(replaced.statusCode).toBe(200)
    expect(replaced.json().cards).toEqual(expect.arrayContaining([expect.objectContaining({ position: 1, hanzi: '你', pinyin: 'nǐ', meaningVi: 'bạn' }), expect.objectContaining({ position: 2, hanzi: '好', meaningVi: 'tốt' })]))
    const published = await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: auth(accessToken), payload: { visibility: 'PUBLIC' } })
    expect(published.statusCode).toBe(200)
    expect(published.json()).toMatchObject({ visibility: 'PUBLIC' })
  })

  it('keeps positions unique when card replacement requests overlap', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const deck = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(accessToken), payload: { title: 'Concurrent cards' } })
    const id = deck.json().id as string
    const replacement = (hanzi: string) => instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(accessToken), payload: { cards: [{ hanzi, pinyin: 'pīn', meaningVi: 'nghĩa' }, { hanzi: `${hanzi}好`, pinyin: 'hǎo', meaningVi: 'tốt' }] } })
    const results = await Promise.all([replacement('甲'), replacement('乙')])
    expect(results.map((result) => result.statusCode)).toEqual([200, 200])
    const persisted = await prisma.card.findMany({ where: { deckId: id }, orderBy: { position: 'asc' } })
    expect(persisted.map((card) => card.position)).toEqual([1, 2])
    expect(new Set(persisted.map((card) => card.position)).size).toBe(persisted.length)
    expect([['甲', '甲好'], ['乙', '乙好']]).toContainEqual(persisted.map((card) => card.hanzi))
  })

  it('rejects malformed deck/card payloads in the common validation envelope', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const invalidDeck = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(accessToken), payload: { title: '   ' } })
    expect(invalidDeck.statusCode).toBe(400)
    expect(invalidDeck.json().error).toMatchObject({ code: 'VALIDATION_FAILED', requestId: expect.any(String) })
    const deck = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(accessToken), payload: { title: 'Cards' } })
    const invalidCards = await instance.inject({ method: 'PUT', url: `/api/v1/decks/${deck.json().id as string}/cards`, headers: auth(accessToken), payload: { cards: [{ hanzi: '', pinyin: 'p', meaningVi: 'm' }] } })
    expect(invalidCards.statusCode).toBe(400)
    expect(invalidCards.json().error).toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('explores only public decks with case-insensitive search, exact tags and bounded pagination', async () => {
    const instance = await app(); const accessToken = await token(instance)
    for (const title of ['Dragon travel', 'Private dragon']) {
      const deck = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(accessToken), payload: { title, description: 'Dragon notes', tags: ['Travel'], hskLevel: 'HSK1' } })
      if (title.startsWith('Dragon')) await instance.inject({ method: 'PUT', url: `/api/v1/decks/${deck.json().id as string}/cards`, headers: auth(accessToken), payload: { cards: [{ hanzi: '龙', pinyin: 'lóng', meaningVi: 'rồng' }, { hanzi: '行', pinyin: 'xíng', meaningVi: 'đi' }] } })
      if (title.startsWith('Dragon')) await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${deck.json().id as string}`, headers: auth(accessToken), payload: { visibility: 'PUBLIC' } })
    }
    const response = await instance.inject({ method: 'GET', url: '/api/v1/explore/decks?q=DRAGON&tag=travel&hskLevel=HSK1&page=1&pageSize=99' })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ page: 1, pageSize: 50, total: 1 })
    expect(response.json().items).toEqual([expect.objectContaining({ title: 'Dragon travel', visibility: 'PUBLIC', canEdit: false, canCopy: true })])
  })

  it('rejects invalid explore filters instead of silently broadening results', async () => {
    const instance = await app()
    for (const query of ['hskLevel=HSK9', 'page=0', 'pageSize=0', 'page=hello', 'page=999999999999999999999999', 'tag=   ']) {
      const response = await instance.inject({ method: 'GET', url: `/api/v1/explore/decks?${query}` })
      expect(response.statusCode).toBe(400)
      expect(response.json().error).toMatchObject({ code: 'VALIDATION_FAILED', requestId: expect.any(String) })
    }
  })

  it('rejects repeated scalar explore filters and an unsafe page offset', async () => {
    const instance = await app()
    for (const query of ['q=a&q=b', 'tag=hsk&tag=travel', 'hskLevel=HSK1&hskLevel=HSK2', 'page=1&page=2', 'pageSize=1&pageSize=2', `page=${Number.MAX_SAFE_INTEGER}&pageSize=50`]) {
      const response = await instance.inject({ method: 'GET', url: `/api/v1/explore/decks?${query}` })
      expect(response.statusCode).toBe(400)
      expect(response.json().error).toMatchObject({ code: 'VALIDATION_FAILED' })
    }
  })

  it('normalizes before semantic tag limits and keeps a copied title within 120 characters', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const title = 'x'.repeat(120)
    const created = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(accessToken), payload: { title, tags: Array.from({ length: 11 }, () => ' HSK ') } })
    expect(created.statusCode).toBe(201)
    expect(created.json().tags).toEqual(['hsk'])
    const id = created.json().id as string
    await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(accessToken), payload: { cards: [{ hanzi: '甲', pinyin: 'jiǎ', meaningVi: 'một' }, { hanzi: '乙', pinyin: 'yǐ', meaningVi: 'hai' }] } })
    await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: auth(accessToken), payload: { visibility: 'PUBLIC' } })
    const copy = await instance.inject({ method: 'POST', url: `/api/v1/decks/${id}/copy`, headers: auth(accessToken) })
    expect(copy.statusCode).toBe(201)
    expect(copy.json().title).toHaveLength(120)
    expect(copy.json().title).toMatch(/\u2014 B\u1ea3n sao$/)
  })

  it('accepts exactly 500 cards and rejects 501 without replacing the prior complete set', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const deck = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(accessToken), payload: { title: 'Capacity' } }); const id = deck.json().id as string
    const cards = Array.from({ length: 500 }, (_, index) => ({ hanzi: `字${index}`, pinyin: 'pīn', meaningVi: 'nghĩa' }))
    expect((await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(accessToken), payload: { cards } })).statusCode).toBe(200)
    const rejected = await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(accessToken), payload: { cards: [...cards, { hanzi: 'extra', pinyin: 'pīn', meaningVi: 'nghĩa' }] } })
    expect(rejected.statusCode).toBe(400)
    expect(await prisma.card.count({ where: { deckId: id } })).toBe(500)
  })
})
