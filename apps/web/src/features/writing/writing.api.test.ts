import type { RecordWritingAttemptInput, StudyAttemptResult } from '@hanzi/shared'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { StudyApiError } from '../study/study.api'

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}
const input: RecordWritingAttemptInput = {
  sessionId: '20000000-0000-4000-8000-000000000001',
  deckId: '30000000-0000-4000-8000-000000000001',
  cardId: '40000000-0000-4000-8000-000000000001',
  character: '\u4F60',
  strokeCount: 7,
  mistakes: 2,
  hints: 1,
  completed: true,
}
const retryKey = '50000000-0000-4000-8000-000000000001'
const result: StudyAttemptResult = {
  attemptId: '60000000-0000-4000-8000-000000000001',
  answeredAt: '2026-08-07T03:04:05.006Z',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function requestAt(index = 0): [RequestInfo | URL, RequestInit] {
  const call = vi.mocked(fetch).mock.calls[index]
  if (!call) throw new Error(`Missing fetch call ${index}`)
  return [call[0], call[1] ?? {}]
}

async function api() {
  return (await import('./writing.api')).writingApi
}

describe('writing API', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = user
    auth.accessToken = 'writing-token'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(result)))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('posts the exact body, caller key, and signal through the authorized boundary', async () => {
    const controller = new AbortController()

    await expect((await api()).recordAttempt(input, retryKey.toUpperCase(), controller.signal)).resolves.toEqual(result)

    const [url, init] = requestAt()
    const headers = new Headers(init.headers)
    expect(url).toBe('/api/v1/writing/attempts')
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
    })
    expect(headers.get('authorization')).toBe('Bearer writing-token')
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('idempotency-key')).toBe(retryKey)
    expect(JSON.parse(String(init.body))).toEqual(input)
    expect(JSON.parse(String(init.body))).not.toHaveProperty('idempotencyKey')
  })

  it('retries one unauthorized attempt with the same key and body after token refresh', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'renewed-writing-token', user }))
      .mockResolvedValueOnce(jsonResponse(result))

    await expect((await api()).recordAttempt(input, retryKey)).resolves.toEqual(result)

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(requestAt(0)[0]).toBe('/api/v1/writing/attempts')
    expect(requestAt(1)[0]).toBe('/api/v1/auth/refresh')
    expect(requestAt(2)[0]).toBe('/api/v1/writing/attempts')
    expect(new Headers(requestAt(0)[1].headers).get('authorization')).toBe('Bearer writing-token')
    expect(new Headers(requestAt(2)[1].headers).get('authorization')).toBe('Bearer renewed-writing-token')
    expect(new Headers(requestAt(0)[1].headers).get('idempotency-key')).toBe(retryKey)
    expect(new Headers(requestAt(2)[1].headers).get('idempotency-key')).toBe(retryKey)
    expect(requestAt(2)[1].body).toBe(requestAt(0)[1].body)
  })

  it('maps the exact safe server error envelope without exposing authorization state', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      error: {
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'Khóa yêu cầu đã được dùng.',
        details: null,
        requestId: '70000000-0000-4000-8000-000000000001',
      },
    }, 409))

    const error = await (await api()).recordAttempt(input, retryKey).catch((cause) => cause)

    expect(error).toBeInstanceOf(StudyApiError)
    expect(error).toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'Khóa yêu cầu đã được dùng.',
      details: null,
      requestId: '70000000-0000-4000-8000-000000000001',
    })
    expect(JSON.stringify(error)).not.toContain('writing-token')
  })

  it('maps non-JSON and network failures without retaining bearer or transport details', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('proxy private details', { status: 502 }))
      .mockRejectedValueOnce(new Error('socket Bearer writing-token private details'))

    const proxyError = await (await api()).recordAttempt(input, retryKey).catch((cause) => cause)
    const networkError = await (await api()).recordAttempt(input, retryKey).catch((cause) => cause)

    expect(proxyError).toMatchObject({ status: 502, code: 'REQUEST_FAILED' })
    expect(networkError).toMatchObject({ status: 0, code: 'NETWORK_ERROR' })
    for (const error of [proxyError, networkError]) {
      expect(String(error)).not.toMatch(/Bearer|writing-token|socket|proxy private/i)
      expect(JSON.stringify(error)).not.toMatch(/Bearer|writing-token|socket|proxy private/i)
    }
  })

  it('preserves the caller abort reason instead of converting it to a network error', async () => {
    const controller = new AbortController()
    const reason = new DOMException('Writing page changed', 'AbortError')
    vi.mocked(fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    }))

    const request = (await api()).recordAttempt(input, retryKey, controller.signal)
    controller.abort(reason)

    await expect(request).rejects.toBe(reason)
  })
})
