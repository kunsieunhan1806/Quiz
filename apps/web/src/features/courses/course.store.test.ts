import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { studyApi } from '../study/study.api'
import { courseApi } from './course.api'
import { useCourseStore } from './course.store'

const user = { id: '10000000-0000-4000-8000-000000000001', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' }
const course = { courseId: 'hsk1', version: 1, title: 'HSK 1', lessons: [], checkpoints: [] }
const courseProgress = {
  courseId: 'hsk1', courseVersion: 1,
  enrollment: { id: '30000000-0000-4000-8000-000000000001', status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-01', currentStepId: null, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null },
  lessons: [], checkpoints: [], serverNow: '2026-08-08T00:00:00.000Z',
}
const courseSession = { id: '40000000-0000-4000-8000-000000000001', userId: user.id, deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

const assessmentAttempt = (lessonId: string, attemptId: string) => ({
  attemptId, courseId: 'hsk1', courseVersion: 1, lessonId, checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision: 0,
  startedAt: '2026-08-08T00:00:00.000Z', submittedAt: null, questions: [], serverNow: '2026-08-08T00:00:00.000Z',
})
const checkpointAttempt = (checkpointId: string, attemptId: string) => ({
  attemptId, courseId: 'hsk1', courseVersion: 1, lessonId: null, checkpointId, kind: 'CHECKPOINT', status: 'IN_PROGRESS', revision: 0,
  startedAt: '2026-08-08T00:00:00.000Z', submittedAt: null, questions: [], serverNow: '2026-08-08T00:00:00.000Z',
})
const assessmentResult = (attemptId: string) => ({
  attemptId, status: 'SUBMITTED', score: 80, lessonStatus: 'MASTERED', submittedAt: '2026-08-08T00:01:00.000Z',
  questions: [], serverNow: '2026-08-08T00:01:00.000Z',
})

describe('course store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const auth = useAuthStore(); auth.user = user; auth.accessToken = 'token'
    vi.stubGlobal('fetch', vi.fn())
    localStorage.clear()
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('clears in-memory course state and aborts old requests on logout', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockReturnValueOnce(pending.promise)
    const store = useCourseStore()
    const request = store.loadCourse('hsk1').catch(() => undefined)
    const signal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal

    useAuthStore().user = null
    pending.resolve(new Response(JSON.stringify(course), { headers: { 'content-type': 'application/json' } }))
    await request

    expect(signal?.aborted).toBe(true)
    expect(store.course).toBeNull()
  })

  it.each([
    ['course load', 'resolve'], ['course load', 'reject'],
    ['auto-enroll', 'resolve'], ['auto-enroll', 'reject'],
    ['session start', 'resolve'], ['session start', 'reject'],
  ] as const)('does not publish an aborted route-owned %s after late %s', async (operation, settlement) => {
    const pending = deferred<typeof course | typeof courseProgress | typeof courseSession>()
    if (operation === 'course load') vi.spyOn(courseApi, 'get').mockReturnValue(pending.promise as never)
    else if (operation === 'auto-enroll') vi.spyOn(courseApi, 'enroll').mockReturnValue(pending.promise as never)
    else vi.spyOn(studyApi, 'startSession').mockReturnValue(pending.promise as never)
    const store = useCourseStore()
    const controller = new AbortController()
    const request = operation === 'course load'
      ? store.loadCourse('hsk1', controller.signal)
      : operation === 'auto-enroll'
        ? store.enroll('hsk1', controller.signal)
        : store.startCourseSession(controller.signal)

    controller.abort(new DOMException('Route replaced', 'AbortError'))
    if (settlement === 'resolve') {
      const body = operation === 'course load' ? course : operation === 'auto-enroll' ? courseProgress : courseSession
      pending.resolve(body)
    } else pending.reject(new Error('late private failure'))

    await expect(request).rejects.toMatchObject({ code: 'COURSE_CONTEXT_INVALIDATED' })
    expect(store.course).toBeNull()
    expect(store.progress).toBeNull()
    expect(store.courseSession).toBeNull()
    expect(store.error).toBeNull()
  })

  it.each(['course load', 'progress load', 'auto-enroll'] as const)('rejects a mismatched course identity from %s before publication', async (operation) => {
    const body = operation === 'course load'
      ? { ...course, courseId: 'other-course' }
      : { ...courseProgress, courseId: 'other-course' }
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()
    const request = operation === 'course load'
      ? store.loadCourse('hsk1')
      : operation === 'progress load'
        ? store.loadProgress('hsk1')
        : store.enroll('hsk1')

    await expect(request).rejects.toMatchObject({ code: 'COURSE_CONTEXT_INVALIDATED' })
    expect(store.course).toBeNull()
    expect(store.progress).toBeNull()
  })

  it('enqueues a progress-only operation when an online save cannot reach the server', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'))
    const store = useCourseStore()

    await expect(store.saveStep('hsk1', 'lesson-1', 'step-1', { expectedRevision: 0, completed: true, state: { tab: 'vocab' } })).resolves.toBeNull()

    expect(JSON.parse(localStorage.getItem(`hanzi:course-progress:v1:${user.id}:hsk1`) ?? '')).toMatchObject({
      version: 1,
      operations: [{ courseId: 'hsk1', lessonId: 'lesson-1', stepId: 'step-1', expectedRevision: 0, body: { completed: true, state: { tab: 'vocab' } } }],
    })
    expect(store.syncStatus).toBe('PENDING')
  })

  it('queues multiple offline steps with one starting revision without surfacing the local chain as a failure', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    vi.mocked(fetch).mockRejectedValue(new Error('offline'))
    const store = useCourseStore()

    await expect(store.saveStep('hsk1', 'lesson-1', 'step-1', { expectedRevision: 0, completed: true, state: {} })).resolves.toBeNull()
    await expect(store.saveStep('hsk1', 'lesson-1', 'step-2', { expectedRevision: 0, completed: true, state: {} })).resolves.toBeNull()

    const persisted = JSON.parse(localStorage.getItem(`hanzi:course-progress:v1:${user.id}:hsk1`) ?? '') as { operations: Array<{ stepId: string; expectedRevision: number }> }
    expect(persisted.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ stepId: 'step-1', expectedRevision: 0 }),
      expect.objectContaining({ stepId: 'step-2', expectedRevision: 0 }),
    ]))
    expect(store.syncStatus).toBe('PENDING')
  })

  it('automatically flushes a hydrated queue when the course starts already online', async () => {
    localStorage.setItem(`hanzi:course-progress:v1:${user.id}:hsk1`, JSON.stringify({ version: 1, operations: [{
      courseId: 'hsk1', lessonId: 'lesson-1', stepId: 'step-1', expectedRevision: 2,
      body: { completed: true, state: {} }, idempotencyKey: '60000000-0000-4000-8000-000000000001', createdAt: '2026-08-08T00:00:00.000Z',
    }] }))
    const canonical = { courseId: 'hsk1', courseVersion: 1, enrollment: { id: '30000000-0000-4000-8000-000000000001', status: 'IN_PROGRESS', currentLessonId: 'lesson-1', currentStepId: 'step-1', startedAt: '2026-08-08T00:00:00.000Z', completedAt: null }, lessons: [{ lessonId: 'lesson-1', status: 'IN_PROGRESS', currentStepId: 'step-1', latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 3, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }], serverNow: '2026-08-08T00:00:01.000Z' }
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(course), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(canonical), { headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()

    await store.loadCourse('hsk1')
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(localStorage.getItem(`hanzi:course-progress:v1:${user.id}:hsk1`)).toBeNull())

    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]?.[1]?.body))).toMatchObject({ expectedRevision: 2 })
    expect(store.progress?.lessons[0]?.revision).toBe(3)
    expect(store.syncStatus).toBe('SAVED')
  })

  it('keeps a hydrated user-A queue private and pending when its automatic flush is aborted by a user switch', async () => {
    const key = `hanzi:course-progress:v1:${user.id}:hsk1`
    localStorage.setItem(key, JSON.stringify({ version: 1, operations: [{
      courseId: 'hsk1', lessonId: 'lesson-1', stepId: 'step-1', expectedRevision: 2,
      body: { completed: true, state: {} }, idempotencyKey: '60000000-0000-4000-8000-000000000001', createdAt: '2026-08-08T00:00:00.000Z',
    }] }))
    const pending = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(course), { headers: { 'content-type': 'application/json' } }))
      .mockReturnValueOnce(pending.promise)
    const store = useCourseStore()
    await store.loadCourse('hsk1')
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2))
    const flushSignal = vi.mocked(fetch).mock.calls[1]?.[1]?.signal

    useAuthStore().user = { ...user, id: '10000000-0000-4000-8000-000000000002' }
    pending.resolve(new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED' } }), { status: 401, headers: { 'content-type': 'application/json' } }))
    await vi.waitFor(() => expect(flushSignal?.aborted).toBe(true))

    expect(localStorage.getItem(key)).not.toBeNull()
    expect(store.progress).toBeNull()
    expect(store.syncStatus).toBe('IDLE')
  })

  it('does not retain a pending enrolled progress response after the authenticated user changes', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockReturnValueOnce(pending.promise)
    const store = useCourseStore()
    const request = store.loadProgress('hsk1').catch(() => undefined)

    useAuthStore().user = { ...user, id: '10000000-0000-4000-8000-000000000002' }
    pending.resolve(new Response(JSON.stringify({ courseId: 'hsk1', courseVersion: 1, enrollment: { id: '30000000-0000-4000-8000-000000000001', status: 'ACTIVE', currentLessonId: 'hsk1-lesson-01', currentStepId: null, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null }, lessons: [], serverNow: '2026-08-08T00:00:00.000Z' }), { headers: { 'content-type': 'application/json' } }))
    await request

    expect(store.progress).toBeNull()
  })

  it('does not publish a pending progress failure after the authenticated user changes', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockReturnValueOnce(pending.promise)
    const store = useCourseStore()
    const request = store.loadProgress('hsk1').catch(() => undefined)

    useAuthStore().user = { ...user, id: '10000000-0000-4000-8000-000000000002' }
    pending.resolve(new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'private backend failure', requestId: 'request-1' } }), { status: 500, headers: { 'content-type': 'application/json' } }))
    await request

    expect(store.progress).toBeNull()
    expect(store.error).toBeNull()
  })

  it('publishes only the newest same-user progress response when requests resolve inverted', async () => {
    const older = deferred<Response>(); const newer = deferred<Response>()
    vi.mocked(fetch).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    const store = useCourseStore()
    const first = store.loadProgress('hsk1').catch(() => undefined)
    const second = store.loadProgress('hsk1')
    const response = (lessonId: string) => new Response(JSON.stringify({ courseId: 'hsk1', courseVersion: 1, enrollment: { id: '30000000-0000-4000-8000-000000000001', status: 'IN_PROGRESS', currentLessonId: lessonId, currentStepId: null, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null }, lessons: [], serverNow: '2026-08-08T00:00:00.000Z' }), { headers: { 'content-type': 'application/json' } })

    newer.resolve(response('hsk1-lesson-02'))
    await second
    older.resolve(response('hsk1-lesson-01'))
    await first

    expect(store.progress?.enrollment.currentLessonId).toBe('hsk1-lesson-02')
  })

  it('completes an owned course session once when save-and-rest is requested concurrently', async () => {
    const session = { id: '40000000-0000-4000-8000-000000000001', userId: user.id, deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 }
    const completed = { ...session, endedAt: '2026-08-08T00:01:00.000Z' }
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(session), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(completed), { headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()

    await store.startCourseSession()
    await Promise.all([store.completeCourseSession(session.id), store.completeCourseSession(session.id)])

    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe(`/api/v1/study/sessions/${session.id}/complete`)
  })

  it('abandons only its expected open course session without completing it', async () => {
    const session = { id: '40000000-0000-4000-8000-000000000001', userId: user.id, deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 }
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(session), { headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()
    await store.startCourseSession()

    ;(store as typeof store & { abandonCourseSession(expectedId?: string): void }).abandonCourseSession(session.id)

    expect(store.courseSession).toBeNull()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
  })

  it('does not abandon a newer course session when an old route tears down', async () => {
    const oldSession = { id: '40000000-0000-4000-8000-000000000001', userId: user.id, deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 }
    const newSession = { ...oldSession, id: '40000000-0000-4000-8000-000000000002' }
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(oldSession), { headers: { 'content-type': 'application/json' } })).mockResolvedValueOnce(new Response(JSON.stringify(newSession), { headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()
    await store.startCourseSession()
    ;(store as typeof store & { abandonCourseSession(expectedId?: string): void }).abandonCourseSession(oldSession.id)
    await store.startCourseSession()
    ;(store as typeof store & { abandonCourseSession(expectedId?: string): void }).abandonCourseSession(oldSession.id)

    expect(store.courseSession?.id).toBe(newSession.id)
  })

  it('refuses to complete a session other than the caller-owned ID', async () => {
    const session = { id: '40000000-0000-4000-8000-000000000001', userId: user.id, deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 }
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(session), { headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()
    await store.startCourseSession()

    await expect((store as typeof store & { completeCourseSession(expectedId: string): Promise<unknown> }).completeCourseSession('40000000-0000-4000-8000-000000000099')).rejects.toMatchObject({ code: 'COURSE_CONTEXT_INVALIDATED' })
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['clear', 'resolve'],
    ['clear', 'reject'],
    ['auth-change', 'resolve'],
    ['auth-change', 'reject'],
  ] as const)('does not finalize a deferred assessment start after %s on late %s', async (invalidation, settlement) => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockReturnValueOnce(pending.promise)
    const store = useCourseStore()
    const request = store.startAssessment('hsk1', 'lesson-1').catch((cause) => cause)
    const signal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal
    expect(store.loading).toBe(true)

    if (invalidation === 'clear') store.clearAssessment()
    else useAuthStore().user = { ...user, id: '10000000-0000-4000-8000-000000000002' }

    expect(signal?.aborted).toBe(true)
    expect(store.loading).toBe(false)
    if (settlement === 'resolve') pending.resolve(new Response(JSON.stringify(assessmentAttempt('lesson-1', '50000000-0000-4000-8000-000000000001')), { headers: { 'content-type': 'application/json' } }))
    else pending.reject(new Error('late assessment start failure'))
    const outcome = await request

    expect(outcome).toMatchObject({ code: 'COURSE_CONTEXT_INVALIDATED' })
    expect(store.assessment).toBeNull()
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it.each(['resolve', 'reject'] as const)('keeps a newer assessment start authoritative when the older request settles by %s', async (settlement) => {
    const older = deferred<Response>()
    const newer = deferred<Response>()
    vi.mocked(fetch).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    const store = useCourseStore()
    const oldRequest = store.startAssessment('hsk1', 'lesson-1').catch((cause) => cause)
    const oldSignal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal
    const newRequest = store.startAssessment('hsk1', 'lesson-2')
    const newAttempt = assessmentAttempt('lesson-2', '50000000-0000-4000-8000-000000000002')
    newer.resolve(new Response(JSON.stringify(newAttempt), { headers: { 'content-type': 'application/json' } }))
    await newRequest

    expect(oldSignal?.aborted).toBe(true)
    expect(store.assessment).toEqual(newAttempt)
    expect(store.loading).toBe(false)
    if (settlement === 'resolve') older.resolve(new Response(JSON.stringify(assessmentAttempt('lesson-1', '50000000-0000-4000-8000-000000000001')), { headers: { 'content-type': 'application/json' } }))
    else older.reject(new Error('late assessment start failure'))
    const outcome = await oldRequest

    expect(outcome).toMatchObject({ code: 'COURSE_CONTEXT_INVALIDATED' })
    expect(store.assessment).toEqual(newAttempt)
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it('starts a checkpoint through its target API and publishes only an exact checkpoint response', async () => {
    const started = checkpointAttempt('hsk1-checkpoint-03', '50000000-0000-4000-8000-000000000003')
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(started), { status: 201, headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()

    await expect(store.startCheckpointAssessment('hsk1', 'hsk1-checkpoint-03')).resolves.toEqual(started)

    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toBe('/api/v1/courses/hsk1/checkpoints/hsk1-checkpoint-03/assessments')
    expect(store.assessment).toEqual(started)
  })

  it.each([
    { courseId: 'other-course', kind: 'CHECKPOINT', checkpointId: 'hsk1-checkpoint-03', lessonId: null },
    { courseId: 'hsk1', kind: 'LESSON', checkpointId: null, lessonId: 'hsk1-lesson-03' },
    { courseId: 'hsk1', kind: 'CHECKPOINT', checkpointId: 'hsk1-checkpoint-02', lessonId: null },
  ])('rejects a checkpoint start response outside the captured workspace: $kind $checkpointId', async (mismatch) => {
    const started = { ...checkpointAttempt('hsk1-checkpoint-03', '50000000-0000-4000-8000-000000000003'), ...mismatch }
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(started), { status: 201, headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()

    await expect(store.startCheckpointAssessment('hsk1', 'hsk1-checkpoint-03')).rejects.toMatchObject({ code: 'COURSE_CONTEXT_INVALIDATED' })
    expect(store.assessment).toBeNull()
    expect(store.error).toBeNull()
  })

  it.each(['resolve', 'reject'] as const)('suppresses a late checkpoint start after authenticated user replacement on %s', async (settlement) => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockReturnValueOnce(pending.promise)
    const store = useCourseStore()
    const request = store.startCheckpointAssessment('hsk1', 'hsk1-checkpoint-03').catch((cause) => cause)

    useAuthStore().user = { ...user, id: '10000000-0000-4000-8000-000000000002' }
    if (settlement === 'resolve') pending.resolve(new Response(JSON.stringify(checkpointAttempt('hsk1-checkpoint-03', '50000000-0000-4000-8000-000000000003')), { status: 201, headers: { 'content-type': 'application/json' } }))
    else pending.reject(new Error('late checkpoint start failure'))

    await expect(request).resolves.toMatchObject({ code: 'COURSE_CONTEXT_INVALIDATED' })
    expect(store.assessment).toBeNull()
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })

  it.each([
    ['clear', 'resolve'],
    ['clear', 'reject'],
    ['auth-change', 'resolve'],
    ['auth-change', 'reject'],
  ] as const)('does not publish a deferred persisted result after %s on late %s', async (invalidation, settlement) => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockReturnValueOnce(pending.promise)
    const store = useCourseStore()
    const request = store.loadAssessmentResult('50000000-0000-4000-8000-000000000003').catch((cause) => cause)

    if (invalidation === 'clear') store.clearAssessment()
    else useAuthStore().user = { ...user, id: '10000000-0000-4000-8000-000000000002' }
    if (settlement === 'resolve') pending.resolve(new Response(JSON.stringify(assessmentResult('50000000-0000-4000-8000-000000000003')), { headers: { 'content-type': 'application/json' } }))
    else pending.reject(new Error('late persisted result failure'))

    await expect(request).resolves.toMatchObject({ code: 'COURSE_CONTEXT_INVALIDATED' })
    expect(store.assessmentResult).toBeNull()
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })

  it('rejects a persisted result whose attempt identity does not match the captured summary', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(assessmentResult('50000000-0000-4000-8000-000000000099')), { headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()

    await expect(store.loadAssessmentResult('50000000-0000-4000-8000-000000000003')).rejects.toMatchObject({ code: 'COURSE_CONTEXT_INVALIDATED' })
    expect(store.assessmentResult).toBeNull()
    expect(store.error).toBeNull()
  })

  it('publishes the server assessment revision before saving the next answer', async () => {
    const attemptId = '50000000-0000-4000-8000-000000000001'
    const optionA = '60000000-0000-4000-8000-000000000001'
    const optionB = '60000000-0000-4000-8000-000000000002'
    const question = (index: number) => ({ id: `70000000-0000-4000-8000-00000000000${index + 1}`, index, kind: 'READING', prompt: `Question ${index + 1}`, audio: [], options: [{ id: optionA, text: 'A' }, { id: optionB, text: 'B' }], selectedOptionId: null, revision: 0 })
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ attemptId, courseId: 'hsk1', courseVersion: 1, lessonId: 'lesson-1', checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision: 0, startedAt: '2026-08-08T00:00:00.000Z', submittedAt: null, questions: [question(0), question(1)], serverNow: '2026-08-08T00:00:00.000Z' }), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ attemptId, questionIndex: 0, selectedOptionId: optionA, revision: 1, answeredAt: '2026-08-08T00:00:01.000Z', serverNow: '2026-08-08T00:00:01.000Z' }), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ attemptId, questionIndex: 1, selectedOptionId: optionB, revision: 2, answeredAt: '2026-08-08T00:00:02.000Z', serverNow: '2026-08-08T00:00:02.000Z' }), { headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()
    await store.startAssessment('hsk1', 'lesson-1')

    await store.saveAssessmentAnswer(attemptId, 0, { expectedRevision: store.assessment!.revision, selectedOptionId: optionA })
    expect(store.assessment?.revision).toBe(1)
    await store.saveAssessmentAnswer(attemptId, 1, { expectedRevision: store.assessment!.revision, selectedOptionId: optionB })

    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[2]?.[1]?.body))).toMatchObject({ expectedRevision: 1 })
    expect(store.assessment?.revision).toBe(2)
  })

  it('serializes rapid choices for the current attempt and sends the second with the latest canonical revision', async () => {
    const attemptId = '50000000-0000-4000-8000-000000000001'
    const optionA = '60000000-0000-4000-8000-000000000001'
    const optionB = '60000000-0000-4000-8000-000000000002'
    const started = { attemptId, courseId: 'hsk1', courseVersion: 1, lessonId: 'lesson-1', checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision: 0, startedAt: '2026-08-08T00:00:00.000Z', submittedAt: null, questions: [{ id: '70000000-0000-4000-8000-000000000001', index: 0, kind: 'READING', prompt: 'Question', audio: [], options: [{ id: optionA, text: 'A' }, { id: optionB, text: 'B' }], selectedOptionId: null, revision: 0 }], serverNow: '2026-08-08T00:00:00.000Z' }
    const first = deferred<Response>(); const second = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(started), { headers: { 'content-type': 'application/json' } }))
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const store = useCourseStore()
    await store.startAssessment('hsk1', 'lesson-1')

    const chooseA = store.saveAssessmentAnswer(attemptId, 0, { expectedRevision: 0, selectedOptionId: optionA })
    const chooseB = store.saveAssessmentAnswer(attemptId, 0, { expectedRevision: 0, selectedOptionId: optionB })
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2))
    first.resolve(new Response(JSON.stringify({ attemptId, questionIndex: 0, selectedOptionId: optionA, revision: 1, answeredAt: '2026-08-08T00:00:01.000Z', serverNow: '2026-08-08T00:00:01.000Z' }), { headers: { 'content-type': 'application/json' } }))
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3))

    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]?.[1]?.body))).toMatchObject({ expectedRevision: 0, selectedOptionId: optionA })
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[2]?.[1]?.body))).toMatchObject({ expectedRevision: 1, selectedOptionId: optionB })
    second.resolve(new Response(JSON.stringify({ attemptId, questionIndex: 0, selectedOptionId: optionB, revision: 2, answeredAt: '2026-08-08T00:00:02.000Z', serverNow: '2026-08-08T00:00:02.000Z' }), { headers: { 'content-type': 'application/json' } }))
    await Promise.all([chooseA, chooseB])

    expect(store.assessment?.questions[0]?.selectedOptionId).toBe(optionB)
    expect(store.assessment?.revision).toBe(2)
  })

  it.each(['user-switch', 'attempt-clear'] as const)('does not dispatch a queued rapid choice after %s invalidates its attempt', async (invalidation) => {
    const attemptId = '50000000-0000-4000-8000-000000000001'
    const optionA = '60000000-0000-4000-8000-000000000001'
    const optionB = '60000000-0000-4000-8000-000000000002'
    const started = { attemptId, courseId: 'hsk1', courseVersion: 1, lessonId: 'lesson-1', checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision: 0, startedAt: '2026-08-08T00:00:00.000Z', submittedAt: null, questions: [{ id: '70000000-0000-4000-8000-000000000001', index: 0, kind: 'READING', prompt: 'Question', audio: [], options: [{ id: optionA, text: 'A' }, { id: optionB, text: 'B' }], selectedOptionId: null, revision: 0 }], serverNow: '2026-08-08T00:00:00.000Z' }
    const pending = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(started), { headers: { 'content-type': 'application/json' } }))
      .mockReturnValueOnce(pending.promise)
    const store = useCourseStore()
    await store.startAssessment('hsk1', 'lesson-1')
    const first = store.saveAssessmentAnswer(attemptId, 0, { expectedRevision: 0, selectedOptionId: optionA }).catch((cause) => cause)
    const queued = store.saveAssessmentAnswer(attemptId, 0, { expectedRevision: 0, selectedOptionId: optionB }).catch((cause) => cause)
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2))
    if (invalidation === 'user-switch') useAuthStore().user = { ...user, id: '10000000-0000-4000-8000-000000000002' }
    else store.clearAssessment()
    pending.resolve(new Response(JSON.stringify({ attemptId, questionIndex: 0, selectedOptionId: optionA, revision: 1, answeredAt: '2026-08-08T00:00:01.000Z', serverNow: '2026-08-08T00:00:01.000Z' }), { headers: { 'content-type': 'application/json' } }))

    const outcomes = await Promise.all([first, queued])

    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
    expect(outcomes).toEqual([expect.objectContaining({ code: 'COURSE_CONTEXT_INVALIDATED' }), expect.objectContaining({ code: 'COURSE_CONTEXT_INVALIDATED' })])
    expect(store.assessment).toBeNull()
    expect(store.error).toBeNull()
  })

  it('sanitizes a malicious backend failure when starting a course session', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Bearer secret /private/source', details: { token: 'secret' }, requestId: 'leak' } }), { status: 500, headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()

    const error = await store.startCourseSession().catch((cause) => cause)

    expect(error).toMatchObject({ code: 'COURSE_SESSION_START_FAILED', message: 'Không thể bắt đầu phiên học. Vui lòng thử lại.' })
    expect(store.error).toBe('Không thể bắt đầu phiên học. Vui lòng thử lại.')
    expect(error.message).not.toContain('secret')
  })

  it('sanitizes a malicious backend failure when completing a course session', async () => {
    const session = { id: '40000000-0000-4000-8000-000000000001', userId: user.id, deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 }
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(session), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Bearer secret /private/source', details: { token: 'secret' }, requestId: 'leak' } }), { status: 500, headers: { 'content-type': 'application/json' } }))
    const store = useCourseStore()
    await store.startCourseSession()

    const error = await store.completeCourseSession(session.id).catch((cause) => cause)

    expect(error).toMatchObject({ code: 'COURSE_SESSION_COMPLETE_FAILED', message: 'Không thể kết thúc phiên học. Vui lòng thử lại.' })
    expect(store.error).toBe('Không thể kết thúc phiên học. Vui lòng thử lại.')
    expect(error.message).not.toContain('secret')
  })
})
