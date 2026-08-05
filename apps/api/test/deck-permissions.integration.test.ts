import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'

const secret = 'test-secret-that-is-at-least-thirty-two-characters-long'
const owner = { email: 'owner@example.com', password: 'correct horse battery staple', displayName: 'Owner User' }
const other = { email: 'other@example.com', password: 'correct horse battery staple', displayName: 'Other User' }

describe('deck privacy and copy API', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []
  beforeEach(async () => { await resetDatabase(prisma) })
  afterAll(async () => { await Promise.all(apps.map((app) => app.close())); await prisma.$disconnect() })
  async function app() { const instance = await buildApp({ logger: false, jwtAccessSecret: secret }); apps.push(instance); return instance }
  async function token(instance: Awaited<ReturnType<typeof buildApp>>, data: typeof owner) { return (await instance.inject({ method: 'POST', url: '/api/v1/auth/register', payload: data })).json().accessToken as string }
  const auth = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` })

  it('does not reveal a private deck to non-owners but forbids their guessed mutations', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner); const otherToken = await token(instance, other)
    const created = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(ownerToken), payload: { title: 'Secret' } }); const id = created.json().id as string
    const hidden = await instance.inject({ method: 'GET', url: `/api/v1/decks/${id}`, headers: auth(otherToken) })
    expect(hidden.statusCode).toBe(404); expect(hidden.json().error).toMatchObject({ code: 'DECK_NOT_FOUND' })
    const forbidden = await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: auth(otherToken), payload: { title: 'Guess' } })
    expect(forbidden.statusCode).toBe(403); expect(forbidden.json().error).toMatchObject({ code: 'DECK_FORBIDDEN' })
  })

  it('lets anyone read public decks but only the owner edit them', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner); const otherToken = await token(instance, other)
    const created = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(ownerToken), payload: { title: 'Open' } }); const id = created.json().id as string
    await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards: [{ hanzi: '开', pinyin: 'kāi', meaningVi: 'mở' }, { hanzi: '门', pinyin: 'mén', meaningVi: 'cửa' }] } })
    await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: auth(ownerToken), payload: { visibility: 'PUBLIC' } })
    const visible = await instance.inject({ method: 'GET', url: `/api/v1/decks/${id}` })
    expect(visible.statusCode).toBe(200); expect(visible.json()).toMatchObject({ canEdit: false, canCopy: true, owner: { displayName: owner.displayName } })
    const forbidden = await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(otherToken), payload: { cards: [] } })
    expect(forbidden.statusCode).toBe(403)
  })

  it('copies public cards atomically with provenance and clears provenance if the source is deleted', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner); const otherToken = await token(instance, other)
    const source = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(ownerToken), payload: { title: 'Source' } }); const id = source.json().id as string
    await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards: [{ hanzi: '学', pinyin: 'xué', meaningVi: 'học' }, { hanzi: '习', pinyin: 'xí', meaningVi: 'tập' }] } })
    await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: auth(ownerToken), payload: { visibility: 'PUBLIC' } })
    const copy = await instance.inject({ method: 'POST', url: `/api/v1/decks/${id}/copy`, headers: auth(otherToken) })
    expect(copy.statusCode).toBe(201); expect(copy.json()).toMatchObject({ title: 'Source \u2014 B\u1ea3n sao', visibility: 'PRIVATE', sourceDeckId: id, cards: [expect.objectContaining({ position: 1 }), expect.objectContaining({ position: 2 })] })
    await instance.inject({ method: 'DELETE', url: `/api/v1/decks/${id}`, headers: auth(ownerToken) })
    const persisted = await prisma.deck.findUnique({ where: { id: copy.json().id as string } })
    expect(persisted?.sourceDeckId).toBeNull()
  })
})
