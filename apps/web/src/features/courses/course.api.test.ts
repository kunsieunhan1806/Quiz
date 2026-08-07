import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { CourseApiError, courseApi } from './course.api'

const user = { id: '10000000-0000-4000-8000-000000000001', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' }
const operationKey = '60000000-0000-4000-8000-000000000001'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('course API', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const auth = useAuthStore(); auth.user = user; auth.accessToken = 'course-token'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({})))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('saves a step through the authenticated no-store boundary with a lowercase idempotency key', async () => {
    const signal = new AbortController().signal

    await courseApi.saveStep('hsk1', 'lesson-1', 'step-1', { expectedRevision: 2, completed: true, state: { tab: 'vocab' } }, operationKey.toUpperCase(), signal)

    const [url, init] = vi.mocked(fetch).mock.calls[0]!
    expect(url).toBe('/api/v1/courses/hsk1/lessons/lesson-1/steps/step-1/progress')
    expect(init).toMatchObject({ method: 'PUT', cache: 'no-store', credentials: 'include', signal })
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer course-token')
    expect(new Headers(init?.headers).get('idempotency-key')).toBe(operationKey)
    expect(JSON.parse(String(init?.body))).toEqual({ expectedRevision: 2, completed: true, state: { tab: 'vocab' } })
  })

  it('does not expose backend error text or request metadata to the user', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ error: { code: 'COURSE_PROGRESS_STALE', message: 'internal /tmp/token', details: { token: 'secret' }, requestId: 'request-id' } }, 409))

    const error = await courseApi.catalog().catch((cause) => cause)

    expect(error).toBeInstanceOf(CourseApiError)
    expect(error).toMatchObject({ status: 409, code: 'COURSE_PROGRESS_STALE', message: 'Tiến độ bài học đã thay đổi. Hãy tải lại trước khi lưu.' })
    expect(error.message).not.toContain('internal')
    expect(error.message).not.toContain('token')
  })
})
