import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LessonPage from './LessonPage.vue'
import { useAuthStore } from '../auth/auth.store'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const steps = ['Khởi động', 'Từ vựng', 'Hội thoại', 'Ngữ âm', 'Phát âm', 'Kiểm tra'].map((title, index) => ({ id: `step-${index}`, type: 'OVERVIEW', title, body: 'Nội dung', audioAssetIds: [] }))

describe('LessonPage', () => {
  beforeEach(() => { setActivePinia(createPinia()); const auth = useAuthStore(); auth.user = { id: '10000000-0000-4000-8000-000000000001', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }; auth.accessToken = 'token'; vi.stubGlobal('fetch', vi.fn()) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('loads Lesson 1 and lists its six step labels in the lesson landmark', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ courseId: 'hsk1', courseVersion: 1, lesson: { id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào', description: '...', deck: { id: 'deck-1', title: 'HSK 1', description: '', cards: [] }, steps, assessment: { questionCount: 1, kinds: ['READING'] } } }))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: LessonPage }] })
    router.addRoute({ path: '/courses/:courseId', name: 'course-overview', component: { template: '<div />' } })
    await router.push('/courses/hsk1/lessons/hsk1-lesson-01')
    const wrapper = mount(LessonPage, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.get('main[aria-labelledby="lesson-title"]').text()).toContain('Bài 1')
    expect(wrapper.findAll('[data-testid="lesson-step-label"]')).toHaveLength(6)
  })
})
