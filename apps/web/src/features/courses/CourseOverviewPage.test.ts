import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CourseOverviewPage from './CourseOverviewPage.vue'
import { useAuthStore } from '../auth/auth.store'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const apiError = (status: number, code: string) => new Response(JSON.stringify({ error: { code, message: code, requestId: 'request-1' } }), { status, headers: { 'content-type': 'application/json' } })
const course = { courseId: 'other-course', version: 1, title: 'Khóa tùy chỉnh', lessons: [], stages: [{ id: 'custom-stage', order: 1, titleVi: 'Chặng tùy chỉnh', lessons: [{ id: 'custom-01', order: 1, titleZh: '甲', titleVi: 'Bài tùy chỉnh', available: true }, { id: 'custom-02', order: 2, titleZh: '乙', titleVi: 'Bài sau', available: false }] }], checkpoints: [] }

async function mountOverview() {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/courses/:courseId', name: 'course-overview', component: CourseOverviewPage },
    { path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: { template: '<div />' } },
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
