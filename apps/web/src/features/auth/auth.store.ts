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
  const refreshAllowed = ref(true)
  let refreshPromise: Promise<boolean> | null = null
  let refreshController: AbortController | null = null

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

  async function login(input: LoginInput): Promise<void> { establishSession(await authApi.login(input)) }
  async function register(input: RegisterInput): Promise<void> { establishSession(await authApi.register(input)) }

  async function refresh(): Promise<boolean> {
    if (!refreshAllowed.value) return false
    if (!refreshPromise) {
      const versionAtStart = refreshEpoch.value
      const controller = new AbortController()
      const pendingRefresh = authApi.refresh(controller.signal)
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
    refreshEpoch.value += 1
    refreshAllowed.value = false
    clearSession()
    isBootstrapped.value = true
    refreshController?.abort()
    refreshController = null
    refreshPromise = null
    void authApi.logout().catch(() => undefined)
    return Promise.resolve()
  }

  function $reset(): void {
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

  return { user, accessToken, isAuthenticated, isBootstrapped, refreshEpoch, canRefresh, login, register, refresh, bootstrap, logout, $reset }
})
