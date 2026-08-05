import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { authApi } from './auth.api'
import type { AuthResponse, AuthUser, LoginInput, RegisterInput } from './auth.types'

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null)
  const accessToken = ref<string | null>(null)
  const isAuthenticated = computed(() => Boolean(user.value && accessToken.value))
  const isBootstrapped = ref(false)
  const refreshEpoch = ref(0)
  const invalidationGeneration = ref(0)
  const refreshAllowed = ref(true)
  let refreshPromise: Promise<boolean> | null = null
  let refreshController: AbortController | null = null
  let mutationTail: Promise<void> | null = null
  const mutationTimeoutMs = 10_000

  function applySession(session: AuthResponse): void {
    user.value = session.user
    accessToken.value = session.accessToken
  }

  function clearSession(): void {
    user.value = null
    accessToken.value = null
  }

  function establishSession(session: AuthResponse): void {
    refreshEpoch.value += 1
    refreshAllowed.value = true
    refreshController?.abort()
    refreshController = null
    refreshPromise = null
    applySession(session)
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

  function runWithTimeout<T>(operation: (signal: AbortSignal) => Promise<T>, controller = new AbortController()): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => { controller.abort(); reject(new Error('Authentication mutation timed out')) }, mutationTimeoutMs)
      operation(controller.signal).then(resolve, reject).finally(() => clearTimeout(timeout))
    })
  }

  return { user, accessToken, isAuthenticated, isBootstrapped, refreshEpoch, canRefresh, login, register, refresh, bootstrap, logout, $reset }
})
