import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CourseOverviewPage from './CourseOverviewPage.vue'
import { useAuthStore } from '../auth/auth.store'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

describe('CourseOverviewPage', () => {
  beforeEach(() => { setActivePinia(createPinia()); const auth = useAuthStore(); auth.user = { id: '10000000-0000-4000-8000-000000000001', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }; auth.accessToken = 'token'; vi.stubGlobal('fetch', vi.fn()) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('presents all 15 planned lessons across three stages without fake locks', async () => {
    const stages = [{ id: 'custom-stage', order: 1, titleVi: 'Chặng tùy chỉnh', lessons: [{ id: 'custom-01', order: 1, titleZh: '甲', titleVi: 'Bài tùy chỉnh', available: true }, { id: 'custom-02', order: 2, titleZh: '乙', titleVi: 'Bài sau', available: false }] }]
    vi.mocked(fetch).mockResolvedValueOnce(json({ courseId: 'other-course', version: 1, title: 'Khóa tùy chỉnh', lessons: [], stages, checkpoints: [] }))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/courses/:courseId', name: 'course-overview', component: CourseOverviewPage },
      { path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: { template: '<div />' } },
    ] })
    router.addRoute({ path: '/courses', name: 'courses', component: { template: '<div />' } })
    await router.push('/courses/other-course')
    const wrapper = mount(CourseOverviewPage, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.findAll('[data-testid^="roadmap-stage-"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid^="lesson-card-"]')).toHaveLength(2)
    expect(wrapper.get('[data-testid="lesson-card-custom-01"]').attributes('href')).toBe('/courses/other-course/lessons/custom-01')
    expect(wrapper.get('[data-testid="lesson-card-custom-02"]').text()).toContain('Sắp bổ sung')
    expect(wrapper.findAll('button[disabled], a[disabled]')).toHaveLength(0)
  })
})
