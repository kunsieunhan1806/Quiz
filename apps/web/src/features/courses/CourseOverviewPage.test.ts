import { flushPromises, mount } from '@vue/test-utils'
import type { CourseProgressResponse } from '@hanzi/shared'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CourseOverviewPage from './CourseOverviewPage.vue'
import CheckpointCard from './components/CheckpointCard.vue'
import { useAuthStore } from '../auth/auth.store'
import { useCourseStore } from './course.store'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const apiError = (status: number, code: string) => new Response(JSON.stringify({ error: { code, message: code, requestId: 'request-1' } }), { status, headers: { 'content-type': 'application/json' } })
const course = { courseId: 'other-course', version: 1, title: 'Khóa tùy chỉnh', lessons: [], stages: [{ id: 'custom-stage', order: 1, titleVi: 'Chặng tùy chỉnh', lessons: [{ id: 'custom-01', order: 1, titleZh: '甲', titleVi: 'Bài tùy chỉnh', available: true }, { id: 'custom-02', order: 2, titleZh: '乙', titleVi: 'Bài sau', available: false }] }], checkpoints: [] }
const lessons = Array.from({ length: 15 }, (_, index) => ({ id: `hsk1-lesson-${String(index + 1).padStart(2, '0')}`, order: index + 1, titleZh: `第${index + 1}`, titleVi: `Bài ${index + 1}`, description: `Bài ${index + 1}` }))
const hskCourse = {
  courseId: 'hsk1', version: 1, title: 'HSK 1', lessons,
  stages: [0, 1, 2].map((stage) => ({ id: `stage-${stage + 1}`, order: stage + 1, titleVi: `Chặng ${stage + 1}`, lessons: lessons.slice(stage * 5, stage * 5 + 5).map(({ description: _, ...lesson }) => ({ ...lesson, available: true })) })),
  checkpoints: [5, 10, 15].map((lastLesson, index) => ({ id: `hsk1-checkpoint-0${index + 1}`, order: index + 1, titleVi: `Checkpoint ${index + 1}`, description: `Bài 1-${lastLesson}`, lessonIds: lessons.slice(0, lastLesson).map((lesson) => lesson.id), questionCount: 20, kinds: ['READING' as const] })),
}
const progress: CourseProgressResponse = {
  courseId: 'hsk1', courseVersion: 1,
  enrollment: { id: '10000000-0000-4000-8000-000000000010', status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-03', currentStepId: 'hsk1-lesson-03-step-overview', startedAt: '2026-08-08T00:00:00.000Z', completedAt: null },
  lessons: [{ lessonId: 'hsk1-lesson-03', status: 'IN_PROGRESS', currentStepId: 'hsk1-lesson-03-step-overview', latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 0, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }],
  checkpoints: [1, 2, 3].map((order) => ({ checkpointId: `hsk1-checkpoint-0${order}`, state: 'NOT_STARTED', latestScore: null, bestScore: null, attemptCount: 0, latestSubmittedAttemptId: null, latestStartedAt: null, latestSubmittedAt: null })),
  serverNow: '2026-08-08T00:00:00.000Z',
}

async function mountOverview() {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/courses/:courseId', name: 'course-overview', component: CourseOverviewPage },
    { path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: { template: '<div />' } },
    { path: '/courses/:courseId/checkpoints/:checkpointId', name: 'course-checkpoint', component: { template: '<div />' } },
    { path: '/courses', name: 'courses', component: { template: '<div />' } },
  ] })
  await router.push('/courses/other-course')
  const wrapper = mount(CourseOverviewPage, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}

describe('CourseOverviewPage', () => {
  beforeEach(() => { setActivePinia(createPinia()); const auth = useAuthStore(); auth.user = { id: '10000000-0000-4000-8000-000000000001', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }; auth.accessToken = 'token'; vi.stubGlobal('fetch', vi.fn()) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('presents all planned lessons without fake locks when progress reports no enrollment', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(course)).mockResolvedValueOnce(apiError(404, 'COURSE_ENROLLMENT_NOT_FOUND'))
    const wrapper = await mountOverview()

    expect(wrapper.findAll('[data-testid^="roadmap-stage-"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid^="lesson-card-"]')).toHaveLength(2)
    expect(wrapper.get('[data-testid="lesson-card-custom-01"]').attributes('href')).toBe('/courses/other-course/lessons/custom-01')
    expect(wrapper.get('[data-testid="lesson-card-custom-02"]').text()).toContain('Sắp bổ sung')
    expect(wrapper.findAll('button[disabled], a[disabled]')).toHaveLength(0)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('allows Checkpoint 3 before all lessons are complete but shows source-derived guidance', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(hskCourse)).mockResolvedValueOnce(json(progress))
    const wrapper = await mountOverviewFor('/courses/hsk1')

    expect(wrapper.findAll('[data-testid^="lesson-card-"]')).toHaveLength(15)
    expect(wrapper.findAll('[data-testid^="checkpoint-hsk1-checkpoint-"]')).toHaveLength(3)
    const link = wrapper.get('[data-testid="checkpoint-hsk1-checkpoint-03"]')
    expect(link.element.tagName).toBe('A')
    expect(link.attributes('href')).toBe('/courses/hsk1/checkpoints/hsk1-checkpoint-03')
    expect(link.attributes('aria-disabled')).toBeUndefined()
    expect(link.text()).toContain('Khuyến nghị sau Bài 15')
    expect(wrapper.findAll('[data-testid^="checkpoint-"][disabled], [data-testid^="checkpoint-"][aria-disabled]')).toHaveLength(0)
  })

  it.each([
    ['NOT_STARTED', 'Chưa bắt đầu'],
    ['IN_PROGRESS', 'Đang làm'],
    ['NEEDS_REVIEW', 'Cần ôn lại'],
    ['COMPLETED', 'Đã hoàn thành'],
    ['MASTERED', 'Đã nắm vững'],
  ] as const)('renders the server checkpoint state %s as %s', (state, copy) => {
    const wrapper = mount(CheckpointCard, { props: {
      courseId: 'hsk1', checkpoint: hskCourse.checkpoints[0]!, state, recommendAfter: 5,
    }, global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } })

    expect(wrapper.get('a').text()).toContain(copy)
    expect(wrapper.get('a').attributes('aria-disabled')).toBeUndefined()
  })

  it.each(['hsk1', 'other-course'] as const)('shows enrollment-free checkpoints as not started instead of cached %s progress', async (cachedCourseId) => {
    useCourseStore().progress = {
      ...progress,
      courseId: cachedCourseId,
      checkpoints: progress.checkpoints.map((checkpoint) => ({ ...checkpoint, state: 'MASTERED' as const })),
    }
    vi.mocked(fetch).mockResolvedValueOnce(json(hskCourse)).mockResolvedValueOnce(apiError(404, 'COURSE_ENROLLMENT_NOT_FOUND'))

    const wrapper = await mountOverviewFor('/courses/hsk1')

    expect(wrapper.get('[data-testid="checkpoint-hsk1-checkpoint-01"]').text()).toContain('Chưa bắt đầu')
  })

  it.each([
    ['a server failure', apiError(500, 'INTERNAL')],
    ['an authentication failure', apiError(403, 'AUTH_REQUIRED')],
  ])('renders a retryable error when progress loading returns %s', async (_label, response) => {
    vi.mocked(fetch).mockResolvedValueOnce(json(course)).mockResolvedValueOnce(response)
    const wrapper = await mountOverview()

    expect(wrapper.get('[role="alert"]').text()).toContain('Không thể tải lộ trình khóa học')
    expect(wrapper.get('[role="alert"] button').text()).toBe('Thử tải lại')
  })

  it('renders a retryable error when progress loading cannot reach the server', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(course)).mockRejectedValueOnce(new Error('offline'))
    const wrapper = await mountOverview()

    expect(wrapper.get('[role="alert"]').text()).toContain('Không thể tải lộ trình khóa học')
    expect(wrapper.get('[role="alert"] button').text()).toBe('Thử tải lại')
  })
})

async function mountOverviewFor(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/courses/:courseId', name: 'course-overview', component: CourseOverviewPage },
    { path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: { template: '<div />' } },
    { path: '/courses/:courseId/checkpoints/:checkpointId', name: 'course-checkpoint', component: { template: '<div />' } },
    { path: '/courses', name: 'courses', component: { template: '<div />' } },
  ] })
  await router.push(path)
  const wrapper = mount(CourseOverviewPage, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}
