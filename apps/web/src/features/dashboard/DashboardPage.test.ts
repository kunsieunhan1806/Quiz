import type { CourseProgressResponse, DashboardStats } from '@hanzi/shared'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { useCourseStore } from '../courses/course.store'
import DashboardPage from './DashboardPage.vue'

const stats: DashboardStats = {
  asOf: '2026-08-06T05:00:00.000Z',
  dueCount: 4,
  currentStreak: 7,
  studiedMinutesLastSevenDays: 91,
  attemptsLastSevenDays: 47,
  accuracyPercent: null,
  sevenDaySeries: [
    { date: '2026-07-31', studiedMinutes: 1, attempts: 2 },
    { date: '2026-08-01', studiedMinutes: 2, attempts: 3 },
    { date: '2026-08-02', studiedMinutes: 3, attempts: 4 },
    { date: '2026-08-03', studiedMinutes: 4, attempts: 5 },
    { date: '2026-08-04', studiedMinutes: 5, attempts: 6 },
    { date: '2026-08-05', studiedMinutes: 6, attempts: 7 },
    { date: '2026-08-06', studiedMinutes: 7, attempts: 8 },
  ],
  recentDecks: [{
    id: '30000000-0000-4000-8000-000000000001',
    title: 'Chào hỏi gần đây',
    cardCount: 30,
    dueCount: 2,
    lastStudiedAt: '2026-08-05T03:00:00.000Z',
  }],
}

const zeroStats: DashboardStats = {
  ...stats,
  dueCount: 0,
  currentStreak: 0,
  studiedMinutesLastSevenDays: 0,
  attemptsLastSevenDays: 0,
  accuracyPercent: null,
  sevenDaySeries: stats.sevenDaySeries.map((point) => ({ ...point, studiedMinutes: 0, attempts: 0 })),
  recentDecks: [],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  return { promise: new Promise<T>((done) => { resolve = done }), resolve }
}

const userB = {
  id: '10000000-0000-4000-8000-000000000002',
  email: 'lan@example.com',
  displayName: 'Lan',
  timezone: 'Asia/Tokyo',
}

let pinia: Pinia

async function mountPage() {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/app', name: 'dashboard', component: DashboardPage },
    { path: '/review', name: 'review', component: { template: '<div>Ôn tập</div>' } },
    { path: '/decks/:deckId', name: 'deck-detail', component: { template: '<div>Chi tiết</div>' } },
  ] })
  router.addRoute({ path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: { template: '<div />' } })
  router.addRoute({ path: '/courses/:courseId', name: 'course-overview', component: { template: '<div />' } })
  await router.push('/app')
  await router.isReady()
  return {
    auth: useAuthStore(pinia),
    router,
    wrapper: mount(DashboardPage, { global: { plugins: [pinia, router] } }),
  }
}

describe('learning dashboard', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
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

  it('shows a skeleton while loading then renders only exact server totals and recent decks', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockImplementationOnce(() => pending.promise)
    const { wrapper } = await mountPage()

    expect(wrapper.get('[data-testid="dashboard-skeleton"]').attributes('role')).toBe('status')

    pending.resolve(json(stats))
    await flushPromises()

    expect(wrapper.get('[data-testid="due-count"]').text()).toContain('4')
    expect(wrapper.get('[data-testid="streak-count"]').text()).toContain('7')
    expect(wrapper.get('[data-testid="minute-total"]').text()).toContain('91')
    expect(wrapper.get('[data-testid="attempt-total"]').text()).toContain('47')
    expect(wrapper.get('[data-testid="accuracy-value"]').text()).toContain('Chưa có câu quiz được chấm')
    expect(wrapper.text()).not.toContain('36')
    expect(wrapper.text()).not.toContain('35')

    const bars = wrapper.findAll('[data-testid="seven-day-bar"]')
    expect(bars).toHaveLength(7)
    expect(bars.map((bar) => bar.attributes('data-date'))).toEqual(stats.sevenDaySeries.map((point) => point.date))
    expect(bars[0]?.attributes('aria-label')).toContain('2026-07-31: 1 phút, 2 lượt học')
    expect(bars[6]?.attributes('aria-label')).toContain('2026-08-06: 7 phút, 8 lượt học')

    expect(wrapper.get('[data-testid="due-cta"]').attributes('href')).toBe('/review')
    expect(wrapper.get('[data-testid="recent-deck"]').attributes('href')).toBe('/decks/30000000-0000-4000-8000-000000000001')
    expect(wrapper.text()).toContain('Chào hỏi gần đây')
    expect(wrapper.text()).not.toContain('Bộ riêng tư đã ẩn')
  })

  it('offers a retry after failure and renders a genuine all-zero server state', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({
        error: { code: 'INTERNAL_ERROR', message: 'Internal error', details: null, requestId: 'request-1' },
      }, 500))
      .mockResolvedValueOnce(json(zeroStats))
    const { wrapper } = await mountPage()
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('Không thể tải tiến độ')
    await wrapper.get('[data-testid="dashboard-retry"]').trigger('click')
    await flushPromises()

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(wrapper.get('[data-testid="dashboard-zero"]').text()).toContain('Bắt đầu phiên học đầu tiên')
    expect(wrapper.findAll('[data-testid="seven-day-bar"]')).toHaveLength(7)
    expect(wrapper.find('[data-testid="recent-deck"]').exists()).toBe(false)
  })

  it('resumes only the enrollment cursor instead of scanning for an earlier incomplete lesson', async () => {
    const progress: CourseProgressResponse = {
      courseId: 'hsk1', courseVersion: 1,
      enrollment: { id: '30000000-0000-4000-8000-000000000001', status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-15', currentStepId: 'hsk1-lesson-15-step-vocabulary', startedAt: '2026-08-08T00:00:00.000Z', completedAt: null },
      lessons: [
        { lessonId: 'hsk1-lesson-01', status: 'IN_PROGRESS', currentStepId: 'hsk1-lesson-01-step-overview', latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 0, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] },
        { lessonId: 'hsk1-lesson-15', status: 'IN_PROGRESS', currentStepId: 'hsk1-lesson-15-step-vocabulary', latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 0, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] },
      ],
      checkpoints: [], serverNow: '2026-08-08T00:00:00.000Z',
    }
    useCourseStore(pinia).progress = progress
    vi.mocked(fetch).mockResolvedValueOnce(json(stats)).mockResolvedValueOnce(json(progress))
    const { auth, wrapper } = await mountPage()
    await flushPromises()

    expect(wrapper.get('[data-testid="continue-course"]').text()).toContain('Bài 15')
    expect(wrapper.get('[data-testid="continue-course"]').attributes('href')).toBe('/courses/hsk1/lessons/hsk1-lesson-15')

    auth.$reset()
    await flushPromises()
    expect(wrapper.find('[data-testid="continue-course"]').exists()).toBe(false)
  })

  it.each([null, 'removed-lesson'])('links a null or unresolved enrollment cursor to the course overview (%s)', async (currentLessonId) => {
    const cached = useCourseStore(pinia).progress = {
      courseId: 'hsk1', courseVersion: 1,
      enrollment: { id: '30000000-0000-4000-8000-000000000001', status: 'IN_PROGRESS', currentLessonId, currentStepId: null, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null },
      lessons: [{ lessonId: 'hsk1-lesson-01', status: 'IN_PROGRESS', currentStepId: 'hsk1-lesson-01-step-overview', latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 0, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }],
      checkpoints: [], serverNow: '2026-08-08T00:00:00.000Z',
    }
    vi.mocked(fetch).mockResolvedValueOnce(json(stats)).mockResolvedValueOnce(json(cached))

    const { wrapper } = await mountPage()
    await flushPromises()

    expect(wrapper.get('[data-testid="continue-course"]').attributes('href')).toBe('/courses/hsk1')
  })

  it('aborts its owned progress request on unmount', async () => {
    const pendingProgress = deferred<Response>()
    vi.mocked(fetch).mockResolvedValueOnce(json(stats)).mockReturnValueOnce(pendingProgress.promise)
    const { wrapper } = await mountPage()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    const signal = vi.mocked(fetch).mock.calls[1]?.[1]?.signal

    wrapper.unmount()

    expect(signal?.aborted).toBe(true)
  })

  it('never renders another course cursor as the HSK1 resume target', async () => {
    useCourseStore(pinia).progress = {
      courseId: 'other-course', courseVersion: 1,
      enrollment: { id: '30000000-0000-4000-8000-000000000001', status: 'IN_PROGRESS', currentLessonId: 'other-lesson-09', currentStepId: null, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null },
      lessons: [{ lessonId: 'other-lesson-09', status: 'IN_PROGRESS', currentStepId: 'intro', latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 0, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }],
      checkpoints: [], serverNow: '2026-08-08T00:00:00.000Z',
    }
    vi.mocked(fetch).mockResolvedValueOnce(json(stats)).mockRejectedValueOnce(new Error('offline'))

    const { wrapper } = await mountPage()
    await flushPromises()

    expect(wrapper.find('[data-testid="continue-course"]').exists()).toBe(false)
  })

  it('clears cached HSK1 resume data when the server reports no enrollment', async () => {
    useCourseStore(pinia).progress = {
      courseId: 'hsk1', courseVersion: 1,
      enrollment: { id: '30000000-0000-4000-8000-000000000001', status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-15', currentStepId: null, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null },
      lessons: [{ lessonId: 'hsk1-lesson-15', status: 'IN_PROGRESS', currentStepId: 'intro', latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 0, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }],
      checkpoints: [], serverNow: '2026-08-08T00:00:00.000Z',
    }
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(stats))
      .mockResolvedValueOnce(json({ error: { code: 'COURSE_ENROLLMENT_NOT_FOUND', message: 'Missing', requestId: 'request-1' } }, 404))

    const { wrapper } = await mountPage()
    await flushPromises()

    expect(wrapper.find('[data-testid="continue-course"]').exists()).toBe(false)
  })

  it('discards a pending stats response after logout instead of rendering the prior account data', async () => {
    const pendingA = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => pendingA.promise)
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const { auth, wrapper } = await mountPage()

    await auth.logout()
    pendingA.resolve(json(stats))
    await flushPromises()

    expect(auth.user).toBeNull()
    expect(wrapper.find('[data-testid="due-count"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="recent-deck"]').exists()).toBe(false)
  })

  it('discards pending stats when credential refresh fails', async () => {
    const pendingA = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => pendingA.promise)
      .mockResolvedValueOnce(json({
        error: { code: 'AUTH_REQUIRED', message: 'Authentication is required', details: null, requestId: 'request-a' },
      }, 401))
    const { auth, wrapper } = await mountPage()

    await expect(auth.refresh()).resolves.toBe(false)
    pendingA.resolve(json(stats))
    await flushPromises()

    expect(auth.user).toBeNull()
    expect(wrapper.find('[data-testid="due-count"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="recent-deck"]').exists()).toBe(false)
  })

  it('reloads for a new authenticated user and ignores the older response when promises resolve inverted', async () => {
    const pendingA = deferred<Response>()
    const pendingB = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => pendingA.promise)
      .mockImplementationOnce(() => pendingB.promise)
    const { auth, wrapper } = await mountPage()

    auth.$reset()
    auth.user = userB
    auth.accessToken = 'dashboard-token-b'
    auth.isBootstrapped = true
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    const statsB: DashboardStats = {
      ...zeroStats,
      dueCount: 2,
      currentStreak: 3,
      recentDecks: [{
        id: '30000000-0000-4000-8000-000000000002',
        title: 'Bộ của Lan',
        cardCount: 12,
        dueCount: 2,
        lastStudiedAt: '2026-08-06T04:00:00.000Z',
      }],
    }
    pendingB.resolve(json(statsB))
    await flushPromises()
    expect(wrapper.get('[data-testid="due-count"]').text()).toContain('2')
    expect(wrapper.text()).toContain('Bộ của Lan')

    pendingA.resolve(json(stats))
    await flushPromises()
    expect(wrapper.get('[data-testid="due-count"]').text()).toContain('2')
    expect(wrapper.text()).toContain('Bộ của Lan')
    expect(wrapper.text()).not.toContain('Chào hỏi gần đây')
  })

  it('reloads once for an exact same-user timezone change and ignores the older local-day response', async () => {
    const pendingBangkok = deferred<Response>()
    const pendingTokyo = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => pendingBangkok.promise)
      .mockImplementationOnce(() => pendingTokyo.promise)
    const { auth, wrapper } = await mountPage()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

    auth.user = { ...auth.user!, timezone: 'Asia/Tokyo' }
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    expect(wrapper.find('[data-testid="due-count"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dashboard-skeleton"]').exists()).toBe(true)

    auth.user = { ...auth.user!, displayName: 'Mai Anh' }
    await flushPromises()
    expect(fetch).toHaveBeenCalledTimes(2)

    const tokyoStats: DashboardStats = {
      ...zeroStats,
      dueCount: 12,
      currentStreak: 4,
    }
    pendingTokyo.resolve(json(tokyoStats))
    await flushPromises()
    expect(wrapper.get('[data-testid="due-count"]').text()).toContain('12')

    pendingBangkok.resolve(json(stats))
    await flushPromises()
    expect(wrapper.get('[data-testid="due-count"]').text()).toContain('12')

    auth.user = { ...auth.user!, displayName: 'Mai Anh mới' }
    await flushPromises()
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})
