import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CourseListPage from './CourseListPage.vue'
import { useAuthStore } from '../auth/auth.store'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('CourseListPage', () => {
  beforeEach(() => { setActivePinia(createPinia()); const auth = useAuthStore(); auth.user = { id: '10000000-0000-4000-8000-000000000001', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }; auth.accessToken = 'token'; vi.stubGlobal('fetch', vi.fn()) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  async function mountPage() {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/courses', name: 'courses', component: CourseListPage },
      { path: '/courses/:courseId', name: 'course-overview', component: { template: '<div />' } },
    ] })
    await router.push('/courses')
    return mount(CourseListPage, { global: { plugins: [router] } })
  }

  it('shows an accessible loading state then links each available course', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ courses: [{ id: 'hsk1', version: 1, title: 'HSK 1', lessonCount: 15 }] }))
    const wrapper = await mountPage()
    expect(wrapper.get('[role="status"]').text()).toContain('Đang tải')
    await flushPromises()
    expect(wrapper.get('[data-testid="course-card-hsk1"]').attributes('href')).toBe('/courses/hsk1')
  })

  it('offers a retry after a catalog failure and explains an empty catalog', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ error: { code: 'NETWORK_ERROR' } }, 500)).mockResolvedValueOnce(json({ courses: [] }))
    const wrapper = await mountPage()
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Không thể tải')
    await wrapper.get('[data-testid="course-list-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Chưa có khóa học')
  })
})
