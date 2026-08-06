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
const userB = {
  id: '10000000-0000-4000-8000-000000000002',
  email: 'lan@example.com',
  displayName: 'Lan',
  timezone: 'Asia/Tokyo',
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

function deferred<T>() {
  let resolve!: (value: T) => void
  return { promise: new Promise<T>((done) => { resolve = done }), resolve }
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

  it('does not publish pending account A metrics after logout', async () => {
    const pendingA = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => pendingA.promise)
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const { auth, wrapper } = await mountPage()

    await auth.logout()
    pendingA.resolve(json(stats))
    await flushPromises()

    expect(wrapper.find('[data-testid="profile-streak"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="profile-minutes"]').exists()).toBe(false)
  })

  it('reloads metrics for account B and ignores account A when the responses resolve inverted', async () => {
    const pendingA = deferred<Response>()
    const pendingB = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => pendingA.promise)
      .mockImplementationOnce(() => pendingB.promise)
    const { auth, wrapper } = await mountPage()

    auth.$reset()
    auth.user = userB
    auth.accessToken = 'profile-token-b'
    auth.isBootstrapped = true
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    const statsB: DashboardStats = {
      ...stats,
      currentStreak: 2,
      studiedMinutesLastSevenDays: 17,
      attemptsLastSevenDays: 6,
    }
    pendingB.resolve(json(statsB))
    await flushPromises()
    expect(wrapper.text()).toContain(userB.email)
    expect(wrapper.get('[data-testid="profile-streak"]').text()).toContain('2')

    pendingA.resolve(json(stats))
    await flushPromises()
    expect(wrapper.get('[data-testid="profile-streak"]').text()).toContain('2')
    expect(wrapper.get('[data-testid="profile-minutes"]').text()).toContain('17')
  })

  it('adopts a late automatic timezone for a clean field without reverting a dirty display name on submit', async () => {
    const pendingTimezone = deferred<Response>()
    const synced = { ...user, timezone: 'Asia/Tokyo' }
    const saved = { ...synced, displayName: 'Mai Anh' }
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      timeZone: 'Asia/Tokyo',
    } as Intl.ResolvedDateTimeFormatOptions)
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(stats))
      .mockImplementationOnce(() => pendingTimezone.promise)
      .mockResolvedValueOnce(json(saved))
    const { auth, wrapper } = await mountPage()
    await flushPromises()

    const syncing = auth.syncBrowserTimezone()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    await wrapper.get('#profile-display-name').setValue('Mai Anh')
    pendingTimezone.resolve(json(synced))
    await syncing
    await flushPromises()

    expect((wrapper.get('#profile-display-name').element as HTMLInputElement).value).toBe('Mai Anh')
    expect((wrapper.get('#profile-timezone').element as HTMLInputElement).value).toBe('Asia/Tokyo')

    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    const patchCalls = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(String(patchCalls[1]?.[1]?.body))).toEqual({
      displayName: 'Mai Anh',
    })
  })

  it('keeps an actively edited timezone when a late automatic sync publishes to the store', async () => {
    const pendingTimezone = deferred<Response>()
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      timeZone: 'Asia/Tokyo',
    } as Intl.ResolvedDateTimeFormatOptions)
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(stats))
      .mockImplementationOnce(() => pendingTimezone.promise)
      .mockResolvedValueOnce(json({ ...user, timezone: 'Europe/Paris' }))
    const { auth, wrapper } = await mountPage()
    await flushPromises()

    const syncing = auth.syncBrowserTimezone()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    await wrapper.get('#profile-timezone').setValue('Europe/Paris')
    pendingTimezone.resolve(json({ ...user, timezone: 'Asia/Tokyo' }))
    await syncing
    await flushPromises()

    expect((wrapper.get('#profile-timezone').element as HTMLInputElement).value).toBe('Europe/Paris')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    const patchCalls = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(String(patchCalls[1]?.[1]?.body))).toEqual({
      timezone: 'Europe/Paris',
    })
  })

  it('reloads stats once for an exact same-user timezone change and rejects an inverted old response', async () => {
    const pendingBangkok = deferred<Response>()
    const pendingTokyo = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => pendingBangkok.promise)
      .mockImplementationOnce(() => pendingTokyo.promise)
    const { auth, wrapper } = await mountPage()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

    auth.user = { ...auth.user!, timezone: 'Asia/Tokyo' }
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    expect(wrapper.find('[data-testid="profile-streak"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Đang tải thống kê')
    expect((wrapper.get('#profile-timezone').element as HTMLInputElement).value).toBe('Asia/Tokyo')

    auth.user = { ...auth.user!, displayName: 'Mai Anh' }
    await flushPromises()
    expect(fetch).toHaveBeenCalledTimes(2)

    const tokyoStats: DashboardStats = {
      ...stats,
      currentStreak: 14,
      studiedMinutesLastSevenDays: 88,
    }
    pendingTokyo.resolve(json(tokyoStats))
    await flushPromises()
    expect(wrapper.get('[data-testid="profile-streak"]').text()).toContain('14')

    pendingBangkok.resolve(json(stats))
    await flushPromises()
    expect(wrapper.get('[data-testid="profile-streak"]').text()).toContain('14')

    auth.user = { ...auth.user!, displayName: 'Mai Anh mới' }
    await flushPromises()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps edits made during a pending save dirty until an exact second partial save succeeds', async () => {
    const pendingFirstSave = deferred<Response>()
    const firstSavedUser = { ...user, displayName: 'Mai Anh' }
    const secondSavedUser = { ...user, displayName: 'Mai Anh mới' }
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(stats))
      .mockImplementationOnce(() => pendingFirstSave.promise)
      .mockResolvedValueOnce(json(secondSavedUser))
    const { auth, wrapper } = await mountPage()
    await flushPromises()

    await wrapper.get('#profile-display-name').setValue('Mai Anh')
    await wrapper.get('form').trigger('submit.prevent')
    await vi.waitFor(() => {
      const patchCalls = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH')
      expect(patchCalls).toHaveLength(1)
    })
    await wrapper.get('#profile-display-name').setValue('Mai Anh mới')

    pendingFirstSave.resolve(json(firstSavedUser))
    await flushPromises()

    expect((wrapper.get('#profile-display-name').element as HTMLInputElement).value).toBe('Mai Anh mới')
    expect(wrapper.get('[data-testid="profile-status"]').text()).toMatch(/chưa lưu/i)
    expect(wrapper.get('[data-testid="profile-status"]').text()).not.toContain('Đã lưu hồ sơ')
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeUndefined()

    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()

    const patchCalls = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH')
    expect(patchCalls).toHaveLength(2)
    expect(JSON.parse(String(patchCalls[0]?.[1]?.body))).toEqual({ displayName: 'Mai Anh' })
    expect(JSON.parse(String(patchCalls[1]?.[1]?.body))).toEqual({ displayName: 'Mai Anh mới' })
    expect(auth.user).toEqual(secondSavedUser)
    expect(wrapper.get('[data-testid="profile-status"]').text()).toContain('Đã lưu hồ sơ')
  })
})
