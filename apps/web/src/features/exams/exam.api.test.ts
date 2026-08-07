import type { ExamAttemptResponse, ExamResultResponse } from '@hanzi/shared'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { ExamApiError, examApi } from './exam.api'

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}
const attemptId = '20000000-0000-4000-8000-000000000001'
const optionId = '30000000-0000-4000-8000-000000000001'
const retryKey = '40000000-0000-4000-8000-000000000001'
const now = '2026-08-07T00:00:00.000Z'

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

function callAt(index: number): [RequestInfo | URL, RequestInit] {
  const call = vi.mocked(fetch).mock.calls[index]
  if (!call) throw new Error(`Missing fetch call ${index}`)
  return [call[0], call[1] ?? {}]
}

describe('exam API', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = user
    auth.accessToken = 'exam-memory-token'
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(response({ serverNow: now }))))
  })

  afterEach(() => vi.unstubAllGlobals())

  it('sends every lifecycle call through the exact authorized no-store boundary', async () => {
    const controller = new AbortController()

    await examApi.start({ hskLevel: 'HSK1', questionCount: 10 }, retryKey, controller.signal)
    await examApi.resume(attemptId, controller.signal)
    await examApi.saveAnswer(attemptId, 3, { selectedOptionId: optionId, revision: 7 }, retryKey, controller.signal)
    await examApi.play(attemptId, 3, retryKey, controller.signal)
    await examApi.submit(attemptId, retryKey, controller.signal)
    await examApi.result(attemptId, controller.signal)

    const expected = [
      ['/api/v1/exams', 'POST', { hskLevel: 'HSK1', questionCount: 10 }, retryKey],
      [`/api/v1/exams/${attemptId}`, undefined, undefined, null],
      [`/api/v1/exams/${attemptId}/answers/3`, 'PUT', { selectedOptionId: optionId, revision: 7 }, retryKey],
      [`/api/v1/exams/${attemptId}/questions/3/play`, 'POST', {}, retryKey],
      [`/api/v1/exams/${attemptId}/submit`, 'POST', {}, retryKey],
      [`/api/v1/exams/${attemptId}/result`, undefined, undefined, null],
    ] as const
    expect(fetch).toHaveBeenCalledTimes(expected.length)
    for (const [index, [path, method, body, key]] of expected.entries()) {
      const [url, init] = callAt(index)
      const headers = new Headers(init.headers)
      expect(url).toBe(path)
      expect(init).toMatchObject({ credentials: 'include', signal: controller.signal, cache: 'no-store' })
      expect(init.method).toBe(method)
      expect(headers.get('authorization')).toBe('Bearer exam-memory-token')
      expect(headers.get('idempotency-key')).toBe(key)
      expect(headers.get('content-type')).toBe(body === undefined ? null : 'application/json')
      expect(init.body === undefined ? undefined : JSON.parse(String(init.body))).toEqual(body)
      expect(String(url)).not.toContain('exam-memory-token')
      expect(String(init.body)).not.toContain('exam-memory-token')
    }
    expect(localStorage.length).toBe(0)
  })

  it('reuses the caller key exactly and never moves it into JSON', async () => {
    await examApi.play(attemptId, 0, retryKey)
    await examApi.play(attemptId, 0, retryKey)

    expect([0, 1].map((index) => new Headers(callAt(index)[1].headers).get('idempotency-key'))).toEqual([
      retryKey,
      retryKey,
    ])
    expect([0, 1].map((index) => JSON.parse(String(callAt(index)[1].body)))).toEqual([{}, {}])
  })

  it('uses authorizedFetch refresh once and returns the renewed response', async () => {
    const attempt = { attemptId, serverNow: now } as ExamAttemptResponse
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(response({ accessToken: 'renewed-exam-token', user }))
      .mockResolvedValueOnce(response(attempt))

    await expect(examApi.resume(attemptId)).resolves.toEqual(attempt)

    expect(callAt(0)[0]).toBe(`/api/v1/exams/${attemptId}`)
    expect(callAt(1)[0]).toBe('/api/v1/auth/refresh')
    expect(new Headers(callAt(2)[1].headers).get('authorization')).toBe('Bearer renewed-exam-token')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('preserves the safe API error envelope and sanitizes non-JSON and network failures', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({
        error: {
          code: 'EXAM_ANSWER_STALE',
          message: 'Answer revision is stale',
          details: { revision: 8 },
          requestId: '50000000-0000-4000-8000-000000000001',
        },
      }, 409))
      .mockResolvedValueOnce(new Response('proxy secret', { status: 503 }))
      .mockRejectedValueOnce(new Error('socket secret'))

    await expect(examApi.saveAnswer(
      attemptId, 0, { selectedOptionId: optionId, revision: 7 }, retryKey,
    )).rejects.toEqual(new ExamApiError(
      409,
      'EXAM_ANSWER_STALE',
      'Answer revision is stale',
      { revision: 8 },
      '50000000-0000-4000-8000-000000000001',
    ))
    await expect(examApi.submit(attemptId, retryKey)).rejects.toMatchObject({
      status: 503,
      code: 'REQUEST_FAILED',
      message: 'Không thể hoàn tất yêu cầu. Vui lòng thử lại.',
    })
    await expect(examApi.result(attemptId)).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Không thể kết nối đến máy chủ. Vui lòng thử lại.',
    })
  })

  it('preserves abort identity instead of converting cancellation to a network error', async () => {
    const controller = new AbortController()
    const reason = new DOMException('Route changed', 'AbortError')
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    }))

    const pending = examApi.result(attemptId, controller.signal)
    controller.abort(reason)

    await expect(pending).rejects.toBe(reason)
  })

  it('returns a finalized result without adding client-only unsynced metadata', async () => {
    const result = { attemptId, status: 'SUBMITTED', serverNow: now } as ExamResultResponse
    vi.mocked(fetch).mockResolvedValueOnce(response(result))

    await expect(examApi.submit(attemptId, retryKey)).resolves.toEqual(result)
    expect(JSON.parse(String(callAt(0)[1].body))).toEqual({})
    expect(result).not.toHaveProperty('unsyncedCount')
  })
})
