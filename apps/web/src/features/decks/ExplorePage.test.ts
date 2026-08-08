import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { DeckDetail } from '@hanzi/shared'
import ExplorePage from './ExplorePage.vue'
import DeckCard from './components/DeckCard.vue'
import DeckDetailPage from './DeckDetailPage.vue'
import { useDeckStore } from './decks.store'
import { useAuthStore } from '../auth/auth.store'

const deck: DeckDetail = { id: 'public-1', title: 'Chào hỏi', description: 'HSK một', visibility: 'PUBLIC', hskLevel: 'HSK1', tags: ['hsk'], sourceDeckId: null, owner: { id: 'other', displayName: 'Lan' }, cards: [], version: 1, createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z', canEdit: false, canCopy: true }
function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }
function deferred<T>() { let resolve!: (value: T) => void; return { promise: new Promise<T>((done) => { resolve = done }), resolve } }

let testPinia: Pinia
async function mountExplore() {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/explore', name: 'explore', component: ExplorePage },
    { path: '/decks/:deckId', name: 'deck-detail', component: { template: '<div>Chi tiết</div>' } },
  ] })
  await router.push('/explore')
  await router.isReady()
  return { router, wrapper: mount(ExplorePage, { global: { plugins: [testPinia, router] } }) }
}

describe('explore decks', () => {
  beforeEach(() => { testPinia = createPinia(); setActivePinia(testPinia); vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(response({ items: [deck], page: 1, pageSize: 12, total: 25 })))) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('sends search, level and tag filters then paginates public results', async () => {
    const { wrapper } = await mountExplore()
    await flushPromises()
    await wrapper.get('#explore-query').setValue('chào')
    await wrapper.get('#explore-hsk').setValue('HSK1')
    await wrapper.get('#explore-tag').setValue('hsk')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).toContain('q=ch%C3%A0o')
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).toContain('hskLevel=HSK1')
    expect(wrapper.text()).toContain('Trang 1')
    await wrapper.get('[data-testid="next-page"]').trigger('click')
    await flushPromises()
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).toContain('page=2')
  })

  it('renders a public privacy badge', () => {
    const wrapper = mount(DeckCard, { props: { deck } })
    expect(wrapper.text()).toContain('Công khai')
  })

  it('routes an unauthenticated copy attempt to login with the detail redirect', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ items: [deck], page: 1, pageSize: 12, total: 1 }))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/explore', name: 'explore', component: ExplorePage },
      { path: '/decks/:deckId', name: 'deck-detail', component: { template: '<div>Chi tiết</div>' } },
      { path: '/login', name: 'login', component: { template: '<div>Đăng nhập</div>' } },
    ] })
    await router.push('/explore')
    await router.isReady()
    const wrapper = mount(ExplorePage, { global: { plugins: [testPinia, router] } })
    await flushPromises()
    await wrapper.get('[data-testid="copy-deck"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/login?redirect=/decks/public-1')
  })

  it.each([
    ['first copy resolves first', [0, 1]],
    ['latest copy resolves first', [1, 0]],
  ] as const)('navigates once to the latest clicked copy when %s', async (_label, order) => {
    const sourceA = { ...deck, id: 'public-a', title: 'Bộ A' }
    const sourceB = { ...deck, id: 'public-b', title: 'Bộ B' }
    const copies = [deferred<Response>(), deferred<Response>()]
    const copySignals: AbortSignal[] = []
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (init?.method === 'POST') { copySignals.push(init.signal as AbortSignal); return String(input).includes('public-a') ? copies[0].promise : copies[1].promise }
      return Promise.resolve(response({ items: [sourceA, sourceB], page: 1, pageSize: 12, total: 2 }))
    })
    const auth = useAuthStore(); auth.user = { id: 'user-1', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' }; auth.accessToken = 'token'
    const { router, wrapper } = await mountExplore()
    await flushPromises()
    const push = vi.spyOn(router, 'push')
    const buttons = wrapper.findAll('[data-testid="copy-deck"]')

    await buttons[0].trigger('click')
    await buttons[1].trigger('click')
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2))
    expect(copySignals.every((signal) => !signal.aborted)).toBe(true)

    copies[order[0]].resolve(response({ ...(order[0] === 0 ? sourceA : sourceB), id: order[0] === 0 ? 'copy-a' : 'copy-b' }, 201))
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
    copies[order[1]].resolve(response({ ...(order[1] === 0 ? sourceA : sourceB), id: order[1] === 0 ? 'copy-a' : 'copy-b' }, 201))
    await flushPromises()

    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith({ name: 'deck-detail', params: { deckId: 'copy-b' } })
    expect(useDeckStore().owned.map((item) => item.id).sort()).toEqual(['copy-a', 'copy-b'])
  })

  it('keeps the copied deck current for detail navigation after a successful copy', async () => {
    const copied = { ...deck, id: 'copied-1', canEdit: true, canCopy: true }
    vi.mocked(fetch).mockImplementationOnce(() => Promise.resolve(response(copied, 201)))

    const result = await useDeckStore().copy(deck.id)

    expect(result.id).toBe('copied-1')
    expect(useDeckStore().current?.id).toBe('copied-1')
  })

  it('reloads the public detail when its route parameter changes', async () => {
    vi.mocked(fetch).mockImplementation((input) => Promise.resolve(response({ ...deck, id: String(input).includes('public-2') ? 'public-2' : 'public-1', title: String(input).includes('public-2') ? 'Bộ hai' : 'Bộ một' })))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/decks/:deckId', name: 'deck-detail', component: DeckDetailPage }] })
    await router.push('/decks/public-1'); await router.isReady()
    const wrapper = mount(DeckDetailPage, { global: { plugins: [testPinia, router] } })
    await flushPromises(); expect(wrapper.text()).toContain('Bộ một')
    await router.push('/decks/public-2'); await flushPromises()
    expect(wrapper.text()).toContain('Bộ hai')
  })

  it('clears private deck state synchronously when the authenticated user changes', () => {
    const auth = useAuthStore()
    auth.user = { id: 'user-a', email: 'a@example.com', displayName: 'A', timezone: 'Asia/Ho_Chi_Minh' }
    auth.accessToken = 'token-a'
    const store = useDeckStore()
    store.owned.push({ ...deck, id: 'private-a', visibility: 'PRIVATE', canEdit: true, canCopy: false })
    store.current = store.owned[0]
    auth.user = { id: 'user-b', email: 'b@example.com', displayName: 'B', timezone: 'Asia/Ho_Chi_Minh' }
    auth.accessToken = 'token-b'
    expect(store.owned).toEqual([])
    expect(store.current).toBeNull()
  })
})
