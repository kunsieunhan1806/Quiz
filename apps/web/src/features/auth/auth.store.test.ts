import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watch } from 'vue'
import { authorizedFetch } from './auth.api'
import { useAuthStore } from './auth.store'

const user = {
  id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

type SettledOutcome<T> =
  | { status: 'fulfilled'; value: T }
  | { status: 'rejected'; reason: unknown }

type PromptOutcome<T> = SettledOutcome<T>
  | { status: 'pending' }

function captureOutcome<T>(promise: Promise<T>): Promise<SettledOutcome<T>> {
  return promise.then(
    (value): SettledOutcome<T> => ({ status: 'fulfilled', value }),
    (reason): SettledOutcome<T> => ({ status: 'rejected', reason }),
  )
}

function outcomeBeforeNextTask<T>(promise: Promise<T>): Promise<PromptOutcome<T>> {
  return Promise.race([
    captureOutcome(promise),
    new Promise<PromptOutcome<T>>((resolve) => {
      setTimeout(() => resolve({ status: 'pending' }), 0)
    }),
  ])
}

const authRaceRepetitions = Array.from(
  { length: Math.max(1, Number.parseInt(process.env.AUTH_RACE_REPETITIONS ?? '1', 10) || 1) },
  (_value, index) => index + 1,
)
const authorizationBoundaryCases = authRaceRepetitions.flatMap((repetition) =>
  (['replacement user', 'logout'] as const).map((invalidation) => [invalidation, repetition] as const),
)

describe('auth store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps a successful login access token in memory instead of browser storage', async () => {
    const fetchMock = vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ accessToken: 'memory-only', user }))
    const store = useAuthStore()

    await store.login({ email: user.email, password: 'correct-password' })

    expect(store.accessToken).toBe('memory-only')
    expect(store.user).toEqual(user)
    expect(store.isAuthenticated).toBe(true)
    expect(localStorage.getItem('accessToken')).toBeNull()
    expect(sessionStorage.getItem('accessToken')).toBeNull()
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/login', expect.objectContaining({ credentials: 'include' }))
  })

  it('notifies a new authenticated-session generation only after user and token are coherent', async () => {
    const userB = { ...user, id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a8e', email: 'lan@example.com' }
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'token-b', user: userB }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'token-b-refreshed', user: userB }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const store = useAuthStore()
    store.user = user
    store.accessToken = 'token-a'
    const snapshots: Array<{ userId: string | undefined; accessToken: string | null }> = []
    watch(
      () => store.authenticatedSessionGeneration,
      () => { snapshots.push({ userId: store.user?.id, accessToken: store.accessToken }) },
      { flush: 'sync' },
    )

    await store.login({ email: userB.email, password: 'correct-password' })

    expect(snapshots).toEqual([{ userId: userB.id, accessToken: 'token-b' }])
    await store.refresh()
    expect(store.accessToken).toBe('token-b-refreshed')
    expect(snapshots).toHaveLength(1)

    await store.logout()
    expect(snapshots).toEqual([
      { userId: userB.id, accessToken: 'token-b' },
      { userId: undefined, accessToken: null },
    ])
  })

  it('bootstraps an authenticated session by refreshing its credentialed cookie once', async () => {
    const fetchMock = vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ accessToken: 'refreshed-token', user }))
    const store = useAuthStore()

    await store.bootstrap()

    expect(store.accessToken).toBe('refreshed-token')
    expect(store.user).toEqual(user)
    expect(store.isBootstrapped).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/refresh', expect.objectContaining({
      method: 'POST', credentials: 'include',
    }))
  })

  it('retries one unauthorized request after a single successful refresh', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'renewed-token', user }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
    const store = useAuthStore()
    store.accessToken = 'expired-token'

    const response = await authorizedFetch('/api/v1/protected', { method: 'GET' }, store)

    expect(response.status).toBe(200)
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/v1/protected', expect.objectContaining({ credentials: 'include' }))
    expect((vi.mocked(fetch).mock.calls[0]?.[1]?.headers as Headers).get('Authorization')).toBe('Bearer expired-token')
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/v1/auth/refresh', expect.objectContaining({ credentials: 'include' }))
    expect((vi.mocked(fetch).mock.calls[2]?.[1]?.headers as Headers).get('Authorization')).toBe('Bearer renewed-token')
  })

  it('does not repeat refresh after the retry is also unauthorized', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'renewed-token', user }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    const store = useAuthStore()
    store.accessToken = 'expired-token'

    const response = await authorizedFetch('/api/v1/protected', {}, store)

    expect(response.status).toBe(401)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it.each(authRaceRepetitions)(
    'revalidates a bound authorization context after refresh before dispatching a retry (repetition %i)',
    async () => {
      const invalidated = new DOMException('Authenticated profile context changed', 'AbortError')
      let current = true
      const assertAuthorization = vi.fn(() => {
        if (!current) throw invalidated
      })
      const refresh = vi.fn().mockImplementation(async () => {
        current = false
        return true
      })
      const session = {
        get accessToken(): string { return current ? 'profile-token-a' : 'profile-token-b' },
        refresh,
        refreshEpoch: 0,
        canRefresh: () => true,
        assertAuthorization,
      }
      vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }))

      await expect(authorizedFetch('/api/v1/users/me', { method: 'PATCH' }, session)).rejects.toBe(invalidated)

      expect(fetch).toHaveBeenCalledTimes(1)
      expect(assertAuthorization).toHaveBeenCalled()
    },
  )

  it('does not start refresh when the caller aborts before a deferred 401 settles', async () => {
    const controller = new AbortController()
    const reason = new DOMException('Route changed', 'AbortError')
    let resolveProtected: ((response: Response) => void) | undefined
    const refresh = vi.fn().mockResolvedValue(true)
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((resolve) => {
      expect(init?.signal).toBe(controller.signal)
      init?.signal?.addEventListener('abort', () => undefined, { once: true })
      resolveProtected = resolve
    }))

    const request = authorizedFetch('/api/v1/protected', { signal: controller.signal }, {
      accessToken: 'expired-token', refresh, refreshEpoch: 0, canRefresh: () => true,
    })
    controller.abort(reason)
    resolveProtected?.(new Response(null, { status: 401 }))

    await expect(request).rejects.toBe(reason)
    expect(refresh).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not retry a protected request when its caller aborts during refresh', async () => {
    const controller = new AbortController()
    const reason = new DOMException('Route changed', 'AbortError')
    let resolveRefresh: ((refreshed: boolean) => void) | undefined
    const refresh = vi.fn().mockImplementation(() => new Promise<boolean>((resolve) => { resolveRefresh = resolve }))
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }))

    const request = authorizedFetch('/api/v1/protected', { signal: controller.signal }, {
      accessToken: 'expired-token', refresh, refreshEpoch: 0, canRefresh: () => true,
    })
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    controller.abort(reason)
    const promptResult = await Promise.race([
      request.catch((cause) => cause),
      new Promise((resolve) => setTimeout(() => resolve('still pending'), 10)),
    ])

    expect(promptResult).toBe(reason)
    resolveRefresh?.(true)

    await expect(request).rejects.toBe(reason)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('shares one refresh request between concurrent callers', async () => {
    let resolveRefresh: ((response: Response) => void) | undefined
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve }))
    const store = useAuthStore()

    const first = store.refresh()
    const second = store.refresh()
    resolveRefresh?.(jsonResponse({ accessToken: 'shared-token', user }))

    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('logs out with credentials and clears its in-memory session', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }))
    const store = useAuthStore()
    store.accessToken = 'token-to-clear'
    store.user = user

    await store.logout()

    expect(store.accessToken).toBeNull()
    expect(store.user).toBeNull()
    expect(fetch).toHaveBeenCalledWith('/api/v1/auth/logout', expect.objectContaining({
      method: 'POST', credentials: 'include',
    }))
  })

  it('does not restore a session when a refresh completes after logout', async () => {
    let resolveRefresh: ((response: Response) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const store = useAuthStore()
    store.accessToken = 'old-token'
    store.user = user

    const refreshing = store.refresh()
    store.logout()

    expect(store.accessToken).toBeNull()
    expect(store.user).toBeNull()
    resolveRefresh?.(jsonResponse({ accessToken: 'late-token', user }))
    await expect(refreshing).resolves.toBe(false)
    expect(store.accessToken).toBeNull()
    expect(store.user).toBeNull()
  })

  it('returns from logout even when its network request fails', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'))
    const store = useAuthStore()
    store.accessToken = 'token-to-clear'
    store.user = user

    await expect(store.logout()).resolves.toBeUndefined()

    expect(store.accessToken).toBeNull()
    expect(store.user).toBeNull()
  })

  it('does not refresh after logout when a pre-logout protected request later returns 401', async () => {
    let resolveProtected: ((response: Response) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveProtected = resolve }))
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'late-token', user }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
    const store = useAuthStore()
    store.accessToken = 'old-token'
    store.user = user

    const protectedRequest = authorizedFetch('/api/v1/protected', {}, store)
    store.logout()
    resolveProtected?.(new Response(null, { status: 401 }))

    await expect(protectedRequest).resolves.toMatchObject({ status: 401 })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(store.isAuthenticated).toBe(false)
  })

  it('waits for a pending logout before issuing login and can refresh the new session', async () => {
    let resolveLogout: ((response: Response) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLogout = resolve }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'new-token', user }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'refreshed-new-token', user }))
    const store = useAuthStore()

    store.logout()
    const login = store.login({ email: user.email, password: 'correct-password' })
    expect(fetch).toHaveBeenCalledTimes(1)

    resolveLogout?.(new Response(null, { status: 204 }))
    await login
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(store.refresh()).resolves.toBe(true)
    expect(store.accessToken).toBe('refreshed-new-token')
  })

  it('continues registration after a failed logout settles without an unhandled rejection', async () => {
    let rejectLogout: ((error: Error) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectLogout = reject }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'registered-token', user }))
    const store = useAuthStore()

    store.logout()
    const registration = store.register({ displayName: user.displayName, email: user.email, password: 'correct-password' })
    expect(fetch).toHaveBeenCalledTimes(1)

    rejectLogout?.(new Error('offline'))
    await registration
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(store.accessToken).toBe('registered-token')
  })

  it('serializes two logouts before a later login mutation', async () => {
    let resolveFirst: ((response: Response) => void) | undefined
    let resolveSecond: ((response: Response) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'new-token', user }))
    const store = useAuthStore()

    store.logout()
    store.logout()
    const login = store.login({ email: user.email, password: 'correct-password' })
    expect(fetch).toHaveBeenCalledTimes(1)
    resolveFirst?.(new Response(null, { status: 204 }))
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    resolveSecond?.(new Response(null, { status: 204 }))
    await login
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(store.isAuthenticated).toBe(true)
  })

  it('does not apply a login that resolves after a later queued logout', async () => {
    let resolveLogin: ((response: Response) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLogin = resolve }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const store = useAuthStore()

    const login = store.login({ email: user.email, password: 'correct-password' })
    store.logout()
    resolveLogin?.(jsonResponse({ accessToken: 'stale-token', user }))
    await login
    expect(store.isAuthenticated).toBe(false)
    await Promise.resolve()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('advances the queue after an aborted hanging logout', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'after-timeout', user }))
    const store = useAuthStore()

    store.logout()
    const login = store.login({ email: user.email, password: 'correct-password' })
    await vi.advanceTimersByTimeAsync(10_000)
    await login
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(store.accessToken).toBe('after-timeout')
    vi.useRealTimers()
  })

  it('applies FIFO login results so the final state matches the final cookie issuer', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'token-a', user: { ...user, email: 'a@example.com' } }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'token-b', user: { ...user, email: 'b@example.com' } }))
    const store = useAuthStore()

    await Promise.all([
      store.login({ email: 'a@example.com', password: 'correct-password' }),
      store.login({ email: 'b@example.com', password: 'correct-password' }),
    ])

    expect(store.accessToken).toBe('token-b')
    expect(store.user?.email).toBe('b@example.com')
  })

  it('keeps a deferred registration ahead of a later login and applies the login session last', async () => {
    let resolveRegister: ((response: Response) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRegister = resolve }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'login-token', user: { ...user, email: 'login@example.com' } }))
    const store = useAuthStore()

    const registration = store.register({ displayName: 'Register', email: 'register@example.com', password: 'correct-password' })
    const login = store.login({ email: 'login@example.com', password: 'correct-password' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('/api/v1/auth/register')
    resolveRegister?.(jsonResponse({ accessToken: 'register-token', user: { ...user, email: 'register@example.com' } }))
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe('/api/v1/auth/login')
    await Promise.all([registration, login])

    expect(store.accessToken).toBe('login-token')
    expect(store.user?.email).toBe('login@example.com')
  })

  it('aborts the active refresh request when logout begins and later login still runs', async () => {
    let refreshSignal: AbortSignal | undefined
    vi.mocked(fetch)
      .mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
        const signal = init?.signal
        if (!(signal instanceof AbortSignal)) throw new Error('refresh request requires an AbortSignal')
        refreshSignal = signal
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'after-abort', user }))
    const store = useAuthStore()

    const refresh = store.refresh()
    expect(refreshSignal).toBeInstanceOf(AbortSignal)
    store.logout()
    await expect(refresh).resolves.toBe(false)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    await store.login({ email: user.email, password: 'correct-password' })
    expect(store.accessToken).toBe('after-abort')
  })

  it('atomically replaces the authenticated user after a current profile update', async () => {
    const updated = { ...user, displayName: 'Mai Anh', timezone: 'Asia/Tokyo' }
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(updated))
    const store = useAuthStore()
    store.user = user
    store.accessToken = 'profile-token'

    await expect(store.updateUser({ displayName: 'Mai Anh', timezone: 'Asia/Tokyo' })).resolves.toEqual(updated)

    expect(store.user).toEqual(updated)
    expect(store.accessToken).toBe('profile-token')
  })

  it('does not publish a profile update that resolves after logout', async () => {
    let resolveUpdate: ((response: Response) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveUpdate = resolve }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const store = useAuthStore()
    store.user = user
    store.accessToken = 'profile-token'

    const updating = store.updateUser({ displayName: 'Late Mai' })
    const updatingOutcome = captureOutcome(updating)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    store.logout()
    resolveUpdate?.(jsonResponse({ ...user, displayName: 'Late Mai' }))
    await expect(updatingOutcome).resolves.toMatchObject({ status: 'rejected' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(store.user).toBeNull()
    expect(store.accessToken).toBeNull()
  })

  it('serializes same-session profile updates at dispatch and publishes them in invocation order', async () => {
    let resolveOlder: ((response: Response) => void) | undefined
    let resolveNewer: ((response: Response) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOlder = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveNewer = resolve }))
    const store = useAuthStore()
    store.user = user
    store.accessToken = 'profile-token'

    const older = store.updateUser({ displayName: 'Mai cũ' })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const newer = store.updateUser({ displayName: 'Mai mới' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fetch).toHaveBeenCalledTimes(1)

    const olderUser = { ...user, displayName: 'Mai cũ' }
    resolveOlder?.(jsonResponse(olderUser))
    await expect(older).resolves.toEqual(olderUser)
    expect(store.user).toEqual(olderUser)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    const newestUser = { ...user, displayName: 'Mai mới' }
    resolveNewer?.(jsonResponse(newestUser))
    await expect(newer).resolves.toEqual(newestUser)
    expect(store.user).toEqual(newestUser)
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toEqual({ displayName: 'Mai cũ' })
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]?.[1]?.body))).toEqual({ displayName: 'Mai mới' })
  })

  it('keeps an older authoritative success when the queued newer profile request fails', async () => {
    let resolveOlder: ((response: Response) => void) | undefined
    let rejectNewer: ((cause: Error) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOlder = resolve }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectNewer = reject }))
    const store = useAuthStore()
    store.user = user
    store.accessToken = 'profile-token'

    const older = store.updateUser({ displayName: 'Mai đã lưu' })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const newer = store.updateUser({ displayName: 'Mai chưa lưu' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetch).toHaveBeenCalledTimes(1)

    const olderUser = { ...user, displayName: 'Mai đã lưu' }
    resolveOlder?.(jsonResponse(olderUser))
    await expect(older).resolves.toEqual(olderUser)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    rejectNewer?.(new Error('offline'))
    await expect(newer).rejects.toThrow('Network request failed')

    expect(store.user).toEqual(olderUser)
  })

  it('dispatches the one-shot timezone update before a later manual profile save', async () => {
    let resolveTimezone: ((response: Response) => void) | undefined
    let resolveManual: ((response: Response) => void) | undefined
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      timeZone: 'Asia/Tokyo',
    } as Intl.ResolvedDateTimeFormatOptions)
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveTimezone = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveManual = resolve }))
    const store = useAuthStore()
    store.user = user
    store.accessToken = 'profile-token'

    const timezoneSync = store.syncBrowserTimezone()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const manualUpdate = store.updateUser({ displayName: 'Mai Anh', timezone: 'Europe/Paris' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetch).toHaveBeenCalledTimes(1)

    const timezoneUser = { ...user, timezone: 'Asia/Tokyo' }
    resolveTimezone?.(jsonResponse(timezoneUser))
    await timezoneSync
    expect(store.user).toEqual(timezoneUser)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    const manualUser = { ...user, displayName: 'Mai Anh', timezone: 'Europe/Paris' }
    resolveManual?.(jsonResponse(manualUser))
    await manualUpdate
    expect(store.user).toEqual(manualUser)
    await store.syncBrowserTimezone()

    expect(store.user).toEqual(manualUser)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does not dispatch a queued profile update after logout invalidates its captured session', async () => {
    let resolveFirst: ((response: Response) => void) | undefined
    let profileCalls = 0
    vi.mocked(fetch).mockImplementation((input) => {
      if (String(input) === '/api/v1/users/me') {
        profileCalls += 1
        if (profileCalls === 1) return new Promise((resolve) => { resolveFirst = resolve })
        return Promise.resolve(jsonResponse({ ...user, displayName: 'Leaked update' }))
      }
      if (String(input) === '/api/v1/auth/logout') return Promise.resolve(new Response(null, { status: 204 }))
      throw new Error(`Unexpected request: ${String(input)}`)
    })
    const store = useAuthStore()
    store.user = user
    store.accessToken = 'profile-token'

    const first = store.updateUser({ displayName: 'First update' })
    await vi.waitFor(() => expect(profileCalls).toBe(1))
    const queued = store.updateUser({ displayName: 'Must not dispatch' })
    const firstOutcome = captureOutcome(first)
    const queuedOutcome = captureOutcome(queued)
    await store.logout()
    resolveFirst?.(jsonResponse({ ...user, displayName: 'First update' }))

    await expect(Promise.all([firstOutcome, queuedOutcome])).resolves.toMatchObject([
      { status: 'rejected' },
      { status: 'rejected' },
    ])

    expect(profileCalls).toBe(1)
    expect(store.user).toBeNull()
    expect(store.accessToken).toBeNull()
  })

  it('does not dispatch a queued profile update with a replacement user token', async () => {
    let resolveFirst: ((response: Response) => void) | undefined
    let profileCalls = 0
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (String(input) !== '/api/v1/users/me') throw new Error(`Unexpected request: ${String(input)}`)
      profileCalls += 1
      if (profileCalls === 1) {
        expect((init?.headers as Headers).get('Authorization')).toBe('Bearer profile-token-a')
        return new Promise((resolve) => { resolveFirst = resolve })
      }
      return Promise.resolve(jsonResponse({ ...user, displayName: 'Leaked update' }))
    })
    const replacementUser = { ...user, id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a8e', email: 'lan@example.com' }
    const store = useAuthStore()
    store.user = user
    store.accessToken = 'profile-token-a'

    const first = store.updateUser({ displayName: 'First update' })
    await vi.waitFor(() => expect(profileCalls).toBe(1))
    const queued = store.updateUser({ displayName: 'Must not cross users' })
    const firstOutcome = captureOutcome(first)
    const queuedOutcome = captureOutcome(queued)
    store.user = replacementUser
    store.accessToken = 'profile-token-b'
    resolveFirst?.(jsonResponse({ ...user, displayName: 'First update' }))

    await expect(Promise.all([firstOutcome, queuedOutcome])).resolves.toMatchObject([
      { status: 'rejected' },
      { status: 'rejected' },
    ])

    expect(profileCalls).toBe(1)
    expect(store.user).toEqual(replacementUser)
    expect(store.accessToken).toBe('profile-token-b')
  })

  it('does not dispatch or retry a queued profile update after refresh failure clears the session', async () => {
    let resolveFirst: ((response: Response) => void) | undefined
    let profileCalls = 0
    let refreshCalls = 0
    vi.mocked(fetch).mockImplementation((input) => {
      if (String(input) === '/api/v1/users/me') {
        profileCalls += 1
        if (profileCalls === 1) return new Promise((resolve) => { resolveFirst = resolve })
        return Promise.resolve(jsonResponse({ ...user, displayName: 'Leaked update' }))
      }
      if (String(input) === '/api/v1/auth/refresh') {
        refreshCalls += 1
        return Promise.resolve(jsonResponse({
          error: { code: 'AUTH_REQUIRED', message: 'Authentication is required', details: null, requestId: 'request-1' },
        }, 401))
      }
      throw new Error(`Unexpected request: ${String(input)}`)
    })
    const store = useAuthStore()
    store.user = user
    store.accessToken = 'profile-token'

    const first = store.updateUser({ displayName: 'First update' })
    await vi.waitFor(() => expect(profileCalls).toBe(1))
    const queued = store.updateUser({ displayName: 'Must not dispatch' })
    const firstOutcome = captureOutcome(first)
    const queuedOutcome = captureOutcome(queued)
    await expect(store.refresh()).resolves.toBe(false)
    resolveFirst?.(jsonResponse({ ...user, displayName: 'First update' }))

    await expect(Promise.all([firstOutcome, queuedOutcome])).resolves.toMatchObject([
      { status: 'rejected' },
      { status: 'rejected' },
    ])

    expect(profileCalls).toBe(1)
    expect(refreshCalls).toBe(1)
    expect(store.user).toBeNull()
    expect(store.accessToken).toBeNull()
  })

  it.each(authorizationBoundaryCases)(
    'does not authorize queued user A profile work from a mutable session after %s at the API boundary (repetition %i)',
    async (invalidation) => {
      let resolveFirst: ((response: Response) => void) | undefined
      let resolveBoundary: (() => void) | undefined
      let invalidatedAtBoundary = false
      const replacementUser = {
        ...user,
        id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a8e',
        email: 'lan@example.com',
      }
      const profileRequests: Array<{ authorization: string | null; body: unknown }> = []
      vi.mocked(fetch).mockImplementation((input, init) => {
        const path = String(input)
        if (path === '/api/v1/users/me') {
          profileRequests.push({
            authorization: new Headers(init?.headers).get('authorization'),
            body: JSON.parse(String(init?.body)),
          })
          if (profileRequests.length === 1) {
            return new Promise((resolve) => { resolveFirst = resolve })
          }
          return Promise.resolve(jsonResponse({ ...user, displayName: 'Queued user A' }))
        }
        if (path === '/api/v1/auth/logout') return Promise.resolve(new Response(null, { status: 204 }))
        throw new Error(`Unexpected request: ${path}`)
      })
      const store = useAuthStore()
      store.user = user
      store.accessToken = 'profile-token-a'

      const first = store.updateUser({ displayName: 'First user A' })
      await vi.waitFor(() => expect(profileRequests).toHaveLength(1))
      const queued = store.updateUser({ displayName: 'Queued user A' })
      const boundaryInvalidated = new Promise<void>((resolve) => { resolveBoundary = resolve })
      void first.then(() => {
        queueMicrotask(() => {
          invalidatedAtBoundary = true
          if (invalidation === 'replacement user') {
            store.user = replacementUser
            store.accessToken = 'profile-token-b'
          } else {
            void store.logout()
          }
          resolveBoundary?.()
        })
      })

      resolveFirst?.(jsonResponse({ ...user, displayName: 'First user A' }))
      await boundaryInvalidated
      const queuedOutcome = await outcomeBeforeNextTask(queued)
      await Promise.allSettled([first, queued])

      expect(invalidatedAtBoundary).toBe(true)
      expect(profileRequests).toEqual([{
        authorization: 'Bearer profile-token-a',
        body: { displayName: 'First user A' },
      }])
      expect(queuedOutcome).toMatchObject({ status: 'rejected' })
    },
  )

  it.each(authRaceRepetitions)(
    'invalidates hanging user A profile jobs promptly and lets user B update on an independent queue (repetition %i)',
    async () => {
      let resolveActiveA: ((response: Response) => void) | undefined
      const userB = {
        ...user,
        id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a8e',
        email: 'lan@example.com',
        displayName: 'Lan',
      }
      const updatedUserB = { ...userB, displayName: 'Lan Anh' }
      const profileRequests: Array<{ authorization: string | null; body: unknown }> = []
      vi.mocked(fetch).mockImplementation((input, init) => {
        const path = String(input)
        if (path === '/api/v1/users/me') {
          const body = JSON.parse(String(init?.body)) as { displayName?: string }
          profileRequests.push({
            authorization: new Headers(init?.headers).get('authorization'),
            body,
          })
          if (body.displayName === 'Active user A') {
            return new Promise((resolve) => { resolveActiveA = resolve })
          }
          if (body.displayName === 'User B update') return Promise.resolve(jsonResponse(updatedUserB))
          return Promise.resolve(jsonResponse({ ...user, displayName: 'Queued user A' }))
        }
        if (path === '/api/v1/auth/logout') return Promise.resolve(new Response(null, { status: 204 }))
        if (path === '/api/v1/auth/login') {
          return Promise.resolve(jsonResponse({ accessToken: 'profile-token-b', user: userB }))
        }
        throw new Error(`Unexpected request: ${path}`)
      })
      const store = useAuthStore()
      store.user = user
      store.accessToken = 'profile-token-a'

      const activeA = store.updateUser({ displayName: 'Active user A' })
      await vi.waitFor(() => expect(profileRequests).toHaveLength(1))
      const queuedA = store.updateUser({ displayName: 'Queued user A' })
      const activeAOutcome = activeA.then(
        (value): PromptOutcome<typeof value> => ({ status: 'fulfilled', value }),
        (reason): PromptOutcome<never> => ({ status: 'rejected', reason }),
      )
      const queuedAOutcome = queuedA.then(
        (value): PromptOutcome<typeof value> => ({ status: 'fulfilled', value }),
        (reason): PromptOutcome<never> => ({ status: 'rejected', reason }),
      )

      await store.logout()
      await store.login({ email: userB.email, password: 'correct-password' })
      const updatingB = store.updateUser({ displayName: 'User B update' })

      const [activePrompt, queuedPrompt, userBPrompt] = await Promise.all([
        outcomeBeforeNextTask(activeA),
        outcomeBeforeNextTask(queuedA),
        outcomeBeforeNextTask(updatingB),
      ])

      const lateUserAResponse = jsonResponse({ ...user, displayName: 'Late user A' })
      resolveActiveA?.(lateUserAResponse)
      await Promise.all([activeAOutcome, queuedAOutcome, updatingB.then(
        (value): PromptOutcome<typeof value> => ({ status: 'fulfilled', value }),
        (reason): PromptOutcome<never> => ({ status: 'rejected', reason }),
      )])
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (!lateUserAResponse.bodyUsed) await lateUserAResponse.body?.cancel()

      expect([activePrompt.status, queuedPrompt.status, userBPrompt.status]).toEqual([
        'rejected',
        'rejected',
        'fulfilled',
      ])
      expect(userBPrompt).toEqual({ status: 'fulfilled', value: updatedUserB })
      expect(profileRequests).toEqual([
        { authorization: 'Bearer profile-token-a', body: { displayName: 'Active user A' } },
        { authorization: 'Bearer profile-token-b', body: { displayName: 'User B update' } },
      ])
      expect(store.user).toEqual(updatedUserB)
      expect(store.accessToken).toBe('profile-token-b')
    },
  )

  it('attempts a differing valid browser timezone only once in one authenticated session', async () => {
    const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const storedTimezone = browserTimezone === 'UTC' ? 'Asia/Bangkok' : 'UTC'
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'))
    const store = useAuthStore()
    store.user = { ...user, timezone: storedTimezone }
    store.accessToken = 'profile-token'

    await expect(store.syncBrowserTimezone()).resolves.toBeUndefined()
    await expect(store.syncBrowserTimezone()).resolves.toBeUndefined()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toEqual({ timezone: browserTimezone })
    expect(store.user?.timezone).toBe(storedTimezone)
  })

  it('does not PATCH when the browser timezone matches or is not a valid IANA value', async () => {
    const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const store = useAuthStore()
    store.user = { ...user, timezone: browserTimezone }
    store.accessToken = 'profile-token'

    await store.syncBrowserTimezone()
    expect(fetch).not.toHaveBeenCalled()

    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'Mars/Olympus' } as Intl.ResolvedDateTimeFormatOptions)
    store.user = { ...user, id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a8d', timezone: 'Asia/Bangkok' }
    await store.syncBrowserTimezone()

    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores a late timezone response across user crossover and permits one attempt for the new user', async () => {
    const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const storedTimezone = browserTimezone === 'UTC' ? 'Asia/Bangkok' : 'UTC'
    let resolveFirst: ((response: Response) => void) | undefined
    vi.mocked(fetch)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockResolvedValueOnce(jsonResponse({ ...user, id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a8d', email: 'lan@example.com', timezone: browserTimezone }))
    const store = useAuthStore()
    store.user = { ...user, timezone: storedTimezone }
    store.accessToken = 'token-a'

    const first = store.syncBrowserTimezone()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    store.user = { ...user, id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a8d', email: 'lan@example.com', timezone: storedTimezone }
    store.accessToken = 'token-b'
    resolveFirst?.(jsonResponse({ ...user, timezone: browserTimezone }))
    await first
    await store.syncBrowserTimezone()

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(store.user).toMatchObject({ email: 'lan@example.com', timezone: browserTimezone })
  })
})
