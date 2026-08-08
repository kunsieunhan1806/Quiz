import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authApi } from './auth.api'
import { useAuthStore } from './auth.store'

const currentUser = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Bangkok',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('auth profile API', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = currentUser
    auth.accessToken = 'profile-token'
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('PATCHes the landed users/me endpoint through the authorized refresh path', async () => {
    const updated = { ...currentUser, displayName: 'Mai Anh', timezone: 'Asia/Tokyo' }
    vi.mocked(fetch).mockResolvedValueOnce(json(updated))
    const controller = new AbortController()

    await expect(authApi.updateUser({
      displayName: 'Mai Anh',
      timezone: 'Asia/Tokyo',
    }, controller.signal)).resolves.toEqual(updated)

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith('/api/v1/users/me', expect.objectContaining({
      method: 'PATCH',
      credentials: 'include',
      signal: controller.signal,
      body: JSON.stringify({ displayName: 'Mai Anh', timezone: 'Asia/Tokyo' }),
    }))
    const headers = new Headers(vi.mocked(fetch).mock.calls[0]?.[1]?.headers)
    expect(headers.get('authorization')).toBe('Bearer profile-token')
    expect(headers.get('content-type')).toBe('application/json')
  })

  it('preserves the common API error code for profile validation failures', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Request validation failed',
        details: [{ field: 'timezone' }],
        requestId: '20000000-0000-4000-8000-000000000001',
      },
    }, 400))

    await expect(authApi.updateUser({ timezone: 'Mars/Olympus' })).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_FAILED',
      details: [{ field: 'timezone' }],
    })
  })
})
