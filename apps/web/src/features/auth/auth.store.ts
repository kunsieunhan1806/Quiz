import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { authApi } from './auth.api'
import type { AuthResponse, AuthUser, LoginInput, RegisterInput } from './auth.types'

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null)
  const accessToken = ref<string | null>(null)
  const isAuthenticated = computed(() => Boolean(user.value && accessToken.value))
  const isBootstrapped = ref(false)
  let refreshPromise: Promise<boolean> | null = null

  function applySession(session: AuthResponse): void {
    user.value = session.user
    accessToken.value = session.accessToken
  }

  function clearSession(): void {
    user.value = null
    accessToken.value = null
  }

  async function login(input: LoginInput): Promise<void> { applySession(await authApi.login(input)) }
  async function register(input: RegisterInput): Promise<void> { applySession(await authApi.register(input)) }

  async function refresh(): Promise<boolean> {
    if (!refreshPromise) {
      refreshPromise = authApi.refresh()
        .then((session) => { applySession(session); return true })
        .catch(() => { clearSession(); return false })
        .finally(() => { refreshPromise = null })
    }
    return refreshPromise
  }

  async function bootstrap(): Promise<void> {
    if (isBootstrapped.value) return
    await refresh()
    isBootstrapped.value = true
  }

  async function logout(): Promise<void> {
    try { await authApi.logout() } finally { clearSession(); isBootstrapped.value = true }
  }

  function $reset(): void {
    clearSession()
    isBootstrapped.value = false
    refreshPromise = null
  }

  return { user, accessToken, isAuthenticated, isBootstrapped, login, register, refresh, bootstrap, logout, $reset }
})
