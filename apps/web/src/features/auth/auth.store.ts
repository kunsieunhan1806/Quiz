import { computed, readonly, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { authApi, type RefreshingSession } from './auth.api'
import type { AuthResponse, AuthUser, LoginInput, RegisterInput, UpdateUserInput } from './auth.types'

type ProfileSessionIdentity = Readonly<{
  invalidationGeneration: number
  sessionGeneration: number
  userId: string
}>

type ProfileMutationJob = {
  invalidate: (reason: unknown) => void
}

type ProfileMutationQueue = {
  readonly identity: ProfileSessionIdentity
  invalidated: boolean
  jobs: Set<ProfileMutationJob>
  tail: Promise<void> | null
}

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
  let profileMutationQueue: ProfileMutationQueue | null = null
  let timezoneAttempt: { generation: number; userId: string } | null = null
  const mutationTimeoutMs = 10_000

  function applySession(session: AuthResponse, beginsAuthenticatedSession = false): void {
    const changedUser = user.value?.id !== session.user.id
    const wasAuthenticated = Boolean(user.value && accessToken.value)
    const beginsNewIdentity = beginsAuthenticatedSession || changedUser || !wasAuthenticated
    if (beginsNewIdentity) {
      invalidateProfileMutationQueue()
      timezoneAttempt = null
    }
    accessToken.value = session.accessToken
    user.value = session.user
    if (beginsNewIdentity) authenticatedSessionGeneration.value += 1
  }

  function clearSession(): void {
    invalidateProfileMutationQueue()
    const hadSession = Boolean(user.value || accessToken.value)
    timezoneAttempt = null
    accessToken.value = null
    user.value = null
    if (hadSession) authenticatedSessionGeneration.value += 1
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

  function currentProfileIdentity(): ProfileSessionIdentity | null {
    const userId = user.value?.id
    if (!userId || !accessToken.value) return null
    return Object.freeze({
      invalidationGeneration: invalidationGeneration.value,
      sessionGeneration: authenticatedSessionGeneration.value,
      userId,
    })
  }

  function profileIdentityMatches(left: ProfileSessionIdentity, right: ProfileSessionIdentity): boolean {
    return left.invalidationGeneration === right.invalidationGeneration
      && left.sessionGeneration === right.sessionGeneration
      && left.userId === right.userId
  }

  function isProfileIdentityCurrent(identity: ProfileSessionIdentity): boolean {
    return identity.invalidationGeneration === invalidationGeneration.value
      && identity.sessionGeneration === authenticatedSessionGeneration.value
      && identity.userId === user.value?.id
      && Boolean(accessToken.value)
  }

  function profileContextChanged(): DOMException {
    return new DOMException('Authenticated profile context changed', 'AbortError')
  }

  function assertProfileIdentity(identity: ProfileSessionIdentity, signal?: AbortSignal): void {
    if (signal?.aborted) throw signal.reason ?? profileContextChanged()
    if (!isProfileIdentityCurrent(identity)) throw profileContextChanged()
  }

  function invalidateProfileMutationQueue(reason: unknown = profileContextChanged()): void {
    const queue = profileMutationQueue
    if (!queue) return
    profileMutationQueue = null
    queue.invalidated = true
    queue.tail = null
    const jobs = [...queue.jobs]
    queue.jobs.clear()
    for (const job of jobs) job.invalidate(reason)
  }

  function profileQueueFor(identity: ProfileSessionIdentity): ProfileMutationQueue {
    if (
      profileMutationQueue
      && !profileMutationQueue.invalidated
      && profileIdentityMatches(profileMutationQueue.identity, identity)
    ) return profileMutationQueue

    invalidateProfileMutationQueue()
    const queue: ProfileMutationQueue = {
      identity,
      invalidated: false,
      jobs: new Set(),
      tail: null,
    }
    profileMutationQueue = queue
    return queue
  }

  function bindProfileAuthorization(
    identity: ProfileSessionIdentity,
    controller: AbortController,
  ): { session: RefreshingSession; release: (reason?: unknown) => void } {
    let expectedIdentity: ProfileSessionIdentity | null = identity
    let capturedAccessToken: string | null = accessToken.value
    let activeController: AbortController | null = controller
    let unavailableReason: unknown = profileContextChanged()

    const assertAuthorization = (): void => {
      if (!expectedIdentity || !activeController) throw unavailableReason
      assertProfileIdentity(expectedIdentity, activeController.signal)
    }

    const session: RefreshingSession = {
      get accessToken(): string | null {
        assertAuthorization()
        capturedAccessToken = accessToken.value
        if (!capturedAccessToken) throw unavailableReason
        return capturedAccessToken
      },
      async refresh(): Promise<boolean> {
        assertAuthorization()
        const refreshed = await refresh()
        assertAuthorization()
        return refreshed
      },
      get refreshEpoch(): number {
        assertAuthorization()
        return refreshEpoch.value
      },
      canRefresh(epoch: number): boolean {
        if (!expectedIdentity || !activeController || activeController.signal.aborted) return false
        return isProfileIdentityCurrent(expectedIdentity) && canRefresh(epoch)
      },
      assertAuthorization,
    }

    return {
      session,
      release(reason: unknown = profileContextChanged()): void {
        unavailableReason = reason
        capturedAccessToken = null
        expectedIdentity = null
        activeController = null
      },
    }
  }

  function enqueueProfileMutation(
    queue: ProfileMutationQueue,
    input: UpdateUserInput,
    callerSignal?: AbortSignal,
  ): Promise<AuthUser> {
    let controller: AbortController | null = new AbortController()
    let authorization: ReturnType<typeof bindProfileAuthorization> | null = null
    let invalidated = false
    let invalidationReason: unknown = profileContextChanged()
    let resolveInvalidation: ((reason: unknown) => void) | null = null
    const invalidation = new Promise<unknown>((resolve) => { resolveInvalidation = resolve })
    const abortFromCaller = (): void => {
      controller?.abort(callerSignal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    if (callerSignal?.aborted) abortFromCaller()
    else callerSignal?.addEventListener('abort', abortFromCaller, { once: true })

    const job: ProfileMutationJob = {
      invalidate(reason): void {
        if (invalidated) return
        invalidated = true
        invalidationReason = reason
        controller?.abort(reason)
        authorization?.release(reason)
        authorization = null
        controller = null
        resolveInvalidation?.(reason)
        resolveInvalidation = null
      },
    }
    queue.jobs.add(job)

    const run = async (): Promise<AuthUser> => {
      if (invalidated || queue.invalidated) throw invalidationReason
      const requestController = controller
      if (!requestController) throw invalidationReason
      assertProfileIdentity(queue.identity, requestController.signal)
      authorization = bindProfileAuthorization(queue.identity, requestController)
      const operation = authApi.updateUser(input, requestController.signal, authorization.session)
        .then((updated) => {
          assertProfileIdentity(queue.identity, requestController.signal)
          if (updated.id === queue.identity.userId) user.value = updated
          return updated
        })
      return Promise.race([
        operation,
        invalidation.then((reason) => Promise.reject(reason)),
      ])
    }

    const result = queue.tail ? queue.tail.then(run) : run()
    const settled = result.then(() => undefined, () => undefined)
    queue.tail = settled
    void settled.then(() => {
      callerSignal?.removeEventListener('abort', abortFromCaller)
      authorization?.release(invalidationReason)
      authorization = null
      controller = null
      resolveInvalidation?.(invalidationReason)
      resolveInvalidation = null
      queue.jobs.delete(job)
      if (queue.tail === settled) queue.tail = null
    })
    return result
  }

  function updateUser(input: UpdateUserInput, signal?: AbortSignal): Promise<AuthUser> {
    const identity = currentProfileIdentity()
    if (!identity) return Promise.reject(new Error('AUTH_REQUIRED'))
    const capturedInput = { ...input }
    return enqueueProfileMutation(profileQueueFor(identity), capturedInput, signal)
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

  function runWithTimeout<T>(operation: (signal: AbortSignal) => Promise<T>, controller = new AbortController()): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => { controller.abort(); reject(new Error('Authentication mutation timed out')) }, mutationTimeoutMs)
      operation(controller.signal).then(resolve, reject).finally(() => clearTimeout(timeout))
    })
  }

  watch(
    () => user.value && accessToken.value ? user.value.id : null,
    (identity, previousIdentity) => {
      if (identity !== previousIdentity) invalidateProfileMutationQueue()
    },
    { flush: 'sync' },
  )

  return {
    user,
    accessToken,
    isAuthenticated,
    isBootstrapped,
    authenticatedSessionGeneration: readonly(authenticatedSessionGeneration),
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
