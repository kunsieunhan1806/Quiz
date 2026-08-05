import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import DeckEditorPage from './DeckEditorPage.vue'
import { useAuthStore } from '../auth/auth.store'

const user = { id: 'user-1', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' }
const detail = {
  id: 'deck-1', title: 'HSK 1', description: 'Từ cơ bản', visibility: 'PRIVATE', hskLevel: 'HSK1', tags: ['hsk'], sourceDeckId: null,
  owner: { id: user.id, displayName: user.displayName }, cards: [], createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z', canEdit: true, canCopy: false,
}

function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }

let testPinia: Pinia
async function mountPage(path = '/app/decks/new') {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/app/decks/new', name: 'deck-new', component: DeckEditorPage },
    { path: '/app/decks/:deckId/edit', name: 'deck-edit', component: DeckEditorPage },
    { path: '/app/decks/:deckId', name: 'deck-detail', component: { template: '<div>Chi tiết</div>' } },
    { path: '/app/decks', name: 'decks', component: { template: '<div>Bộ thẻ</div>' } },
  ] })
  await router.push(path)
  await router.isReady()
  return { router, wrapper: mount(DeckEditorPage, { global: { plugins: [testPinia, router] } }) }
}

describe('deck editor', () => {
  beforeEach(() => {
    testPinia = createPinia()
    setActivePinia(testPinia)
    localStorage.clear()
    const auth = useAuthStore()
    auth.user = user
    auth.accessToken = 'token'
    vi.stubGlobal('fetch', vi.fn())
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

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
    const { router, wrapper } = await mountPage('/app/decks/deck-a/edit')
    await flushPromises()
    expect((wrapper.get('#deck-title').element as HTMLInputElement).value).toBe('Bộ A')
    await router.push('/app/decks/deck-b/edit')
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
})
