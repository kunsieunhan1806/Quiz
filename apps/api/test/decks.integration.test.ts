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

  it('creates metadata, stable card identities, ordering, and visibility in one aggregate commit', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const firstId = '10000000-0000-4000-8000-000000000001'
    const secondId = '10000000-0000-4000-8000-000000000002'

    const response = await instance.inject({
      method: 'POST',
      url: '/api/v1/decks/aggregate',
      headers: auth(accessToken),
      payload: {
        title: ' Aggregate deck ',
        description: ' One transaction ',
        visibility: 'PUBLIC',
        hskLevel: 'HSK1',
        tags: [' HSK 1 '],
        cards: [
          { id: firstId, hanzi: '一', pinyin: ' yī ', meaningVi: ' một ' },
          { id: secondId, hanzi: '二', pinyin: 'èr', meaningVi: 'hai' },
        ],
      },
    })

    expect(response.statusCode).toBe(201)
    expect(response.json()).toMatchObject({
      title: 'Aggregate deck', description: 'One transaction', visibility: 'PUBLIC',
      tags: ['hsk 1'], version: 1,
      cards: [{ id: firstId, position: 1 }, { id: secondId, position: 2 }],
    })
    const persisted = await prisma.deck.findUniqueOrThrow({
      where: { id: response.json().id as string }, include: { cards: { orderBy: { position: 'asc' } } },
    })
    expect(persisted.cards.map(({ id, position }) => ({ id, position }))).toEqual([
      { id: firstId, position: 1 }, { id: secondId, position: 2 },
    ])
  })

  it('rolls back an aggregate create when a card identity already belongs to another deck', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const sharedId = '20000000-0000-4000-8000-000000000001'
    const original = await instance.inject({
      method: 'POST', url: '/api/v1/decks/aggregate', headers: auth(accessToken),
      payload: { title: 'Original', cards: [{ id: sharedId, hanzi: '原', pinyin: 'yuán', meaningVi: 'gốc' }] },
    })
    expect(original.statusCode).toBe(201)
    const before = await prisma.deck.count()

    const rejected = await instance.inject({
      method: 'POST', url: '/api/v1/decks/aggregate', headers: auth(accessToken),
      payload: { title: 'Must roll back', visibility: 'PUBLIC', cards: [
        { id: sharedId, hanzi: '偷', pinyin: 'tōu', meaningVi: 'trộm' },
        { id: '20000000-0000-4000-8000-000000000002', hanzi: '取', pinyin: 'qǔ', meaningVi: 'lấy' },
      ] },
    })

    expect(rejected.statusCode).toBe(409)
    expect(rejected.json().error).toMatchObject({ code: 'CARD_ID_CONFLICT' })
    expect(await prisma.deck.count()).toBe(before)
    await expect(prisma.card.findUniqueOrThrow({ where: { id: sharedId } })).resolves.toMatchObject({
      deckId: original.json().id, hanzi: '原',
    })
  })

  it('preserves retained card IDs through aggregate edits and rejects stale cross-tab versions atomically', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const firstId = '30000000-0000-4000-8000-000000000001'
    const secondId = '30000000-0000-4000-8000-000000000002'
    const thirdId = '30000000-0000-4000-8000-000000000003'
    const created = await instance.inject({
      method: 'POST', url: '/api/v1/decks/aggregate', headers: auth(accessToken),
      payload: { title: 'Version one', cards: [
        { id: firstId, hanzi: '一', pinyin: 'yī', meaningVi: 'một' },
        { id: secondId, hanzi: '二', pinyin: 'èr', meaningVi: 'hai' },
      ] },
    })
    const deckId = created.json().id as string
    const update = await instance.inject({
      method: 'PUT', url: `/api/v1/decks/${deckId}/aggregate`, headers: auth(accessToken),
      payload: { version: 1, title: 'Version two', visibility: 'PUBLIC', cards: [
        { id: secondId, hanzi: '二', pinyin: 'èr', meaningVi: 'hai — retained' },
        { id: thirdId, hanzi: '三', pinyin: 'sān', meaningVi: 'ba' },
      ] },
    })
    expect(update.statusCode).toBe(200)
    expect(update.json()).toMatchObject({
      title: 'Version two', visibility: 'PUBLIC', version: 2,
      cards: [{ id: secondId, position: 1 }, { id: thirdId, position: 2 }],
    })
    expect(await prisma.card.findUnique({ where: { id: firstId } })).toBeNull()

    const stale = await instance.inject({
      method: 'PUT', url: `/api/v1/decks/${deckId}/aggregate`, headers: auth(accessToken),
      payload: { version: 1, title: 'Stale overwrite', visibility: 'PRIVATE', cards: [
        { id: thirdId, hanzi: '坏', pinyin: 'huài', meaningVi: 'hỏng' },
      ] },
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error).toMatchObject({ code: 'DECK_VERSION_CONFLICT' })
    await expect(prisma.deck.findUniqueOrThrow({ where: { id: deckId }, include: { cards: { orderBy: { position: 'asc' } } } })).resolves.toMatchObject({
      title: 'Version two', visibility: 'PUBLIC', version: 2,
      cards: [{ id: secondId, meaningVi: 'hai — retained', position: 1 }, { id: thirdId, position: 2 }],
    })
  })

  it('allows only one of two same-version aggregate updates to commit', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const cardA = '40000000-0000-4000-8000-000000000001'
    const created = await instance.inject({
      method: 'POST', url: '/api/v1/decks/aggregate', headers: auth(accessToken),
      payload: { title: 'Race base', cards: [{ id: cardA, hanzi: '初', pinyin: 'chū', meaningVi: 'đầu' }] },
    })
    const id = created.json().id as string
    const replacement = (title: string, cardId: string) => instance.inject({
      method: 'PUT', url: `/api/v1/decks/${id}/aggregate`, headers: auth(accessToken),
      payload: { version: 1, title, visibility: 'PRIVATE', cards: [{ id: cardId, hanzi: title, pinyin: 'pīn', meaningVi: title }] },
    })

    const results = await Promise.all([
      replacement('Winner A', cardA),
      replacement('Winner B', '40000000-0000-4000-8000-000000000002'),
    ])
    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409])
    const winner = results.find((result) => result.statusCode === 200)!.json()
    await expect(prisma.deck.findUniqueOrThrow({ where: { id }, include: { cards: true } })).resolves.toMatchObject({
      title: winner.title, version: 2, cards: [{ id: winner.cards[0].id }],
    })
  })

  it('does not let an omitted aggregate visibility weaken the public-card minimum', async () => {
    const instance = await app(); const accessToken = await token(instance)
    const ids = ['41000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000002']
    const created = await instance.inject({
      method: 'POST', url: '/api/v1/decks/aggregate', headers: auth(accessToken),
      payload: { title: 'Public invariant', visibility: 'PUBLIC', cards: ids.map((id, index) => ({ id, hanzi: `字${index}`, pinyin: 'zì', meaningVi: 'chữ' })) },
    })
    expect(created.statusCode, created.body).toBe(201)
    const id = created.json().id as string

    const rejected = await instance.inject({
      method: 'PUT', url: `/api/v1/decks/${id}/aggregate`, headers: auth(accessToken),
      payload: { version: 1, title: 'Missing visibility', cards: [{ id: ids[0], hanzi: '字', pinyin: 'zì', meaningVi: 'chữ' }] },
    })

    expect(rejected.statusCode).toBe(400)
    await expect(prisma.deck.findUniqueOrThrow({ where: { id }, include: { cards: true } })).resolves.toMatchObject({
      title: 'Public invariant', visibility: 'PUBLIC', version: 1, cards: [{}, {}],
    })
  })
})
