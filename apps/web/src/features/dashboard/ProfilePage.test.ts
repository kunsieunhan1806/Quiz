import type { DashboardStats } from '@hanzi/shared'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import ProfilePage from './ProfilePage.vue'

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Bangkok',
}
const stats: DashboardStats = {
  asOf: '2026-08-06T05:00:00.000Z',
  dueCount: 3,
  currentStreak: 8,
  studiedMinutesLastSevenDays: 64,
  attemptsLastSevenDays: 29,
  accuracyPercent: 75,
  sevenDaySeries: [
    '2026-07-31', '2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06',
  ].map((date) => ({ date, studiedMinutes: 0, attempts: 0 })),
  recentDecks: [],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

async function mountPage() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore(pinia)
  auth.user = user
  auth.accessToken = 'profile-token'
  auth.isBootstrapped = true
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/profile', name: 'profile', component: ProfilePage },
    { path: '/login', name: 'login', component: { template: '<div>Đăng nhập</div>' } },
  ] })
  await router.push('/profile')
  await router.isReady()
  return { auth, router, wrapper: mount(ProfilePage, { global: { plugins: [pinia, router] } }) }
}

describe('profile page', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn()))
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows the real account fields and current server metrics without an unsupported HSK label', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(stats))
    const { wrapper } = await mountPage()
    await flushPromises()

    expect((wrapper.get('#profile-display-name').element as HTMLInputElement).value).toBe('Mai')
    expect((wrapper.get('#profile-timezone').element as HTMLInputElement).value).toBe('Asia/Bangkok')
    expect(wrapper.text()).toContain(user.email)
    expect(wrapper.get('[data-testid="profile-streak"]').text()).toContain('8')
    expect(wrapper.get('[data-testid="profile-minutes"]').text()).toContain('64')
    expect(wrapper.get('[data-testid="profile-attempts"]').text()).toContain('29')
    expect(wrapper.text()).not.toMatch(/HSK|cấp độ/i)
  })

  it('PATCHes display name and timezone then publishes the returned AuthUser atomically', async () => {
    const updated = { ...user, displayName: 'Mai Anh', timezone: 'Asia/Tokyo' }
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(stats))
      .mockResolvedValueOnce(json(updated))
    const { auth, wrapper } = await mountPage()
    await flushPromises()

    await wrapper.get('#profile-display-name').setValue('Mai Anh')
    await wrapper.get('#profile-timezone').setValue('Asia/Tokyo')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()

    const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(String(patchCall?.[0])).toBe('/api/v1/users/me')
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({ displayName: 'Mai Anh', timezone: 'Asia/Tokyo' })
    expect(auth.user).toEqual(updated)
    expect(wrapper.get('[data-testid="profile-status"]').text()).toContain('Đã lưu hồ sơ')
  })

  it('logs out immediately and routes to login', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(stats))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const { auth, router, wrapper } = await mountPage()
    await flushPromises()

    await wrapper.get('[data-testid="profile-logout"]').trigger('click')
    await flushPromises()

    expect(auth.isAuthenticated).toBe(false)
    expect(router.currentRoute.value.name).toBe('login')
  })
})
