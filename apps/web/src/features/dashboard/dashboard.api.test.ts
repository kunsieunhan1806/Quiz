import type { DashboardStats } from '@hanzi/shared'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { dashboardApi } from './dashboard.api'

const stats: DashboardStats = {
  asOf: '2026-08-06T05:00:00.000Z',
  dueCount: 4,
  currentStreak: 7,
  studiedMinutesLastSevenDays: 91,
  attemptsLastSevenDays: 47,
  accuracyPercent: 83,
  sevenDaySeries: [
    { date: '2026-07-31', studiedMinutes: 1, attempts: 2 },
    { date: '2026-08-01', studiedMinutes: 2, attempts: 3 },
    { date: '2026-08-02', studiedMinutes: 3, attempts: 4 },
    { date: '2026-08-03', studiedMinutes: 4, attempts: 5 },
    { date: '2026-08-04', studiedMinutes: 5, attempts: 6 },
    { date: '2026-08-05', studiedMinutes: 6, attempts: 7 },
    { date: '2026-08-06', studiedMinutes: 7, attempts: 8 },
  ],
  recentDecks: [],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('dashboard API', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = {
      id: '10000000-0000-4000-8000-000000000001',
      email: 'mai@example.com',
      displayName: 'Mai',
      timezone: 'Asia/Bangkok',
    }
    auth.accessToken = 'dashboard-token'
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('loads the exact server stats through authorizedFetch and forwards abort state', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(stats))
    const controller = new AbortController()

    await expect(dashboardApi.loadStats(controller.signal)).resolves.toEqual(stats)

    expect(fetch).toHaveBeenCalledWith('/api/v1/users/me/stats', expect.objectContaining({
      credentials: 'include',
      signal: controller.signal,
    }))
    const headers = new Headers(vi.mocked(fetch).mock.calls[0]?.[1]?.headers)
    expect(headers.get('authorization')).toBe('Bearer dashboard-token')
  })

  it('surfaces the safe server error envelope for a retryable load', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        details: null,
        requestId: '20000000-0000-4000-8000-000000000002',
      },
    }, 500))

    await expect(dashboardApi.loadStats()).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      requestId: '20000000-0000-4000-8000-000000000002',
    })
  })
})
