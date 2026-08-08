import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import type { StudySessionDto } from '@hanzi/shared'
import { StudyApiError, studyApi, type AcceptedSessionCleanup } from './study.api'

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}
const deckId = '20000000-0000-4000-8000-000000000001'
const cardId = '30000000-0000-4000-8000-000000000001'
const sessionId = '40000000-0000-4000-8000-000000000001'
const questionToken = 'A'.repeat(43)
const selectedOptionId = '50000000-0000-4000-8000-000000000001'
const retryKey = '60000000-0000-4000-8000-000000000001'

// eslint-disable-next-line no-constant-condition
if (false) {
  // @ts-expect-error COURSE sessions require an explicit null deckId
  studyApi.startSession({ mode: 'COURSE' })
  // @ts-expect-error COURSE sessions cannot target a deck
  studyApi.startSession({ mode: 'COURSE', deckId })
  studyApi.startSession({ mode: 'COURSE', deckId: null })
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

describe('study API', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = user
    auth.accessToken = 'study-token'
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({}))))
  })

  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['startSession', (signal: AbortSignal) => studyApi.startSession({ mode: 'FLASHCARD', deckId }, signal), '/api/v1/study/sessions', { mode: 'FLASHCARD', deckId }, undefined],
    ['completeSession', (signal: AbortSignal) => studyApi.completeSession(sessionId, { completedItems: 7 }, signal), `/api/v1/study/sessions/${sessionId}/complete`, { completedItems: 7 }, undefined],
    ['recordFlashcardAttempt', (signal: AbortSignal) => studyApi.recordFlashcardAttempt({ sessionId, deckId, cardId }, retryKey, signal), '/api/v1/study/attempts', { sessionId, deckId, cardId }, retryKey],
    ['rateCard', (signal: AbortSignal) => studyApi.rateCard(cardId, { sessionId, rating: 'GOOD' }, retryKey, signal), `/api/v1/review/${cardId}/rate`, { sessionId, rating: 'GOOD' }, retryKey],
    ['startQuiz', (signal: AbortSignal) => studyApi.startQuiz({ deckId, sessionId, questionCount: 10 }, retryKey, signal), '/api/v1/study/quiz', { deckId, sessionId, questionCount: 10 }, retryKey],
    ['answerQuiz', (signal: AbortSignal) => studyApi.answerQuiz({ sessionId, questionToken, selectedOptionId }, retryKey, signal), '/api/v1/study/quiz/answer', { sessionId, questionToken, selectedOptionId }, retryKey],
    ['startCourseSession', (signal: AbortSignal) => studyApi.startSession({ mode: 'COURSE', deckId: null }, signal), '/api/v1/study/sessions', { mode: 'COURSE', deckId: null }, undefined],
  ] as const)('sends %s through the authorized JSON boundary with the caller signal', async (_name, call, path, expectedBody, expectedKey) => {
    const controller = new AbortController()

    await call(controller.signal)

    const [url, init] = requestAt()
    const headers = new Headers(init.headers)
    expect(url).toBe(path)
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'include', signal: controller.signal })
    expect(headers.get('authorization')).toBe('Bearer study-token')
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('idempotency-key')).toBe(expectedKey ?? null)
    expect(JSON.parse(String(init.body))).toEqual(expectedBody)
    expect(JSON.parse(String(init.body))).not.toHaveProperty('idempotencyKey')
  })

  it('loads due items through authorizedFetch with exact optional query values and signal', async () => {
    const controller = new AbortController()

    await studyApi.loadDue({ deckId, limit: 25 }, controller.signal)

    const [url, init] = requestAt()
    expect(url).toBe(`/api/v1/review/due?deckId=${deckId}&limit=25`)
    expect(init).toMatchObject({ cache: 'no-store', credentials: 'include', signal: controller.signal })
    expect(init.method).toBeUndefined()
    expect((init.headers as Headers).get('authorization')).toBe('Bearer study-token')
  })

  it('reuses the exact caller idempotency key on retries instead of generating one internally', async () => {
    await studyApi.rateCard(cardId, { sessionId, rating: 'EASY' }, retryKey)
    await studyApi.rateCard(cardId, { sessionId, rating: 'EASY' }, retryKey)

    expect(vi.mocked(fetch).mock.calls.map(([, init]) => new Headers(init?.headers).get('idempotency-key'))).toEqual([
      retryKey,
      retryKey,
    ])
  })

  it('uses the existing refresh path and retries once with the renewed bearer token', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'renewed-study-token', user }))
      .mockResolvedValueOnce(jsonResponse({ serverNow: '2026-08-05T17:30:00.000Z', items: [] }))

    await expect(studyApi.loadDue({ limit: 10 })).resolves.toEqual({
      serverNow: '2026-08-05T17:30:00.000Z',
      items: [],
    })

    expect(requestAt(0)[0]).toBe('/api/v1/review/due?limit=10')
    expect(requestAt(1)[0]).toBe('/api/v1/auth/refresh')
    expect((requestAt(2)[1].headers as Headers).get('authorization')).toBe('Bearer renewed-study-token')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('exposes the exact JSON error envelope including idempotency conflicts', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      error: {
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'Khóa idempotency đã được dùng cho một yêu cầu khác.',
        details: null,
        requestId: '70000000-0000-4000-8000-000000000001',
      },
    }, 409))

    const error = await studyApi.startQuiz({ deckId, sessionId, questionCount: 9 }, retryKey).catch((cause) => cause)

    expect(error).toBeInstanceOf(StudyApiError)
    expect(error).toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'Khóa idempotency đã được dùng cho một yêu cầu khác.',
      details: null,
      requestId: '70000000-0000-4000-8000-000000000001',
    })
  })

  it('maps a non-JSON error and a network failure without exposing response internals', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('proxy failed', { status: 502 }))
      .mockRejectedValueOnce(new Error('socket and secret details'))

    await expect(studyApi.startSession({ mode: 'REVIEW', deckId: null })).rejects.toMatchObject({
      status: 502,
      code: 'REQUEST_FAILED',
    })
    await expect(studyApi.startSession({ mode: 'REVIEW', deckId: null })).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Không thể kết nối đến máy chủ. Vui lòng thử lại.',
    })
  })

  it('preserves an abort reason rather than converting it to a network error', async () => {
    const controller = new AbortController()
    const reason = new DOMException('Route changed', 'AbortError')
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    }))

    const request = studyApi.loadDue({}, controller.signal)
    controller.abort(reason)

    await expect(request).rejects.toBe(reason)
  })

  it('uses the same authorized path for best-effort keepalive completion without putting credentials in the URL or body', async () => {
    await studyApi.completeSession(sessionId, { completedItems: 11 }, undefined, { keepalive: true })

    const [url, init] = requestAt()
    expect(url).toBe(`/api/v1/study/sessions/${sessionId}/complete`)
    expect(String(url)).not.toContain('study-token')
    expect(init.keepalive).toBe(true)
    expect(JSON.parse(String(init.body))).toEqual({ completedItems: 11 })
    expect(String(init.body)).not.toContain('study-token')
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer study-token')
    expect(init.headers).not.toHaveProperty('cookie')
  })

  it('offers one captured-authority cleanup for an accepted start without refresh or a newer token', async () => {
    let resolveStart!: (response: Response) => void
    let resolveCleanup!: (response: Response) => void
    const pendingStart = new Promise<Response>((resolve) => { resolveStart = resolve })
    const pendingCleanup = new Promise<Response>((resolve) => { resolveCleanup = resolve })
    vi.mocked(fetch)
      .mockImplementationOnce(() => pendingStart)
      .mockImplementationOnce(() => pendingCleanup)
    const auth = useAuthStore()
    let cleanup: AcceptedSessionCleanup | null = null
    const accepted: StudySessionDto = {
      id: sessionId,
      userId: user.id,
      deckId,
      mode: 'FLASHCARD',
      startedAt: '2026-08-05T17:30:00.000Z',
      endedAt: null,
      durationSeconds: null,
      completedItems: 3,
    }

    const starting = studyApi.startSession(
      { mode: 'FLASHCARD', deckId },
      undefined,
      (_session: StudySessionDto, completeAccepted: AcceptedSessionCleanup) => {
        cleanup = completeAccepted
      },
    )
    expect(new Headers(requestAt(0)[1].headers).get('authorization')).toBe('Bearer study-token')
    auth.accessToken = 'new-user-token'
    resolveStart(jsonResponse(accepted, 201))
    await expect(starting).resolves.toEqual(accepted)

    expect(cleanup).not.toBeNull()
    expect(cleanup!.isReleased()).toBe(false)
    cleanup!.complete(3)
    expect(cleanup!.isReleased()).toBe(true)
    cleanup!.complete(99)

    expect(fetch).toHaveBeenCalledTimes(2)
    const [url, init] = requestAt(1)
    expect(url).toBe(`/api/v1/study/sessions/${sessionId}/complete`)
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'omit', keepalive: true })
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer study-token')
    expect(JSON.parse(String(init.body))).toEqual({ completedItems: 3 })
    resolveCleanup(new Response(null, { status: 401 }))
    await Promise.resolve()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input) === '/api/v1/auth/refresh')).toBe(false)
  })

  it('releases captured cleanup credentials without dispatch and makes later completion a no-op', async () => {
    const accepted: StudySessionDto = {
      id: sessionId,
      userId: user.id,
      deckId,
      mode: 'REVIEW',
      startedAt: '2026-08-05T17:30:00.000Z',
      endedAt: null,
      durationSeconds: null,
      completedItems: 0,
    }
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(accepted, 201))
    let cleanup: AcceptedSessionCleanup | null = null

    await studyApi.startSession(
      { mode: 'REVIEW', deckId },
      undefined,
      (_session, acceptedCleanup) => { cleanup = acceptedCleanup },
    )
    expect(cleanup!.isReleased()).toBe(false)

    cleanup!.release()
    expect(cleanup!.isReleased()).toBe(true)
    cleanup!.complete(7)

    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
