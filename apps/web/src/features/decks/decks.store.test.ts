import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { DeckContextInvalidated, emptyForm, newCard, toForm, useDeckStore } from './decks.store'

const userA = { id: 'user-a', email: 'a@example.com', displayName: 'A', timezone: 'Asia/Ho_Chi_Minh' }
const userB = { id: 'user-b', email: 'b@example.com', displayName: 'B', timezone: 'Asia/Ho_Chi_Minh' }
const deck = { id: 'deck-a', title: 'A', description: '', visibility: 'PRIVATE' as const, hskLevel: null, tags: [], sourceDeckId: null, owner: { id: userA.id, displayName: 'A' }, cards: [], version: 1, createdAt: '', updatedAt: '', canEdit: true, canCopy: false }
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; return { promise: new Promise<T>((done, fail) => { resolve = done; reject = fail }), resolve, reject } }
function json(value: unknown) { return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } }) }

describe('deck store async ownership', () => {
  beforeEach(() => { setActivePinia(createPinia()) })

  it('uses UUIDs for new rows and preserves API card IDs in editor forms', () => {
    const fresh = newCard()
    expect(fresh.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    const savedId = '60000000-0000-4000-8000-000000000001'
    expect(toForm({ ...deck, cards: [{ id: savedId, position: 1, hanzi: '字', pinyin: 'zì', meaningVi: 'chữ' }] }).cards[0]?.id).toBe(savedId)
  })

  it('saves an existing deck with one versioned aggregate request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ ...deck, title: 'Atomic', version: 2 })))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()
    const card = { ...newCard(), id: '60000000-0000-4000-8000-000000000002', hanzi: '原', pinyin: 'yuán', meaningVi: 'gốc' }

    await store.save(deck.id, { ...emptyForm(), title: 'Atomic', version: 1, cards: [card] })

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('/api/v1/decks/deck-a/aggregate')
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ method: 'PUT' })
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toMatchObject({ title: 'Atomic', version: 1, cards: [{ id: card.id, hanzi: '原' }] })
  })

  it('creates a deck with one aggregate request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ ...deck, id: 'created', title: 'Atomic create' })))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()

    await store.save(undefined, { ...emptyForm(), title: 'Atomic create' })

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('/api/v1/decks/aggregate')
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ method: 'POST' })
  })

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

  it('publishes independent owned-list and detail requests regardless of completion order', async () => {
    const pendingList = deferred<Response>()
    const pendingDetail = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(() => pendingList.promise)
      .mockImplementationOnce(() => pendingDetail.promise))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()

    const listRequest = store.loadOwned()
    const detailRequest = store.load(deck.id)
    pendingDetail.resolve(json(deck))
    await expect(detailRequest).resolves.toEqual(deck)
    pendingList.resolve(json([deck]))
    await expect(listRequest).resolves.toBeUndefined()

    expect(store.current).toEqual(deck)
    expect(store.owned).toEqual([deck])
  })

  it('turns a stale detail rejection into an internal cancellation', async () => {
    const oldDetail = deferred<Response>()
    const newDetail = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(() => oldDetail.promise)
      .mockImplementationOnce(() => newDetail.promise))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()

    const stale = store.load('old')
    const current = store.load('new')
    oldDetail.reject(new Error('offline'))
    await expect(stale).rejects.toBeInstanceOf(DeckContextInvalidated)
    expect(store.detailLoading).toBe(true)
    expect(store.detailError).toBeNull()
    newDetail.resolve(json({ ...deck, id: 'new' }))
    await expect(current).resolves.toMatchObject({ id: 'new' })
    expect(store.detailLoading).toBe(false)
  })

  it('keeps copy and delete in independent mutation channels', async () => {
    const pendingCopy = deferred<Response>()
    const pendingDelete = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(() => pendingCopy.promise)
      .mockImplementationOnce(() => pendingDelete.promise))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore(); store.owned = [deck]

    const copying = store.copy('source')
    const deleting = store.deleteDeck(deck.id)
    pendingDelete.resolve(new Response(null, { status: 204 }))
    await expect(deleting).resolves.toBeUndefined()
    pendingCopy.resolve(json({ ...deck, id: 'copy' }))
    await expect(copying).resolves.toMatchObject({ id: 'copy' })

    expect(store.owned.map((item) => item.id)).toEqual(['copy'])
  })

  it('publishes two concurrent copies started by different cards', async () => {
    const firstCopy = deferred<Response>()
    const secondCopy = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(() => firstCopy.promise)
      .mockImplementationOnce(() => secondCopy.promise))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()

    const first = store.copy('source-a')
    const second = store.copy('source-b')
    firstCopy.resolve(json({ ...deck, id: 'copy-a' }))
    secondCopy.resolve(json({ ...deck, id: 'copy-b' }))

    await expect(first).resolves.toMatchObject({ id: 'copy-a' })
    await expect(second).resolves.toMatchObject({ id: 'copy-b' })
    expect(store.owned.map((item) => item.id).sort()).toEqual(['copy-a', 'copy-b'])
  })

  it('completes concurrent saves for different decks in inverted response order', async () => {
    const patchA = deferred<Response>(); const patchB = deferred<Response>()
    const deckB = { ...deck, id: 'deck-b', title: 'B' }
    vi.stubGlobal('fetch', vi.fn().mockImplementation((input, init) => {
      const path = String(input)
      if (init?.method === 'PATCH') return path.endsWith('/deck-a') ? patchA.promise : patchB.promise
      if (init?.method === 'PUT') return Promise.resolve(json(path.includes('deck-a') ? { ...deck, title: 'Updated A' } : { ...deckB, title: 'Updated B' }))
      throw new Error(`Unexpected request: ${init?.method} ${path}`)
    }))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore(); store.owned = [deck, deckB]

    const savingA = store.save('deck-a', { ...emptyForm(), title: 'Updated A' })
    const savingB = store.save('deck-b', { ...emptyForm(), title: 'Updated B' })
    patchB.resolve(json({ ...deckB, title: 'Updated B' }))
    await expect(savingB).resolves.toMatchObject({ id: 'deck-b', title: 'Updated B' })
    patchA.resolve(json({ ...deck, title: 'Updated A' }))
    await expect(savingA).resolves.toMatchObject({ id: 'deck-a', title: 'Updated A' })

    expect(store.owned.map(({ id, title }) => ({ id, title })).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'deck-a', title: 'Updated A' }, { id: 'deck-b', title: 'Updated B' },
    ])
  })

  it('invalidates concurrent saves for different decks together on reset', async () => {
    const patchA = deferred<Response>(); const patchB = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(() => patchA.promise)
      .mockImplementationOnce(() => patchB.promise))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()

    const savingA = store.save('deck-a', { ...emptyForm(), title: 'Updated A' })
    const savingB = store.save('deck-b', { ...emptyForm(), title: 'Updated B' })
    store.reset()
    patchB.resolve(json({ ...deck, id: 'deck-b', title: 'Updated B' }))
    patchA.resolve(json({ ...deck, title: 'Updated A' }))

    await expect(savingA).rejects.toBeInstanceOf(DeckContextInvalidated)
    await expect(savingB).rejects.toBeInstanceOf(DeckContextInvalidated)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(store.owned).toEqual([])
    expect(store.current).toBeNull()
  })

  it.each([
    ['delete', (store: ReturnType<typeof useDeckStore>) => store.deleteDeck(deck.id), () => new Response(null, { status: 204 })],
    ['copy', (store: ReturnType<typeof useDeckStore>) => store.copy(deck.id), () => json({ ...deck, id: 'copy' })],
  ])('turns a %s completion after reset into an internal cancellation', async (_name, start, result) => {
    const pending = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => pending.promise))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore(); store.owned = [deck]; store.current = deck

    const request = start(store)
    store.reset()
    pending.resolve(result())

    await expect(request).rejects.toBeInstanceOf(DeckContextInvalidated)
    expect(store.owned).toEqual([])
    expect(store.current).toBeNull()
  })

  it('stops a multi-step save after reset and exposes only internal cancellation', async () => {
    const pendingUpdate = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => pendingUpdate.promise))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()
    const form = { ...emptyForm(), title: 'Updated' }

    const request = store.save(deck.id, form)
    store.reset()
    pendingUpdate.resolve(json({ ...deck, title: 'Updated' }))

    await expect(request).rejects.toBeInstanceOf(DeckContextInvalidated)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(store.current).toBeNull()
  })

  it('treats a caller abort as cancellation without publishing data or an error', async () => {
    const controller = new AbortController()
    let observedAbort = false
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      expect(init?.signal).toBe(controller.signal)
      init?.signal?.addEventListener('abort', () => {
        observedAbort = true
        reject(init.signal?.reason)
      }, { once: true })
    })))
    const auth = useAuthStore(); auth.user = userA; auth.accessToken = 'a'
    const store = useDeckStore()

    const request = store.load(deck.id, controller.signal)
    controller.abort()

    await expect(request).rejects.toBeInstanceOf(DeckContextInvalidated)
    expect(observedAbort).toBe(true)
    expect(store.current).toBeNull()
    expect(store.detailError).toBeNull()
    expect(store.detailLoading).toBe(false)
  })
})
