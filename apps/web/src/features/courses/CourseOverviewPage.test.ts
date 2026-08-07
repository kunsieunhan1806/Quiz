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
    vi.mocked(fetch).mockResolvedValueOnce(json({ courseId: 'hsk1', version: 1, title: 'HSK 1', lessons: [], checkpoints: [] }))
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/courses/:courseId', name: 'course-overview', component: CourseOverviewPage },
      { path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: { template: '<div />' } },
    ] })
    router.addRoute({ path: '/courses', name: 'courses', component: { template: '<div />' } })
    await router.push('/courses/hsk1')
    const wrapper = mount(CourseOverviewPage, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.findAll('[data-testid^="roadmap-stage-"]')).toHaveLength(3)
    expect(wrapper.findAll('[data-testid^="lesson-card-"]')).toHaveLength(15)
    expect(wrapper.get('[data-testid="lesson-card-1"]').attributes('href')).toBe('/courses/hsk1/lessons/hsk1-lesson-01')
    expect(wrapper.findAll('[data-testid="coming-soon"]')).toHaveLength(14)
    expect(wrapper.findAll('button[disabled], a[disabled]')).toHaveLength(0)
  })
})
