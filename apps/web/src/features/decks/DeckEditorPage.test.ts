import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import DeckEditorPage from './DeckEditorPage.vue'
import { useAuthStore } from '../auth/auth.store'

const user = { id: 'user-1', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' }
const otherUser = { ...user, id: 'user-2', email: 'lan@example.com', displayName: 'Lan' }
const detail = {
  id: 'deck-1', title: 'HSK 1', description: 'Từ cơ bản', visibility: 'PRIVATE', hskLevel: 'HSK1', tags: ['hsk'], sourceDeckId: null,
  owner: { id: user.id, displayName: user.displayName }, cards: [], createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z', canEdit: true, canCopy: false,
}

function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }
function deferred<T>() { let resolve!: (value: T) => void; return { promise: new Promise<T>((done) => { resolve = done }), resolve } }

let testPinia: Pinia
let mountedPages: VueWrapper[]
async function mountPage(path = '/decks/new') {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/decks/new', name: 'deck-new', component: DeckEditorPage },
    { path: '/decks/:deckId/edit', name: 'deck-edit', component: DeckEditorPage },
    { path: '/view/:deckId', name: 'deck-detail', component: { template: '<div>Chi tiết</div>' } },
    { path: '/decks', name: 'decks', component: { template: '<div>Bộ thẻ</div>' } },
  ] })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(DeckEditorPage, { global: { plugins: [testPinia, router] } })
  mountedPages.push(wrapper)
  return { router, wrapper }
}

describe('deck editor', () => {
  beforeEach(() => {
    testPinia = createPinia()
    mountedPages = []
    setActivePinia(testPinia)
    localStorage.clear()
    const auth = useAuthStore()
    auth.user = user
    auth.accessToken = 'token'
    vi.stubGlobal('fetch', vi.fn())
  })
  afterEach(() => { for (const wrapper of mountedPages) { try { wrapper.unmount() } catch { /* Already unmounted by the test. */ } }; vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

  it('adds, removes, and reorders card rows with button controls', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="add-card"]').trigger('click')
    await wrapper.get('[data-testid="add-card"]').trigger('click')
    expect(wrapper.findAll('[data-testid="card-row"]')).toHaveLength(2)
    await wrapper.findAll('[data-testid="card-hanzi"]')[0].setValue('你')
    await wrapper.findAll('[data-testid="card-hanzi"]')[1].setValue('好')
    await wrapper.findAll('[data-testid="move-up"]')[1].trigger('click')
    expect((wrapper.findAll('[data-testid="card-hanzi"]')[0].element as HTMLInputElement).value).toBe('好')
    await wrapper.findAll('[data-testid="remove-card"]')[0].trigger('click')
    expect(wrapper.findAll('[data-testid="card-row"]')).toHaveLength(1)
  })

  it('keeps publishing disabled until two cards contain required fields', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="add-card"]').trigger('click')
    await wrapper.get('[data-testid="add-card"]').trigger('click')
    expect(wrapper.get('[data-testid="visibility-public"]').attributes('disabled')).toBeDefined()
    for (const row of wrapper.findAll('[data-testid="card-row"]')) {
      await row.get('[data-testid="card-hanzi"]').setValue('你')
      await row.get('[data-testid="card-pinyin"]').setValue('nǐ')
      await row.get('[data-testid="card-meaning"]').setValue('bạn')
    }
    expect(wrapper.get('[data-testid="visibility-public"]').attributes('disabled')).toBeUndefined()
  })

  it('restores a local draft and only removes it after both saves succeed', async () => {
    localStorage.setItem('hanzi:draft:user-1:new', JSON.stringify({ title: 'Bản nháp', description: '', visibility: 'PRIVATE', hskLevel: null, tags: [], cards: [] }))
    const { wrapper } = await mountPage()
    await flushPromises()
    expect((wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Bản nháp')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    expect(localStorage.getItem('hanzi:draft:user-1:new')).not.toBeNull()
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'created' }, 201)).mockResolvedValueOnce(response({ ...detail, id: 'created' })).mockResolvedValueOnce(response({ ...detail, id: 'created', visibility: 'PRIVATE' }))
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    expect(localStorage.getItem('hanzi:draft:user-1:new')).toBeNull()
  })

  it('shows a Vietnamese validation error and keeps a draft after a failed save', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Từ mới')
    vi.mocked(fetch).mockResolvedValueOnce(response({ error: { code: 'VALIDATION_FAILED', message: 'bad', details: [{ field: 'title' }], requestId: 'r1' } }, 400))
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Vui lòng kiểm tra')
    expect(localStorage.getItem('hanzi:draft:user-1:new')).not.toBeNull()
  })

  it('reloads the correct deck when the edit route changes in place', async () => {
    vi.mocked(fetch).mockImplementation((input) => Promise.resolve(response({ ...detail, id: String(input).includes('deck-b') ? 'deck-b' : 'deck-a', title: String(input).includes('deck-b') ? 'Bộ B' : 'Bộ A' })))
    const { router, wrapper } = await mountPage('/decks/deck-a/edit')
    await flushPromises()
    expect((wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Bộ A')
    await router.push('/decks/deck-b/edit')
    await flushPromises()
    expect((wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Bộ B')
  })

  it('reuses a partially created deck on retry instead of creating a duplicate', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Từ mới')
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'created' }, 201)).mockResolvedValueOnce(response({ error: { code: 'REQUEST_FAILED', message: 'bad', details: null, requestId: 'r' } }, 500))
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'created' })).mockResolvedValueOnce(response({ ...detail, id: 'created' }))
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => (init as RequestInit).method === 'POST')).toHaveLength(1)
  })

  it('persists live edits with the created ID and patches that deck after refresh', async () => {
    const replacing = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Submitted' }, 201))
      .mockImplementationOnce(() => replacing.promise)
    const first = await mountPage()
    await first.wrapper.get('#deck-title').setValue('Submitted')
    await first.wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    await first.wrapper.get('#deck-title').setValue('Live edit')
    replacing.resolve(response({ ...detail, id: 'created', title: 'Submitted' }))
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 550))

    expect(first.router.currentRoute.value.fullPath).toBe('/decks/new')
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({
      intent: 'new', recoveryId: 'created', form: { title: 'Live edit' },
    })
    first.wrapper.unmount()

    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Live edit' }))
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Live edit' }))
    const refreshed = await mountPage()
    await flushPromises()
    expect((refreshed.wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Live edit')
    await refreshed.wrapper.get('form').trigger('submit.prevent')
    await flushPromises()

    const calls = vi.mocked(fetch).mock.calls
    expect(calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    const patch = calls.find(([input, init]) => input === '/api/v1/decks/created' && init?.method === 'PATCH')
    expect(JSON.parse(String(patch?.[1]?.body))).toMatchObject({ title: 'Live edit' })
    expect(localStorage.getItem('hanzi:draft:user-1:new')).toBeNull()
  })

  it('never reuses a failed edit recovery when navigating to a new deck', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'deck-a', title: 'Bộ A' }))
    const { router, wrapper } = await mountPage('/decks/deck-a/edit')
    await flushPromises()
    await wrapper.get('#deck-title').setValue('Bộ A mới')
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'deck-a', title: 'Bộ A mới' })).mockResolvedValueOnce(response({ error: { code: 'REQUEST_FAILED', message: 'bad', details: null, requestId: 'r' } }, 500))
    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    await router.push('/decks/new'); await flushPromises()
    await wrapper.get('#deck-title').setValue('Bộ mới')
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'deck-new' }, 201)).mockResolvedValueOnce(response({ ...detail, id: 'deck-new' }))
    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    const creates = vi.mocked(fetch).mock.calls.filter(([input, init]) => input === '/api/v1/decks' && (init as RequestInit).method === 'POST')
    expect(creates).toHaveLength(1)
  })

  it('restores an edit draft over its loaded server form without retaining a recovery ID', async () => {
    localStorage.setItem('hanzi:draft:user-1:deck-1', JSON.stringify({ intent: 'deck-1', form: { ...detail, title: 'Bản nháp chỉnh sửa', cards: [] }, recoveryId: 'must-not-use' }))
    vi.mocked(fetch).mockResolvedValueOnce(response(detail))
    const { wrapper } = await mountPage('/decks/deck-1/edit')
    await flushPromises()
    expect((wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Bản nháp chỉnh sửa')
  })

  it('retries a refreshed partial new-deck draft by patching its created ID', async () => {
    localStorage.setItem('hanzi:draft:user-1:new', JSON.stringify({ intent: 'new', recoveryId: 'created', form: { title: 'Bản nháp', description: '', visibility: 'PRIVATE', hskLevel: null, tags: [], cards: [] } }))
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'created' })).mockResolvedValueOnce(response({ ...detail, id: 'created' }))
    const { wrapper } = await mountPage()
    await flushPromises(); await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/v1/decks/created')
    expect((vi.mocked(fetch).mock.calls[0][1] as RequestInit).method).toBe('PATCH')
  })

  it('keeps the same recovery ID through repeated retry failures', async () => {
    localStorage.setItem('hanzi:draft:user-1:new', JSON.stringify({ intent: 'new', recoveryId: 'created', form: { title: 'Bản nháp', description: '', visibility: 'PRIVATE', hskLevel: null, tags: [], cards: [] } }))
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ error: { code: 'REQUEST_FAILED', message: 'first', details: null, requestId: 'r1' } }, 500))
      .mockResolvedValueOnce(response({ ...detail, id: 'created' }))
      .mockResolvedValueOnce(response({ error: { code: 'REQUEST_FAILED', message: 'second', details: null, requestId: 'r2' } }, 500))
    const { wrapper } = await mountPage()
    await flushPromises()

    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}').recoveryId).toBe('created')
    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()

    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}').recoveryId).toBe('created')
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(2)
  })

  it('aborts an edit load when the editor unmounts', async () => {
    let signal: AbortSignal | null | undefined
    let observedAbort = false
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      signal = init?.signal
      init?.signal?.addEventListener('abort', () => {
        observedAbort = true
        reject(init.signal?.reason)
      }, { once: true })
    }))
    const { wrapper } = await mountPage('/decks/deck-1/edit')
    await vi.waitFor(() => expect(signal).toBeInstanceOf(AbortSignal))

    wrapper.unmount()

    expect(signal?.aborted).toBe(true)
    expect(observedAbort).toBe(true)
  })

  it('aborts a save when the editor unmounts', async () => {
    let signal: AbortSignal | null | undefined
    let observedAbort = false
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      signal = init?.signal
      init?.signal?.addEventListener('abort', () => {
        observedAbort = true
        reject(init.signal?.reason)
      }, { once: true })
    }))
    const { wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Saving')
    await wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(signal).toBeInstanceOf(AbortSignal))

    wrapper.unmount()

    expect(signal?.aborted).toBe(true)
    expect(observedAbort).toBe(true)
  })

  it('persists the created ID when unmount aborts card replacement', async () => {
    let replaceSignal: AbortSignal | null | undefined
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Saving' }, 201))
      .mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
        replaceSignal = init?.signal
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }))
    const { wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Saving')
    await wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    await wrapper.get('#deck-title').setValue('Latest live edit')
    wrapper.unmount()
    await flushPromises()

    expect(replaceSignal?.aborted).toBe(true)
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({
      intent: 'new', recoveryId: 'created', form: { title: 'Latest live edit' },
    })
  })

  it('persists a live form returned to baseline when unmount aborts replacement', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Saving' }, 201))
      .mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }))
    const { wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Saving')
    await wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    await wrapper.get('#deck-title').setValue('')
    wrapper.unmount()
    await flushPromises()

    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({
      intent: 'new', recoveryId: 'created', form: { title: '' },
    })
  })

  it('flushes an immutable dirty draft to its original key on unmount before debounce', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Unmounted draft')

    wrapper.unmount()

    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({
      intent: 'new', form: { title: 'Unmounted draft' },
    })
  })

  it('merges late recovery into the account-A draft after auth reset without reading account-B form', async () => {
    const replacing = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Submitted A' }, 201))
      .mockImplementationOnce((_input, init) => {
        init?.signal?.addEventListener('abort', () => undefined, { once: true })
        return replacing.promise
      })
    const { wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Submitted A')
    await wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    await wrapper.get('#deck-title').setValue('Latest A')

    const auth = useAuthStore(); auth.user = otherUser; auth.accessToken = 'other-token'
    await flushPromises()
    await wrapper.get('#deck-title').setValue('Account B form')
    replacing.resolve(response({ ...detail, id: 'created', title: 'Submitted A' }))
    await flushPromises()

    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({
      intent: 'new', recoveryId: 'created', form: { title: 'Latest A' },
    })
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-2:new') ?? '{}')).not.toMatchObject({ form: { title: 'Latest A' } })
  })

  it('merges recovery into a newer stored revision without overwriting its content', async () => {
    const replacing = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Submitted' }, 201))
      .mockImplementationOnce((_input, init) => {
        init?.signal?.addEventListener('abort', () => undefined, { once: true })
        return replacing.promise
      })
    const { wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Submitted')
    await wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    wrapper.unmount()
    localStorage.setItem('hanzi:draft:user-1:new', JSON.stringify({
      intent: 'new', revision: 99, contextGeneration: 7,
      form: { title: 'Newest stored', description: '', visibility: 'PRIVATE', hskLevel: null, tags: [], cards: [] },
    }))

    replacing.resolve(response({ ...detail, id: 'created', title: 'Submitted' }))
    await flushPromises()

    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({
      intent: 'new', recoveryId: 'created', revision: 100, contextGeneration: 7, form: { title: 'Newest stored' },
    })
  })

  it('observes recovery merged after a replacement editor mounted and retries without another POST', async () => {
    const replacing = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Submitted' }, 201))
      .mockImplementationOnce((_input, init) => {
        init?.signal?.addEventListener('abort', () => undefined, { once: true })
        return replacing.promise
      })
    const first = await mountPage()
    await first.wrapper.get('#deck-title').setValue('Submitted')
    await first.wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    first.wrapper.unmount()

    const replacement = await mountPage()
    await flushPromises()
    expect((replacement.wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Submitted')
    replacing.resolve(response({ ...detail, id: 'created', title: 'Submitted' }))
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 550))
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({ recoveryId: 'created' })

    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Submitted' }))
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Submitted' }))
    await replacement.wrapper.get('form').trigger('submit.prevent')
    await flushPromises()

    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => input === '/api/v1/decks/created' && init?.method === 'PATCH')).toHaveLength(1)
  })

  it('persists recovery before the old card PUT and serializes a remounted newer save behind it', async () => {
    const oldCards = deferred<Response>(); const newCards = deferred<Response>()
    const mutationRequests: Array<{ method: string; path: string }> = []
    let cardPutCount = 0; let oldPutSettled = false
    vi.mocked(fetch).mockImplementation((input, init) => {
      const path = String(input)
      const method = init?.method ?? 'GET'
      if (['POST', 'PATCH', 'PUT'].includes(method)) mutationRequests.push({ method, path })
      if (path === '/api/v1/decks' && method === 'POST') return Promise.resolve(response({ ...detail, id: 'created', title: 'Old snapshot' }, 201))
      if (path === '/api/v1/decks/created' && method === 'PATCH') {
        expect(oldPutSettled).toBe(true)
        const body = JSON.parse(String(init?.body)) as { title?: string }
        return Promise.resolve(response({ ...detail, id: 'created', title: body.title ?? 'Replacement snapshot' }))
      }
      if (path === '/api/v1/decks/created/cards' && method === 'PUT') {
        cardPutCount += 1
        if (cardPutCount === 2) expect(oldPutSettled).toBe(true)
        return cardPutCount === 1 ? oldCards.promise : newCards.promise
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    })
    const first = await mountPage()
    await first.wrapper.get('#deck-title').setValue('Old snapshot')
    await first.wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(cardPutCount).toBe(1))

    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({ recoveryId: 'created', form: { title: 'Old snapshot' } })
    first.wrapper.unmount()
    const replacement = await mountPage()
    await flushPromises()
    await replacement.wrapper.get('#deck-title').setValue('Replacement snapshot')
    await replacement.wrapper.get('[data-testid="add-card"]').trigger('click')
    await replacement.wrapper.get('[data-testid="add-card"]').trigger('click')
    const rows = replacement.wrapper.findAll('[data-testid="card-row"]')
    await rows[0].get('[data-testid="card-hanzi"]').setValue('新')
    await rows[0].get('[data-testid="card-pinyin"]').setValue('xīn')
    await rows[0].get('[data-testid="card-meaning"]').setValue('mới')
    await rows[1].get('[data-testid="card-hanzi"]').setValue('词')
    await rows[1].get('[data-testid="card-pinyin"]').setValue('cí')
    await rows[1].get('[data-testid="card-meaning"]').setValue('từ')
    await rows[1].get('[data-testid="move-up"]').trigger('click')
    await replacement.wrapper.get('form').trigger('submit.prevent')
    await flushPromises()

    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(cardPutCount).toBe(1)
    expect(mutationRequests).toEqual([
      { method: 'POST', path: '/api/v1/decks' },
      { method: 'PUT', path: '/api/v1/decks/created/cards' },
    ])

    oldPutSettled = true
    oldCards.resolve(response({ ...detail, id: 'created', title: 'Old snapshot' }))
    await vi.waitFor(() => expect(cardPutCount).toBe(2))
    newCards.resolve(response({ ...detail, id: 'created', title: 'Replacement snapshot' }))
    await flushPromises()

    expect(replacement.router.currentRoute.value.fullPath).toBe('/view/created')
    expect(mutationRequests).toEqual([
      { method: 'POST', path: '/api/v1/decks' },
      { method: 'PUT', path: '/api/v1/decks/created/cards' },
      { method: 'PATCH', path: '/api/v1/decks/created' },
      { method: 'PUT', path: '/api/v1/decks/created/cards' },
    ])
    const replacementPatch = vi.mocked(fetch).mock.calls.find(([input, init]) => input === '/api/v1/decks/created' && init?.method === 'PATCH')
    expect(JSON.parse(String(replacementPatch?.[1]?.body))).toMatchObject({ title: 'Replacement snapshot' })
    const replacementPut = vi.mocked(fetch).mock.calls.filter(([input, init]) => input === '/api/v1/decks/created/cards' && init?.method === 'PUT').at(-1)
    const replacementCards = (JSON.parse(String(replacementPut?.[1]?.body)) as { cards: Array<{ hanzi: string; pinyin: string; meaningVi: string }> }).cards
    expect(replacementCards).toEqual([
      { hanzi: '词', pinyin: 'cí', meaningVi: 'từ' },
      { hanzi: '新', pinyin: 'xīn', meaningVi: 'mới' },
    ])
    expect(replacementCards.map((card, index) => ({ hanzi: card.hanzi, position: index + 1 }))).toEqual([
      { hanzi: '词', position: 1 }, { hanzi: '新', position: 2 },
    ])
    expect(localStorage.getItem('hanzi:draft:user-1:new')).toBeNull()
  })

  it('retries a failed creation-persistence callback with its in-memory ID instead of another POST', async () => {
    const retryPatch = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Retry snapshot' }, 201))
      .mockImplementationOnce(() => retryPatch.promise)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Retry snapshot' }))
    const originalSetItem = Storage.prototype.setItem
    let rejectedRecoveryWrite = false
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (!rejectedRecoveryWrite && value.includes('"recoveryId":"created"')) {
        rejectedRecoveryWrite = true
        throw new Error('draft persistence failed')
      }
      return originalSetItem.call(this, key, value)
    })
    const { router, wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Retry snapshot')
    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()

    expect(rejectedRecoveryWrite).toBe(true)
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0)
    const stored = JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}') as Record<string, unknown>
    localStorage.setItem('hanzi:draft:user-1:new', JSON.stringify({ ...stored, recoveryId: null }))

    await wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe('/api/v1/decks/created')
    expect((vi.mocked(fetch).mock.calls[1][1] as RequestInit).method).toBe('PATCH')
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({ recoveryId: 'created' })
    retryPatch.resolve(response({ ...detail, id: 'created', title: 'Retry snapshot' }))
    await flushPromises()

    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1)
    expect(router.currentRoute.value.fullPath).toBe('/view/created')
    expect(localStorage.getItem('hanzi:draft:user-1:new')).toBeNull()
  })

  it('preserves a newer draft through delayed navigation and retries it without another POST', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Submitted' }, 201))
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Submitted' }))
    const navigation = deferred<void>()
    const first = await mountPage()
    first.router.beforeEach(async (to) => { if (to.name === 'deck-detail') await navigation.promise })
    await first.wrapper.get('#deck-title').setValue('Submitted')
    await first.wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    await first.wrapper.get('#deck-title').setValue('Live during navigation')
    first.wrapper.unmount()
    navigation.resolve()
    await flushPromises()

    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({
      intent: 'new', recoveryId: 'created', form: { title: 'Live during navigation' },
    })

    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Live during navigation' }))
      .mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Live during navigation' }))
    const refreshed = await mountPage()
    await flushPromises()
    await refreshed.wrapper.get('form').trigger('submit.prevent'); await flushPromises()

    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH')?.[1]?.body))).toMatchObject({ title: 'Live during navigation' })
  })

  it('does not expose raw server text in the save alert', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('#deck-title').setValue('Từ mới')
    vi.mocked(fetch).mockResolvedValueOnce(response({ error: { code: 'UNEXPECTED', message: 'internal English failure', details: null, requestId: 'r' } }, 500))
    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Không thể hoàn tất yêu cầu. Vui lòng thử lại.')
  })

  it('does not render a writable editor or issue mutations when an edit load fails', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ error: { code: 'DECK_NOT_FOUND', message: 'missing', details: null, requestId: 'r' } }, 404))
    const { wrapper } = await mountPage('/decks/deck-missing/edit')
    await flushPromises()
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('Không tìm thấy bộ thẻ')
    expect(vi.mocked(fetch).mock.calls).toHaveLength(1)
  })
})
