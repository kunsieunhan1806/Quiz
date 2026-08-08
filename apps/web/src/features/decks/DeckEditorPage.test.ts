import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import DeckEditorPage from './DeckEditorPage.vue'
import { useAuthStore } from '../auth/auth.store'

const user = { id: 'user-1', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' }
const otherUser = { ...user, id: 'user-2', email: 'lan@example.com', displayName: 'Lan' }
const detail = {
  id: 'deck-1', title: 'HSK 1', description: 'Từ cơ bản', visibility: 'PRIVATE' as const, hskLevel: 'HSK1' as const, tags: ['hsk'], sourceDeckId: null,
  owner: { id: user.id, displayName: user.displayName }, cards: [], version: 1,
  createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z', canEdit: true, canCopy: false,
}

function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; return { promise: new Promise<T>((done, fail) => { resolve = done; reject = fail }), resolve, reject } }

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
  const wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [testPinia, router] } })
  mountedPages.push(wrapper)
  return { router, wrapper }
}

describe('deck editor', () => {
  beforeEach(() => {
    testPinia = createPinia(); mountedPages = []; setActivePinia(testPinia); localStorage.clear()
    const auth = useAuthStore(); auth.user = user; auth.accessToken = 'token'
    vi.stubGlobal('fetch', vi.fn())
  })
  afterEach(() => { for (const wrapper of mountedPages) { try { wrapper.unmount() } catch { /* already unmounted */ } }; vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

  it('adds, removes, and reorders card rows with button controls', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="add-card"]').trigger('click'); await wrapper.get('[data-testid="add-card"]').trigger('click')
    await wrapper.findAll('[data-testid="card-hanzi"]')[0].setValue('你'); await wrapper.findAll('[data-testid="card-hanzi"]')[1].setValue('好')
    await wrapper.findAll('[data-testid="move-up"]')[1].trigger('click')
    expect((wrapper.findAll('[data-testid="card-hanzi"]')[0].element as HTMLInputElement).value).toBe('好')
    await wrapper.findAll('[data-testid="remove-card"]')[0].trigger('click')
    expect(wrapper.findAll('[data-testid="card-row"]')).toHaveLength(1)
  })

  it('keeps publishing disabled until two cards contain required fields', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="add-card"]').trigger('click'); await wrapper.get('[data-testid="add-card"]').trigger('click')
    expect(wrapper.get('[data-testid="visibility-public"]').attributes('disabled')).toBeDefined()
    for (const row of wrapper.findAll('[data-testid="card-row"]')) {
      await row.get('[data-testid="card-hanzi"]').setValue('你'); await row.get('[data-testid="card-pinyin"]').setValue('nǐ'); await row.get('[data-testid="card-meaning"]').setValue('bạn')
    }
    expect(wrapper.get('[data-testid="visibility-public"]').attributes('disabled')).toBeUndefined()
  })

  it('restores a local draft and deletes it only after one aggregate save and navigation', async () => {
    localStorage.setItem('hanzi:draft:user-1:new', JSON.stringify({ title: 'Bản nháp', description: '', visibility: 'PRIVATE', hskLevel: null, tags: [], cards: [] }))
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Bản nháp' }, 201))
    const { router, wrapper } = await mountPage(); await flushPromises()
    expect((wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Bản nháp')
    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.fullPath).toBe('/view/created')
    expect(localStorage.getItem('hanzi:draft:user-1:new')).toBeNull()
  })

  it('keeps the submitted draft and shows safe conflict copy after an optimistic version conflict', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response(detail)).mockResolvedValueOnce(response({ error: { code: 'DECK_VERSION_CONFLICT', message: 'raw', details: null, requestId: 'r' } }, 409))
    const { wrapper } = await mountPage('/decks/deck-1/edit'); await flushPromises()
    await wrapper.get('#deck-title').setValue('Bản sửa cũ'); await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('đã được thay đổi ở nơi khác')
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:deck-1') ?? '{}')).toMatchObject({ form: { title: 'Bản sửa cũ', version: 1 } })
  })

  it('loads the correct deck when the edit route changes in place', async () => {
    vi.mocked(fetch).mockImplementation((input) => Promise.resolve(response({ ...detail, id: String(input).includes('deck-b') ? 'deck-b' : 'deck-a', title: String(input).includes('deck-b') ? 'Bộ B' : 'Bộ A' })))
    const { router, wrapper } = await mountPage('/decks/deck-a/edit'); await flushPromises()
    expect((wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Bộ A')
    await router.push('/decks/deck-b/edit'); await flushPromises()
    expect((wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Bộ B')
  })

  it('preserves loaded version and card IDs when restoring a legacy edit draft', async () => {
    const cardId = '70000000-0000-4000-8000-000000000001'
    localStorage.setItem('hanzi:draft:user-1:deck-1', JSON.stringify({ intent: 'deck-1', form: { title: 'Bản nháp chỉnh sửa', description: '', visibility: 'PRIVATE', hskLevel: null, tags: [], cards: [{ id: cardId, hanzi: '字', pinyin: 'zì', meaningVi: 'chữ' }] }, recoveryId: 'obsolete' }))
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, version: 4, cards: [{ id: cardId, position: 1, hanzi: '字', pinyin: 'zì', meaningVi: 'chữ' }] }))
    const { wrapper } = await mountPage('/decks/deck-1/edit'); await flushPromises()
    expect((wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Bản nháp chỉnh sửa')
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, version: 5 }))
    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[1]?.[1]?.body))
    expect(payload).toMatchObject({ version: 4, cards: [{ id: cardId }] })
  })

  it('sends a single aggregate create with generated stable UUIDs in visible order', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'created' }, 201))
    const { wrapper } = await mountPage(); await wrapper.get('#deck-title').setValue('Từ mới')
    for (const values of [['你', 'nǐ', 'bạn'], ['好', 'hǎo', 'tốt']]) {
      await wrapper.get('[data-testid="add-card"]').trigger('click')
      const row = wrapper.findAll('[data-testid="card-row"]').at(-1)!
      await row.get('[data-testid="card-hanzi"]').setValue(values[0]); await row.get('[data-testid="card-pinyin"]').setValue(values[1]); await row.get('[data-testid="card-meaning"]').setValue(values[2])
    }
    await wrapper.findAll('[data-testid="move-up"]')[1].trigger('click')
    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = vi.mocked(fetch).mock.calls[0]
    const payload = JSON.parse(String(init?.body)) as { cards: Array<{ id: string; hanzi: string }> }
    expect(url).toBe('/api/v1/decks/aggregate'); expect(init?.method).toBe('POST')
    expect(payload.cards.map((card) => card.hanzi)).toEqual(['好', '你'])
    expect(payload.cards.every((card) => /^[0-9a-f-]{36}$/.test(card.id))).toBe(true)
  })

  it('aborts an edit load when the editor unmounts', async () => {
    let observedAbort = false
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => { observedAbort = true; reject(init.signal?.reason) }, { once: true })))
    const { wrapper } = await mountPage('/decks/deck-1/edit'); await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1)); wrapper.unmount(); await flushPromises()
    expect(observedAbort).toBe(true)
  })

  it('aborts an aggregate save on unmount and flushes the dirty draft to its original account key', async () => {
    let observedAbort = false
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => { observedAbort = true; reject(init.signal?.reason) }, { once: true })))
    const { wrapper } = await mountPage(); await wrapper.get('#deck-title').setValue('Chưa lưu'); await wrapper.get('form').trigger('submit.prevent'); await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1)); wrapper.unmount(); await flushPromises()
    expect(observedAbort).toBe(true)
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({ form: { title: 'Chưa lưu' } })
  })

  it('does not publish a late account-A save into account B or erase account A draft', async () => {
    const pending = deferred<Response>(); vi.mocked(fetch).mockImplementationOnce(() => pending.promise)
    const { router, wrapper } = await mountPage(); await wrapper.get('#deck-title').setValue('Bản của A'); await wrapper.get('form').trigger('submit.prevent')
    const auth = useAuthStore(); auth.user = otherUser; auth.accessToken = 'other'; await flushPromises()
    pending.resolve(response({ ...detail, id: 'created-a', title: 'Bản của A' })); await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/decks/new')
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({ form: { title: 'Bản của A' } })
    expect(localStorage.getItem('hanzi:draft:user-2:new')).toBeNull()
  })

  it('preserves live edits made while navigation after an atomic save is delayed', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...detail, id: 'created', title: 'Submitted' }, 201))
    const navigation = deferred<void>(); const { router, wrapper } = await mountPage()
    router.beforeEach(async (to) => { if (to.name === 'deck-detail') await navigation.promise })
    await wrapper.get('#deck-title').setValue('Submitted'); await wrapper.get('form').trigger('submit.prevent'); await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    await wrapper.get('#deck-title').setValue('Live during navigation'); wrapper.unmount(); navigation.resolve(); await flushPromises()
    expect(JSON.parse(localStorage.getItem('hanzi:draft:user-1:new') ?? '{}')).toMatchObject({ form: { title: 'Live during navigation' } })
  })

  it('does not expose raw server text in the save alert', async () => {
    const { wrapper } = await mountPage(); await wrapper.get('#deck-title').setValue('Từ mới')
    vi.mocked(fetch).mockResolvedValueOnce(response({ error: { code: 'UNEXPECTED', message: 'internal English failure', details: null, requestId: 'r' } }, 500))
    await wrapper.get('form').trigger('submit.prevent'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Không thể hoàn tất yêu cầu. Vui lòng thử lại.')
  })

  it('does not render a writable editor or issue mutations when an edit load fails', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ error: { code: 'DECK_NOT_FOUND', message: 'missing', details: null, requestId: 'r' } }, 404))
    const { wrapper } = await mountPage('/decks/deck-missing/edit'); await flushPromises()
    expect(wrapper.find('form').exists()).toBe(false); expect(wrapper.get('[role="alert"]').text()).toContain('Không tìm thấy bộ thẻ'); expect(fetch).toHaveBeenCalledTimes(1)
  })
})
