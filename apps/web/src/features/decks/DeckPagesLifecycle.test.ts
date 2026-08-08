import type { DeckDetail } from '@hanzi/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { useAuthStore } from '../auth/auth.store'
import DeckDetailPage from './DeckDetailPage.vue'
import DeckListPage from './DeckListPage.vue'
import ExplorePage from './ExplorePage.vue'

const user = { id: 'user-1', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' }
const otherUser = { ...user, id: 'user-2', email: 'lan@example.com', displayName: 'Lan' }
const ownedDeck = (id: string): DeckDetail => ({
  id, title: `Deck ${id}`, description: '', visibility: 'PRIVATE', hskLevel: null, tags: [], sourceDeckId: null,
  owner: { id: user.id, displayName: user.displayName }, cards: [], version: 1, createdAt: '', updatedAt: '', canEdit: true, canCopy: false,
})
const publicDeck: DeckDetail = { ...ownedDeck('public-1'), visibility: 'PUBLIC', owner: { id: 'other', displayName: 'Lan' }, canEdit: false, canCopy: true }

function json(value: unknown, status = 200): Response { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } }) }
function deferred<T>() { let resolve!: (value: T) => void; return { promise: new Promise<T>((done) => { resolve = done }), resolve } }

let pinia: Pinia
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia)
  const auth = useAuthStore(); auth.user = user; auth.accessToken = 'token'
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''
})

async function listPage(items: DeckDetail[]): Promise<{ wrapper: VueWrapper; router: Router }> {
  vi.mocked(fetch).mockResolvedValueOnce(json(items))
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/decks', name: 'decks', component: DeckListPage },
    { path: '/decks/new', name: 'deck-new', component: { template: '<div>New</div>' } },
    { path: '/decks/:deckId/edit', name: 'deck-edit', component: { template: '<div>Edit</div>' } },
    { path: '/decks/:deckId', name: 'deck-detail', component: { template: '<div>Detail</div>' } },
  ] })
  await router.push('/decks'); await router.isReady()
  const wrapper = mount(DeckListPage, { attachTo: document.body, global: { plugins: [pinia, router] } })
  await flushPromises()
  return { wrapper, router }
}

describe('deck deletion focus', () => {
  it('traps initial Tab and Shift+Tab and restores the cancel trigger', async () => {
    const { wrapper } = await listPage([ownedDeck('a')])
    const trigger = wrapper.findAll('.owner-actions button')[1]
    ;(trigger.element as HTMLElement).focus()
    await trigger.trigger('click'); await flushPromises()
    const dialog = wrapper.get('[role="dialog"]')
    expect(document.activeElement).toBe(dialog.element)

    await dialog.trigger('keydown', { key: 'Tab' })
    expect(document.activeElement).toBe(dialog.findAll('button')[0].element)
    ;(dialog.element as HTMLElement).focus()
    await dialog.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(dialog.findAll('button')[1].element)

    await dialog.findAll('button')[0].trigger('click'); await flushPromises()
    expect(document.activeElement).toBe(trigger.element)
  })

  it('keeps focus on the dialog when an in-flight deletion leaves zero focusable controls', async () => {
    const pending = deferred<Response>()
    const { wrapper } = await listPage([ownedDeck('a')])
    vi.mocked(fetch).mockImplementationOnce(() => pending.promise)
    await wrapper.findAll('.owner-actions button')[1].trigger('click'); await flushPromises()
    const dialog = wrapper.get('[role="dialog"]')
    await dialog.findAll('button')[1].trigger('click'); await flushPromises()
    expect(dialog.findAll('button').every((button) => button.attributes('disabled') !== undefined)).toBe(true)

    expect(document.activeElement).toBe(dialog.element)
    await dialog.trigger('keydown', { key: 'Tab' })
    expect(document.activeElement).toBe(dialog.element)
    await dialog.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(dialog.element)
    await dialog.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    pending.resolve(new Response(null, { status: 204 }))
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-deck-list-create-focus]').element)
  })

  it('keeps a failed list deletion actionable inside the dialog and retries it', async () => {
    const { wrapper } = await listPage([ownedDeck('a')])
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ error: { code: 'REQUEST_FAILED', message: 'failed' } }, 500))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    await wrapper.findAll('.owner-actions button')[1].trigger('click'); await flushPromises()
    await wrapper.get('[role="dialog"]').findAll('button')[1].trigger('click'); await flushPromises()

    const failedDialog = wrapper.get('[role="dialog"]')
    const alert = failedDialog.get('[role="alert"]')
    expect(wrapper.find('[data-deck-id="a"]').exists()).toBe(true)
    expect(alert.text()).toContain('Không thể xóa bộ thẻ')
    expect(document.activeElement).toBe(alert.element)
    expect(failedDialog.findAll('button').every((button) => button.attributes('disabled') === undefined)).toBe(true)
    await failedDialog.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(failedDialog.findAll('button')[1].element)
    ;(alert.element as HTMLElement).focus()
    await failedDialog.trigger('keydown', { key: 'Tab' })
    expect(document.activeElement).toBe(failedDialog.findAll('button')[0].element)

    await failedDialog.findAll('button')[1].trigger('click'); await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.find('[data-deck-id="a"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-deck-list-create-focus]').element)
  })

  it('shows loaded decks after retrying a failed owned-list request', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ error: { code: 'REQUEST_FAILED', message: 'failed', details: null, requestId: 'r' } }, 500))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/decks', name: 'decks', component: DeckListPage },
      { path: '/decks/new', name: 'deck-new', component: { template: '<div />' } },
      { path: '/decks/:deckId/edit', name: 'deck-edit', component: { template: '<div />' } },
      { path: '/decks/:deckId', name: 'deck-detail', component: { template: '<div />' } },
    ] })
    await router.push('/decks'); await router.isReady()
    const wrapper = mount(DeckListPage, { global: { plugins: [pinia, router] } })
    await flushPromises()
    vi.mocked(fetch).mockResolvedValueOnce(json([ownedDeck('recovered')]))

    await wrapper.get('[role="alert"] button').trigger('click'); await flushPromises()

    expect(wrapper.find('[data-deck-id="recovered"]').exists()).toBe(true)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it.each([
    ['next deck', ['a', 'b', 'c'], 'b', 'c'],
    ['previous deck', ['a', 'b'], 'b', 'a'],
    ['create control', ['a'], 'a', 'create'],
  ])('moves focus to the %s after deletion', async (_label, ids, deletedId, expectedId) => {
    const { wrapper } = await listPage(ids.map(ownedDeck))
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }))
    const item = wrapper.findAll<HTMLElement>('[data-deck-id]').find((candidate) => candidate.attributes('data-deck-id') === deletedId)
    expect(item).toBeDefined()
    await item!.findAll('.owner-actions button')[1].trigger('click'); await flushPromises()
    await wrapper.get('[role="dialog"]').findAll('button')[1].trigger('click'); await flushPromises()

    const expected = expectedId === 'create'
      ? wrapper.get('[data-deck-list-create-focus]').element
      : wrapper.findAll<HTMLElement>('[data-deck-id]').find((candidate) => candidate.attributes('data-deck-id') === expectedId)!.get('[data-deck-primary-focus]').element
    expect(document.activeElement).toBe(expected)
  })

  it('aborts the owned-list request when the page unmounts', async () => {
    let signal: AbortSignal | null | undefined
    let observedAbort = false
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      signal = init?.signal
      init?.signal?.addEventListener('abort', () => { observedAbort = true; reject(init.signal?.reason) }, { once: true })
    }))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/decks', component: DeckListPage }] })
    await router.push('/decks'); await router.isReady()
    const wrapper = mount(DeckListPage, { global: { plugins: [pinia, router] } })
    await vi.waitFor(() => expect(signal).toBeInstanceOf(AbortSignal))

    wrapper.unmount()

    expect(signal?.aborted).toBe(true)
    expect(observedAbort).toBe(true)
  })

  it('dismisses an in-flight deletion dialog when the account context changes', async () => {
    const { wrapper } = await listPage([ownedDeck('a')])
    vi.mocked(fetch)
      .mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }))
      .mockResolvedValueOnce(json([]))
    await wrapper.findAll('.owner-actions button')[1].trigger('click'); await flushPromises()
    await wrapper.get('[role="dialog"]').findAll('button')[1].trigger('click')
    await vi.waitFor(() => expect(wrapper.get('[role="dialog"]').findAll('button').every((button) => button.attributes('disabled') !== undefined)).toBe(true))

    const auth = useAuthStore(); auth.user = otherUser; auth.accessToken = 'other-token'
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })
})

describe('deck route and copy cancellation', () => {
  it('offers the approved flashcard, quiz, and writing entry contracts from public deck detail', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(publicDeck))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/decks/:deckId', name: 'deck-detail', component: DeckDetailPage },
      { path: '/study/:deckId/flashcards', name: 'study-flashcards', component: { template: '<div />' } },
      { path: '/study/:deckId/quiz', name: 'study-quiz', component: { template: '<div />' } },
      { path: '/write/:deckId', name: 'study-writing', component: { template: '<div />' } },
    ] })
    await router.push('/decks/public-1'); await router.isReady()
    const push = vi.spyOn(router, 'push').mockResolvedValue()
    const wrapper = mount(DeckDetailPage, { global: { plugins: [pinia, router] } })
    await flushPromises()
    const actions = wrapper.findAll('.study-actions button')

    expect(actions.map((button) => button.text())).toEqual(['Học flashcard', 'Làm quiz', 'Luyện viết'])
    await actions[0]!.trigger('click')
    await actions[1]!.trigger('click')
    await actions[2]!.trigger('click')

    expect(push).toHaveBeenNthCalledWith(1, { name: 'study-flashcards', params: { deckId: publicDeck.id } })
    expect(push).toHaveBeenNthCalledWith(2, { name: 'study-quiz', params: { deckId: publicDeck.id } })
    expect(push).toHaveBeenNthCalledWith(3, { name: 'study-writing', params: { deckId: publicDeck.id } })
    expect(wrapper.get('[data-study-route="writing"]').text()).toBe('Luyện viết')
  })

  it('offers writing practice for an owned deck without requiring a copy first', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(ownedDeck('owned-writing')))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/decks/:deckId', name: 'deck-detail', component: DeckDetailPage },
      { path: '/study/:deckId/flashcards', name: 'study-flashcards', component: { template: '<div />' } },
      { path: '/study/:deckId/quiz', name: 'study-quiz', component: { template: '<div />' } },
      { path: '/write/:deckId', name: 'study-writing', component: { template: '<div />' } },
    ] })
    await router.push('/decks/owned-writing'); await router.isReady()
    const push = vi.spyOn(router, 'push').mockResolvedValue()
    const wrapper = mount(DeckDetailPage, { global: { plugins: [pinia, router] } })
    await flushPromises()

    await wrapper.get('[data-study-route="writing"]').trigger('click')

    expect(push).toHaveBeenCalledWith({ name: 'study-writing', params: { deckId: 'owned-writing' } })
  })

  it('aborts the old detail request and uses a new signal when the route changes', async () => {
    let firstSignal: AbortSignal | null | undefined
    let observedAbort = false
    vi.mocked(fetch)
      .mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
        firstSignal = init?.signal
        init?.signal?.addEventListener('abort', () => { observedAbort = true; reject(init.signal?.reason) }, { once: true })
      }))
      .mockImplementationOnce((_input, init) => {
        expect(init?.signal).toBeInstanceOf(AbortSignal)
        expect(init?.signal).not.toBe(firstSignal)
        return Promise.resolve(json({ ...publicDeck, id: 'public-2', title: 'Deck public-2' }))
      })
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/decks/:deckId', name: 'deck-detail', component: DeckDetailPage }] })
    await router.push('/decks/public-1'); await router.isReady()
    const wrapper = mount(DeckDetailPage, { global: { plugins: [pinia, router] } })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

    await router.push('/decks/public-2'); await flushPromises()

    expect(firstSignal?.aborted).toBe(true)
    expect(observedAbort).toBe(true)
    expect(wrapper.text()).toContain('Deck public-2')
  })

  it('traps detail-dialog keyboard focus and restores its delete trigger on cancel', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(ownedDeck('a')))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/decks/:deckId', name: 'deck-detail', component: DeckDetailPage },
      { path: '/explore', name: 'explore', component: { template: '<div />' } },
      { path: '/decks/:deckId/edit', name: 'deck-edit', component: { template: '<div />' } },
    ] })
    await router.push('/decks/a'); await router.isReady()
    const wrapper = mount(DeckDetailPage, { attachTo: document.body, global: { plugins: [pinia, router] } })
    await flushPromises()
    const trigger = wrapper.findAll('.actions button')[1]
    ;(trigger.element as HTMLElement).focus()
    await trigger.trigger('click'); await flushPromises()
    const dialog = wrapper.get('[role="dialog"]')

    await dialog.trigger('keydown', { key: 'Tab' })
    expect(document.activeElement).toBe(dialog.findAll('button')[0].element)
    ;(dialog.element as HTMLElement).focus()
    await dialog.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(dialog.findAll('button')[1].element)
    await dialog.findAll('button')[0].trigger('click'); await flushPromises()
    expect(document.activeElement).toBe(trigger.element)
  })

  it('keeps a failed detail deletion actionable inside the dialog and retries it', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(ownedDeck('a')))
      .mockResolvedValueOnce(json({ error: { code: 'REQUEST_FAILED', message: 'failed' } }, 500))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/decks', name: 'decks', component: { template: '<h1 data-deck-list-focus tabindex="-1">Decks</h1>' } },
      { path: '/decks/:deckId', name: 'deck-detail', component: DeckDetailPage },
      { path: '/decks/:deckId/edit', name: 'deck-edit', component: { template: '<div />' } },
    ] })
    await router.push('/decks/a'); await router.isReady()
    const root = mount(defineComponent({ components: { RouterView }, template: '<RouterView />' }), { attachTo: document.body, global: { plugins: [pinia, router] } })
    await flushPromises()
    await root.findAll('.actions button')[1].trigger('click'); await flushPromises()
    await root.get('[role="dialog"]').findAll('button')[1].trigger('click'); await flushPromises()

    const failedDialog = root.get('[role="dialog"]')
    const alert = failedDialog.get('[role="alert"]')
    expect(root.text()).toContain('Deck a')
    expect(alert.text()).toContain('Không thể xóa bộ thẻ')
    expect(document.activeElement).toBe(alert.element)
    expect(failedDialog.findAll('button').every((button) => button.attributes('disabled') === undefined)).toBe(true)
    await failedDialog.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(failedDialog.findAll('button')[1].element)
    ;(alert.element as HTMLElement).focus()
    await failedDialog.trigger('keydown', { key: 'Tab' })
    expect(document.activeElement).toBe(failedDialog.findAll('button')[0].element)

    await failedDialog.findAll('button')[1].trigger('click'); await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/decks')
    expect(document.activeElement).toBe(root.get('[data-deck-list-focus]').element)
  })

  it('focuses the deck-list heading after detail deletion navigation renders', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(ownedDeck('a')))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json([]))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/decks', name: 'decks', component: DeckListPage },
      { path: '/decks/:deckId', name: 'deck-detail', component: DeckDetailPage },
      { path: '/explore', name: 'explore', component: { template: '<div>Explore</div>' } },
      { path: '/decks/:deckId/edit', name: 'deck-edit', component: { template: '<div>Edit</div>' } },
      { path: '/decks/new', name: 'deck-new', component: { template: '<div>New</div>' } },
    ] })
    await router.push('/decks/a'); await router.isReady()
    const push = vi.spyOn(router, 'push')
    const root = mount(defineComponent({ components: { RouterView }, template: '<RouterView />' }), { attachTo: document.body, global: { plugins: [pinia, router] } })
    await flushPromises()
    await root.findAll('.actions button')[1].trigger('click'); await flushPromises()
    await root.get('[role="dialog"]').findAll('button')[1].trigger('click'); await flushPromises()

    expect(push).toHaveBeenCalledWith('/decks')
    expect(router.currentRoute.value.fullPath).toBe('/decks')
    expect(document.activeElement).toBe(root.get('[data-deck-list-focus]').element)
  })

  it('aborts a detail deletion on unmount and ignores its late response', async () => {
    const pendingDelete = deferred<Response>()
    let signal: AbortSignal | null | undefined
    let observedAbort = false
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(ownedDeck('a')))
      .mockImplementationOnce((_input, init) => {
        signal = init?.signal
        init?.signal?.addEventListener('abort', () => { observedAbort = true }, { once: true })
        return pendingDelete.promise
      })
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/decks', name: 'decks', component: DeckListPage },
      { path: '/decks/:deckId', name: 'deck-detail', component: DeckDetailPage },
      { path: '/explore', name: 'explore', component: { template: '<div>Explore</div>' } },
      { path: '/decks/:deckId/edit', name: 'deck-edit', component: { template: '<div>Edit</div>' } },
    ] })
    await router.push('/decks/a'); await router.isReady()
    const root = mount(defineComponent({ components: { RouterView }, template: '<RouterView />' }), { global: { plugins: [pinia, router] } })
    await flushPromises()
    await root.findAll('.actions button')[1].trigger('click'); await flushPromises()
    await root.get('[role="dialog"]').findAll('button')[1].trigger('click')
    await vi.waitFor(() => expect(signal).toBeInstanceOf(AbortSignal))

    await router.push('/explore')
    expect(signal?.aborted).toBe(true)
    expect(observedAbort).toBe(true)
    pendingDelete.resolve(new Response(null, { status: 204 }))
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/explore')
  })

  it('aborts coordinated copies and does not navigate after Explore unmounts', async () => {
    let signal: AbortSignal | null | undefined
    let observedAbort = false
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ items: [publicDeck], page: 1, pageSize: 12, total: 1 }))
      .mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
        signal = init?.signal
        init?.signal?.addEventListener('abort', () => { observedAbort = true; reject(init.signal?.reason) }, { once: true })
      }))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/explore', name: 'explore', component: ExplorePage },
      { path: '/decks/:deckId', name: 'deck-detail', component: { template: '<div />' } },
    ] })
    await router.push('/explore'); await router.isReady()
    const push = vi.spyOn(router, 'push')
    const wrapper = mount(ExplorePage, { global: { plugins: [pinia, router] } })
    await flushPromises()
    await wrapper.get('[data-testid="copy-deck"]').trigger('click')
    await vi.waitFor(() => expect(signal).toBeInstanceOf(AbortSignal))

    wrapper.unmount()

    expect(signal?.aborted).toBe(true)
    expect(observedAbort).toBe(true)
    expect(push).not.toHaveBeenCalled()
  })

  it('aborts an explore request when the page unmounts', async () => {
    let signal: AbortSignal | null | undefined
    let observedAbort = false
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      signal = init?.signal
      init?.signal?.addEventListener('abort', () => { observedAbort = true; reject(init.signal?.reason) }, { once: true })
    }))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/explore', component: ExplorePage }] })
    await router.push('/explore'); await router.isReady()
    const wrapper = mount(ExplorePage, { global: { plugins: [pinia, router] } })
    await vi.waitFor(() => expect(signal).toBeInstanceOf(AbortSignal))

    wrapper.unmount()

    expect(signal?.aborted).toBe(true)
    expect(observedAbort).toBe(true)
  })
})
