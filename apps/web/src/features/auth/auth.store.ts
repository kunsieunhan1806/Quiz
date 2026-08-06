import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { authApi } from './auth.api'
import type { AuthResponse, AuthUser, LoginInput, RegisterInput, UpdateUserInput } from './auth.types'

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null)
  const accessToken = ref<string | null>(null)
  const isAuthenticated = computed(() => Boolean(user.value && accessToken.value))
  const isBootstrapped = ref(false)
  const refreshEpoch = ref(0)
  const invalidationGeneration = ref(0)
  const authenticatedSessionGeneration = ref(0)
  const refreshAllowed = ref(true)
  let refreshPromise: Promise<boolean> | null = null
  let refreshController: AbortController | null = null
  let mutationTail: Promise<void> | null = null
  let profileMutationTail: Promise<void> | null = null
  let timezoneAttempt: { generation: number; userId: string } | null = null
  const mutationTimeoutMs = 10_000

  function applySession(session: AuthResponse, beginsAuthenticatedSession = false): void {
    const changedUser = user.value?.id !== session.user.id
    const wasAuthenticated = Boolean(user.value && accessToken.value)
    if (beginsAuthenticatedSession || changedUser || !wasAuthenticated) {
      authenticatedSessionGeneration.value += 1
      timezoneAttempt = null
    }
    user.value = session.user
    accessToken.value = session.accessToken
  }

  function clearSession(): void {
    if (user.value || accessToken.value) authenticatedSessionGeneration.value += 1
    timezoneAttempt = null
    user.value = null
    accessToken.value = null
  }

  function establishSession(session: AuthResponse): void {
    refreshEpoch.value += 1
    refreshAllowed.value = true
    refreshController?.abort()
    refreshController = null
    refreshPromise = null
    applySession(session, true)
  }

  async function login(input: LoginInput): Promise<void> {
    const generation = invalidationGeneration.value
    const session = await enqueueMutation((signal) => authApi.login(input, signal))
    if (generation === invalidationGeneration.value) establishSession(session)
  }

  async function register(input: RegisterInput): Promise<void> {
    const generation = invalidationGeneration.value
    const session = await enqueueMutation((signal) => authApi.register(input, signal))
    if (generation === invalidationGeneration.value) establishSession(session)
  }

  async function refresh(): Promise<boolean> {
    if (!refreshAllowed.value) return false
    if (!refreshPromise) {
      const versionAtStart = refreshEpoch.value
      const controller = new AbortController()
      const pendingRefresh = enqueueMutation((signal) => authApi.refresh(signal), controller)
        .then((session) => {
          if (versionAtStart !== refreshEpoch.value || !refreshAllowed.value) return false
          applySession(session)
          return true
        })
        .catch(() => {
          if (versionAtStart === refreshEpoch.value && refreshAllowed.value) clearSession()
          return false
        })
        .finally(() => {
          if (refreshPromise === pendingRefresh) {
            refreshPromise = null
            refreshController = null
          }
        })
      refreshPromise = pendingRefresh
      refreshController = controller
    }
    return refreshPromise
  }

  async function bootstrap(): Promise<void> {
    if (isBootstrapped.value) return
    await refresh()
    isBootstrapped.value = true
  }

  function logout(): Promise<void> {
    invalidationGeneration.value += 1
    refreshEpoch.value += 1
    refreshAllowed.value = false
    clearSession()
    isBootstrapped.value = true
    refreshController?.abort()
    refreshController = null
    refreshPromise = null
    void enqueueMutation((signal) => authApi.logout(signal)).catch(() => undefined)
    return Promise.resolve()
  }

  function $reset(): void {
    invalidationGeneration.value += 1
    refreshEpoch.value += 1
    refreshAllowed.value = true
    clearSession()
    isBootstrapped.value = false
    refreshController?.abort()
    refreshController = null
    refreshPromise = null
  }

  function canRefresh(epoch: number): boolean {
    return refreshAllowed.value && refreshEpoch.value === epoch
  }

  async function updateUser(input: UpdateUserInput, signal?: AbortSignal): Promise<AuthUser> {
    const generation = invalidationGeneration.value
    const sessionGeneration = authenticatedSessionGeneration.value
    const userId = user.value?.id
    if (!userId || !accessToken.value) throw new Error('AUTH_REQUIRED')
    const capturedInput = { ...input }
    return enqueueProfileMutation(async () => {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      if (
        generation !== invalidationGeneration.value
        || sessionGeneration !== authenticatedSessionGeneration.value
        || user.value?.id !== userId
        || !accessToken.value
      ) throw new DOMException('Authenticated profile context changed', 'AbortError')

      const updated = await authApi.updateUser(capturedInput, signal)
      if (
        generation === invalidationGeneration.value
        && sessionGeneration === authenticatedSessionGeneration.value
        && user.value?.id === userId
        && updated.id === userId
        && accessToken.value
      ) user.value = updated
      return updated
    })
  }

  async function syncBrowserTimezone(): Promise<void> {
    const currentUser = user.value
    if (!currentUser || !accessToken.value) return
    const attemptIdentity = {
      generation: authenticatedSessionGeneration.value,
      userId: currentUser.id,
    }
    if (
      timezoneAttempt?.generation === attemptIdentity.generation
      && timezoneAttempt.userId === attemptIdentity.userId
    ) return
    timezoneAttempt = attemptIdentity

    let browserTimezone: string
    try {
      browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone?.trim() ?? ''
      if (!browserTimezone) return
      Intl.DateTimeFormat(undefined, { timeZone: browserTimezone }).format()
    } catch {
      return
    }
    if (browserTimezone === currentUser.timezone) return
    try {
      await updateUser({ timezone: browserTimezone })
    } catch {
      // This is a one-shot convenience per authenticated session; profile editing remains available.
    }
  }

  function enqueueMutation<T>(operation: (signal: AbortSignal) => Promise<T>, controller?: AbortController): Promise<T> {
    const run = (): Promise<T> => runWithTimeout(operation, controller)
    const result = mutationTail ? mutationTail.then(run) : run()
    const settled = result.then(() => undefined, () => undefined)
    mutationTail = settled
    void settled.finally(() => {
      if (mutationTail === settled) mutationTail = null
    })
    return result
  }

  function enqueueProfileMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = profileMutationTail ? profileMutationTail.then(operation) : operation()
    const settled = result.then(() => undefined, () => undefined)
    profileMutationTail = settled
    void settled.finally(() => {
      if (profileMutationTail === settled) profileMutationTail = null
    })
    return result
  }

  function runWithTimeout<T>(operation: (signal: AbortSignal) => Promise<T>, controller = new AbortController()): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => { controller.abort(); reject(new Error('Authentication mutation timed out')) }, mutationTimeoutMs)
      operation(controller.signal).then(resolve, reject).finally(() => clearTimeout(timeout))
    })
  }

  return {
    user,
    accessToken,
    isAuthenticated,
    isBootstrapped,
    refreshEpoch,
    canRefresh,
    login,
    register,
    refresh,
    bootstrap,
    updateUser,
    syncBrowserTimezone,
    logout,
    $reset,
  }
})
