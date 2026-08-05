import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { Client } from 'pg'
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
    const anonymous = await instance.inject({ method: 'GET', url: `/api/v1/decks/${id}` })
    expect(anonymous.statusCode).toBe(404); expect(anonymous.json().error).toMatchObject({ code: 'DECK_NOT_FOUND' })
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

  it('never copies a private source, including for its owner, and reports copy policy in the DTO', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner); const otherToken = await token(instance, other)
    const source = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(ownerToken), payload: { title: 'Private source' } }); const id = source.json().id as string
    const ownerView = await instance.inject({ method: 'GET', url: `/api/v1/decks/${id}`, headers: auth(ownerToken) })
    expect(ownerView.json()).toMatchObject({ canEdit: true, canCopy: false })
    for (const accessToken of [ownerToken, otherToken]) {
      const response = await instance.inject({ method: 'POST', url: `/api/v1/decks/${id}/copy`, headers: auth(accessToken) })
      expect(response.statusCode).toBe(404)
      expect(response.json().error).toMatchObject({ code: 'DECK_NOT_FOUND' })
    }
  })

  it('keeps a public deck publishable when replacement would reduce it below two cards', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner)
    const created = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(ownerToken), payload: { title: 'Minimum cards' } }); const id = created.json().id as string
    const cards = [{ hanzi: '一', pinyin: 'yī', meaningVi: 'một' }, { hanzi: '二', pinyin: 'èr', meaningVi: 'hai' }]
    await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards } })
    await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: auth(ownerToken), payload: { visibility: 'PUBLIC' } })
    const rejected = await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards: [cards[0]] } })
    expect(rejected.statusCode).toBe(400)
    expect(rejected.json().error).toMatchObject({ code: 'PUBLISH_REQUIRES_CARDS' })
    expect((await prisma.card.findMany({ where: { deckId: id } })).length).toBe(2)
  })

  it('serializes publication and replacement so a public deck never exposes fewer than two cards', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner)
    const created = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(ownerToken), payload: { title: 'Race invariant' } }); const id = created.json().id as string
    const cards = [{ hanzi: '三', pinyin: 'sān', meaningVi: 'ba' }, { hanzi: '四', pinyin: 'sì', meaningVi: 'bốn' }]
    await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards } })
    const [publish, replace] = await Promise.all([
      instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: auth(ownerToken), payload: { visibility: 'PUBLIC' } }),
      instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards: [cards[0]] } }),
    ])
    expect([publish.statusCode, replace.statusCode].sort()).toEqual([200, 400])
    const persisted = await prisma.deck.findUniqueOrThrow({ where: { id }, include: { cards: true } })
    expect(persisted.visibility === 'PUBLIC' ? persisted.cards.length >= 2 : true).toBe(true)
  })

  it('requires authentication for every deck mutation', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner)
    const created = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(ownerToken), payload: { title: 'Protected' } }); const id = created.json().id as string
    expect((await instance.inject({ method: 'POST', url: '/api/v1/decks', payload: { title: 'Nope' } })).statusCode).toBe(401)
    for (const request of [
      { method: 'PATCH' as const, url: `/api/v1/decks/${id}`, payload: { title: 'Nope' } },
      { method: 'DELETE' as const, url: `/api/v1/decks/${id}` },
      { method: 'PUT' as const, url: `/api/v1/decks/${id}/cards`, payload: { cards: [] } },
      { method: 'POST' as const, url: `/api/v1/decks/${id}/copy` },
    ]) {
      const response = await instance.inject(request)
      expect(response.statusCode).toBe(401)
      expect(response.json().error).toMatchObject({ code: 'AUTH_REQUIRED' })
    }
  })

  it('serializes duplicate self-copies of a public source into complete private copies', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner)
    const source = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(ownerToken), payload: { title: 'Self copy' } }); const id = source.json().id as string
    await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards: [{ hanzi: '五', pinyin: 'wǔ', meaningVi: 'năm' }, { hanzi: '六', pinyin: 'liù', meaningVi: 'sáu' }] } })
    await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: auth(ownerToken), payload: { visibility: 'PUBLIC' } })
    const copies = await Promise.all([1, 2].map(() => instance.inject({ method: 'POST', url: `/api/v1/decks/${id}/copy`, headers: auth(ownerToken) })))
    expect(copies.map((response) => response.statusCode)).toEqual([201, 201])
    for (const copy of copies.map((response) => response.json())) {
      expect(copy).toMatchObject({ visibility: 'PRIVATE', sourceDeckId: id })
      expect(copy.cards).toHaveLength(2)
    }
  })

  it('rolls back a replacement when a later card is invalid', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner)
    const created = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: auth(ownerToken), payload: { title: 'Rollback cards' } }); const id = created.json().id as string
    const valid = [{ hanzi: '七', pinyin: 'qī', meaningVi: 'bảy' }, { hanzi: '八', pinyin: 'bā', meaningVi: 'tám' }]
    await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards: valid } })
    const rejected = await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards: [valid[0], { hanzi: '九', pinyin: 'jiǔ', meaningVi: '   ' }] } })
    expect(rejected.statusCode).toBe(400)
    expect((await prisma.card.findMany({ where: { deckId: id }, orderBy: { position: 'asc' } })).map((card) => card.hanzi)).toEqual(valid.map((card) => card.hanzi))
  })

  it('waits for a privatizing row lock then rejects copy without creating a destination', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner); const otherToken = await token(instance, other)
    const id = await publicSource(instance, ownerToken, 'Locked private')
    await withDeckBlocker(id, async (blocker, blockerPid) => {
      await blocker.query('UPDATE "Deck" SET visibility = \'PRIVATE\' WHERE id = $1', [id])
      const copy = instance.inject({ method: 'POST', url: `/api/v1/decks/${id}/copy`, headers: auth(otherToken) })
      await waitForLockWait(blockerPid)
      await blocker.query('COMMIT')
      const response = await copy
      expect(response.statusCode).toBe(404)
      expect(await prisma.deck.count({ where: { sourceDeckId: id } })).toBe(0)
    })
  })

  it('waits for a replacing row lock then copies exactly the committed card snapshot', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner); const otherToken = await token(instance, other)
    const id = await publicSource(instance, ownerToken, 'Locked cards')
    await withDeckBlocker(id, async (blocker, blockerPid) => {
      await blocker.query('DELETE FROM "Card" WHERE "deckId" = $1', [id])
      await blocker.query('INSERT INTO "Card" (id, "deckId", hanzi, pinyin, "meaningVi", position, "createdAt", "updatedAt") VALUES (gen_random_uuid(), $1, \'新\', \'xīn\', \'new\', 1, now(), now()), (gen_random_uuid(), $1, \'卡\', \'kǎ\', \'card\', 2, now(), now())', [id])
      const copy = instance.inject({ method: 'POST', url: `/api/v1/decks/${id}/copy`, headers: auth(otherToken) })
      await waitForLockWait(blockerPid)
      await blocker.query('COMMIT')
      const response = await copy
      expect(response.statusCode).toBe(201)
      expect(response.json().cards.map((card: { hanzi: string }) => card.hanzi)).toEqual(['新', '卡'])
    })
  })

  it('waits for a deleting row lock then returns not found without an FK failure', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner); const otherToken = await token(instance, other)
    const id = await publicSource(instance, ownerToken, 'Locked delete')
    await withDeckBlocker(id, async (blocker, blockerPid) => {
      await blocker.query('DELETE FROM "Deck" WHERE id = $1', [id])
      const copy = instance.inject({ method: 'POST', url: `/api/v1/decks/${id}/copy`, headers: auth(otherToken) })
      await waitForLockWait(blockerPid)
      await blocker.query('COMMIT')
      const response = await copy
      expect(response.statusCode).toBe(404)
      expect(response.json().error.code).toBe('DECK_NOT_FOUND')
    })
  })

  it('serializes two overlapping replacements behind an observed deck lock', async () => {
    const instance = await app(); const ownerToken = await token(instance, owner)
    const id = await publicSource(instance, ownerToken, 'Staged replacement lock')
    const a = [{ hanzi: 'A1', pinyin: 'a1', meaningVi: 'one' }, { hanzi: 'A2', pinyin: 'a2', meaningVi: 'two' }]
    const b = [{ hanzi: 'B1', pinyin: 'b1', meaningVi: 'one' }, { hanzi: 'B2', pinyin: 'b2', meaningVi: 'two' }]
    await withDeckBlocker(id, async (blocker, blockerPid) => {
      let settledA = false; let settledB = false
      const first = instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards: a } }).finally(() => { settledA = true })
      const second = instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: auth(ownerToken), payload: { cards: b } }).finally(() => { settledB = true })
      const waiterPids = await waitForLockWait(blockerPid, 2)
      expect(new Set(waiterPids).size).toBe(2)
      expect(settledA).toBe(false); expect(settledB).toBe(false)
      await blocker.query('COMMIT')
      expect((await first).statusCode).toBe(200); expect((await second).statusCode).toBe(200)
      const rows = await prisma.card.findMany({ where: { deckId: id }, orderBy: { position: 'asc' } })
      const actual = rows.map((card) => ({ hanzi: card.hanzi, pinyin: card.pinyin, meaningVi: card.meaningVi, position: card.position }))
      const expected = [a, b].map((cards) => cards.map((card, index) => ({ ...card, position: index + 1 })))
      expect(expected).toContainEqual(actual)
    })
  }, 10_000)

})

async function publicSource(instance: Awaited<ReturnType<typeof buildApp>>, token: string, title: string): Promise<string> {
  const created = await instance.inject({ method: 'POST', url: '/api/v1/decks', headers: { authorization: `Bearer ${token}` }, payload: { title } }); const id = created.json().id as string
  await instance.inject({ method: 'PUT', url: `/api/v1/decks/${id}/cards`, headers: { authorization: `Bearer ${token}` }, payload: { cards: [{ hanzi: '旧', pinyin: 'jiù', meaningVi: 'old' }, { hanzi: '卡', pinyin: 'kǎ', meaningVi: 'card' }] } })
  await instance.inject({ method: 'PATCH', url: `/api/v1/decks/${id}`, headers: { authorization: `Bearer ${token}` }, payload: { visibility: 'PUBLIC' } })
  return id
}

async function withDeckBlocker(id: string, body: (client: Client, blockerPid: number) => Promise<void>): Promise<void> {
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL })
  let connected = false
  try {
    await client.connect(); connected = true
    await client.query('BEGIN')
    const blockerPid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid
    await client.query('SELECT id FROM "Deck" WHERE id = $1 FOR UPDATE', [id])
    await body(client, blockerPid)
  } finally {
    if (connected) {
      try { await client.query('ROLLBACK') } catch {}
      try { await client.end() } catch {}
    }
  }
}

async function waitForLockWait(blockerPid: number, minimum = 1): Promise<number[]> {
  const observer = new Client({ connectionString: process.env.TEST_DATABASE_URL })
  await observer.connect()
  try {
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const result = await observer.query<{ pid: number }>(
        `WITH RECURSIVE lock_waiters(pid, path) AS (
          SELECT activity.pid, ARRAY[$1::int, activity.pid]
          FROM pg_stat_activity activity
          WHERE activity.wait_event_type = 'Lock'
            AND $1 = ANY(pg_blocking_pids(activity.pid))
            AND activity.query LIKE '%FROM "Deck"%FOR UPDATE%'
          UNION ALL
          SELECT activity.pid, lock_waiters.path || activity.pid
          FROM pg_stat_activity activity
          JOIN lock_waiters ON lock_waiters.pid = ANY(pg_blocking_pids(activity.pid))
          WHERE activity.wait_event_type = 'Lock'
            AND NOT activity.pid = ANY(lock_waiters.path)
            AND activity.query LIKE '%FROM "Deck"%FOR UPDATE%'
        )
        SELECT DISTINCT pid FROM lock_waiters ORDER BY pid`,
        [blockerPid],
      )
      const waiterPids = [...new Set(result.rows.map((row) => row.pid))]
      if (waiterPids.length >= minimum) return waiterPids
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    const activity = await observer.query<{ pid: number; wait_event_type: string | null; wait_event: string | null; blocking_pids: number[] }>(
      'SELECT pid, wait_event_type, wait_event, pg_blocking_pids(pid) AS blocking_pids FROM pg_stat_activity WHERE datname = current_database() ORDER BY pid',
    )
    throw new Error(`Expected ${minimum} API backend lock waiters blocked by ${blockerPid}; observed ${JSON.stringify(activity.rows)}`)
  } finally { await observer.end() }
}
