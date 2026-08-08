import type { ApiErrorEnvelope } from '@hanzi/shared'
import {
  AuthApiError,
  type AuthResponse,
  type AuthUser,
  type LoginInput,
  type RegisterInput,
  type UpdateUserInput,
} from './auth.types'

export type RefreshingSession = {
  accessToken: string | null
  refresh: () => Promise<boolean>
  refreshEpoch: number
  canRefresh: (epoch: number) => boolean
  assertAuthorization?: () => void
}

const authEndpoint = '/api/v1/auth'

async function readError(response: Response): Promise<AuthApiError> {
  const fallback = new AuthApiError(response.status, 'REQUEST_FAILED', 'Request failed')
  try {
    const body = await response.json() as ApiErrorEnvelope
    return new AuthApiError(response.status, body.error.code, body.error.message, body.error.details)
  } catch {
    return fallback
  }
}

async function authRequest<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${authEndpoint}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    })
  } catch {
    throw new AuthApiError(0, 'NETWORK_ERROR', 'Network request failed')
  }
  if (!response.ok) throw await readError(response)
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

async function updateUserRequest(
  input: UpdateUserInput,
  signal?: AbortSignal,
  boundSession?: RefreshingSession,
): Promise<AuthUser> {
  const { useAuthStore } = await import('./auth.store')
  let response: Response
  try {
    response = await authorizedFetch('/api/v1/users/me', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    }, boundSession ?? useAuthStore())
  } catch (cause) {
    if (signal?.aborted) throw signal.reason ?? cause
    throw new AuthApiError(0, 'NETWORK_ERROR', 'Network request failed')
  }
  if (!response.ok) throw await readError(response)
  return response.json() as Promise<AuthUser>
}

export const authApi = {
  login(input: LoginInput, signal?: AbortSignal): Promise<AuthResponse> { return authRequest<AuthResponse>('/login', input, signal) },
  register(input: RegisterInput, signal?: AbortSignal): Promise<AuthResponse> { return authRequest<AuthResponse>('/register', input, signal) },
  refresh(signal?: AbortSignal): Promise<AuthResponse> { return authRequest<AuthResponse>('/refresh', undefined, signal) },
  async logout(signal?: AbortSignal): Promise<void> { await authRequest<void>('/logout', undefined, signal) },
  updateUser(input: UpdateUserInput, signal?: AbortSignal, session?: RefreshingSession): Promise<AuthUser> {
    return updateUserRequest(input, signal, session)
  },
}

export async function authorizedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  session: RefreshingSession,
  onAuthorization?: (accessToken: string | null) => void,
): Promise<Response> {
  const requestEpoch = session.refreshEpoch
  const send = async (): Promise<Response> => {
    throwIfAborted(init.signal)
    session.assertAuthorization?.()
    const headers = new Headers(init.headers)
    headers.delete('Authorization')
    const accessToken = session.accessToken
    if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
    onAuthorization?.(accessToken)
    return fetch(input, { ...init, headers, credentials: 'include' })
  }

  const firstResponse = await send()
  throwIfAborted(init.signal)
  session.assertAuthorization?.()
  if (firstResponse.status !== 401) return firstResponse
  if (!session.canRefresh(requestEpoch)) return firstResponse
  const refreshed = await waitForRefresh(session.refresh(), init.signal)
  throwIfAborted(init.signal)
  return refreshed ? send() : firstResponse
}

function throwIfAborted(signal: AbortSignal | null | undefined): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
}

function waitForRefresh(refresh: Promise<boolean>, signal: AbortSignal | null | undefined): Promise<boolean> {
  if (!signal) return refresh
  throwIfAborted(signal)
  return new Promise<boolean>((resolve, reject) => {
    const aborted = (): void => { reject(signal.reason ?? new DOMException('Aborted', 'AbortError')) }
    signal.addEventListener('abort', aborted, { once: true })
    refresh.then(
      (value) => { signal.removeEventListener('abort', aborted); resolve(value) },
      (cause) => { signal.removeEventListener('abort', aborted); reject(cause) },
    )
  })
}
