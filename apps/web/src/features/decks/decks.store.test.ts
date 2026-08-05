import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { useDeckStore } from './decks.store'

const userA = { id: 'user-a', email: 'a@example.com', displayName: 'A', timezone: 'Asia/Ho_Chi_Minh' }
const userB = { id: 'user-b', email: 'b@example.com', displayName: 'B', timezone: 'Asia/Ho_Chi_Minh' }
const deck = { id: 'deck-a', title: 'A', description: '', visibility: 'PRIVATE' as const, hskLevel: null, tags: [], sourceDeckId: null, owner: { id: userA.id, displayName: 'A' }, cards: [], createdAt: '', updatedAt: '', canEdit: true, canCopy: false }
function deferred<T>() { let resolve!: (value: T) => void; return { promise: new Promise<T>((done) => { resolve = done }), resolve } }
function json(value: unknown) { return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } }) }

describe('deck store async ownership', () => {
  beforeEach(() => { setActivePinia(createPinia()) })

  it('does not publish an owned list that settles after account A is reset to B', async () => {
    const pending = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => pending.promise))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()
    const request = store.loadOwned().catch(() => undefined)
    auth.user = null; auth.accessToken = null
    auth.user = userB; auth.accessToken = 'b'
    pending.resolve(json([deck]))
    await request
    expect(store.owned).toEqual([])
    expect(store.current).toBeNull()
  })

  it('does not publish a copied deck after account context changes before its response', async () => {
    const pending = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => pending.promise))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()
    const request = store.copy(deck.id).catch(() => undefined)
    auth.user = userB; auth.accessToken = 'b'
    pending.resolve(json({ ...deck, id: 'copy-a' }))
    await request
    expect(store.owned).toEqual([])
    expect(store.current).toBeNull()
  })
})
