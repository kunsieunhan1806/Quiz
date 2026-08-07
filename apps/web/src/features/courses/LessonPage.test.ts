import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LessonPage from './LessonPage.vue'
import { useAuthStore } from '../auth/auth.store'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const progress = (stepId: string, revision = 0) => ({ courseId: 'hsk1', courseVersion: 1, enrollment: { id: '10000000-0000-4000-8101-000000000002', status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-01', currentStepId: stepId, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null }, lessons: [{ lessonId: 'hsk1-lesson-01', status: 'IN_PROGRESS', currentStepId: stepId, latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }], serverNow: '2026-08-08T00:00:00.000Z' })
const steps = ['Khởi động', 'Từ vựng', 'Hội thoại', 'Ngữ âm', 'Phát âm', 'Kiểm tra'].map((title, index) => ({ id: `step-${index}`, type: 'OVERVIEW', title, body: 'Nội dung', audio: [] }))

describe('LessonPage', () => {
  beforeEach(() => { setActivePinia(createPinia()); const auth = useAuthStore(); auth.user = { id: '10000000-0000-4000-8000-000000000001', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }; auth.accessToken = 'token'; vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ id: '40000000-0000-4000-8000-000000000001', userId: auth.user.id, deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 }))) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('loads Lesson 1 and lists its six step labels in the lesson landmark', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ courseId: 'hsk1', courseVersion: 1, lesson: { id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào', description: '...', deck: { id: 'deck-1', title: 'HSK 1', description: '', cards: [] }, steps, assessment: { questionCount: 1, kinds: ['READING'] } } }))
    vi.mocked(fetch).mockResolvedValueOnce(json(progress('step-0')))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: LessonPage }] })
    router.addRoute({ path: '/courses/:courseId', name: 'course-overview', component: { template: '<div />' } })
    await router.push('/courses/hsk1/lessons/hsk1-lesson-01')
    const wrapper = mount(LessonPage, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.get('main[aria-labelledby="lesson-title"]').text()).toContain('Bài 1')
    expect(wrapper.findAll('[data-testid="lesson-step-label"]')).toHaveLength(6)
  })

  it('starts one owned COURSE session after lesson and progress load', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ courseId: 'hsk1', courseVersion: 1, lesson: { id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào', description: '...', deck: { id: '10000000-0000-4000-8101-000000000001', title: 'HSK 1', description: '', cards: [] }, steps: [steps[0]], assessment: { questionCount: 1, kinds: ['READING'] } } }))
      .mockResolvedValueOnce(json(progress('step-0')))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: LessonPage }, { path: '/courses/:courseId', name: 'course-overview', component: { template: '<div />' } }] })
    await router.push('/courses/hsk1/lessons/hsk1-lesson-01')
    mount(LessonPage, { global: { plugins: [router] } })
    await flushPromises()

    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === '/api/v1/study/sessions')).toHaveLength(1)
  })

  it('keeps the main landmark labelled while the lesson is loading or retryable', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'NETWORK_ERROR' } }), { status: 500, headers: { 'content-type': 'application/json' } }))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: LessonPage }] })
    router.addRoute({ path: '/courses/:courseId', name: 'course-overview', component: { template: '<div />' } })
    await router.push('/courses/hsk1/lessons/hsk1-lesson-01')
    const wrapper = mount(LessonPage, { global: { plugins: [router] } })
    expect(wrapper.get('main').attributes('aria-labelledby')).toBe('lesson-title')
    expect(wrapper.find('#lesson-title').exists()).toBe(true)
    await flushPromises()
    expect(wrapper.get('#lesson-title').text()).toContain('Bài học')
    expect(wrapper.get('[role="alert"]')).toBeTruthy()
  })

  it('saves the exact current step before leaving', async () => {
    const lessonSteps = [{ id: 'hsk1-lesson-01-step-overview', type: 'OVERVIEW', title: 'Khởi động', body: 'Nội dung', audio: [] }]
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ courseId: 'hsk1', courseVersion: 1, lesson: { id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào', description: '...', deck: { id: '10000000-0000-4000-8101-000000000001', title: 'HSK 1', description: '', cards: [] }, steps: lessonSteps, assessment: { questionCount: 1, kinds: ['READING'] } } }))
      .mockResolvedValueOnce(json({ courseId: 'hsk1', courseVersion: 1, enrollment: { id: '10000000-0000-4000-8101-000000000002', status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-01', currentStepId: lessonSteps[0].id, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null }, lessons: [{ lessonId: 'hsk1-lesson-01', status: 'IN_PROGRESS', currentStepId: lessonSteps[0].id, latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 4, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }], serverNow: '2026-08-08T00:00:00.000Z' }))
      .mockResolvedValueOnce(json({ id: '40000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000001', deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 }))
      .mockResolvedValueOnce(json({ courseId: 'hsk1', courseVersion: 1, enrollment: { id: '10000000-0000-4000-8101-000000000002', status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-01', currentStepId: lessonSteps[0].id, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null }, lessons: [{ lessonId: 'hsk1-lesson-01', status: 'IN_PROGRESS', currentStepId: lessonSteps[0].id, latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision: 5, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }], serverNow: '2026-08-08T00:00:00.000Z' }))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: LessonPage }, { path: '/courses/:courseId', name: 'course-overview', component: { template: '<div />' } }] })
    await router.push('/courses/hsk1/lessons/hsk1-lesson-01')
    const wrapper = mount(LessonPage, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.get('[data-testid="save-and-exit"]').trigger('click')
    await flushPromises()

    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).includes('/steps/hsk1-lesson-01-step-overview/progress') && String(init?.body).includes('"expectedRevision":4'))).toBe(true)
    expect(router.currentRoute.value.name).toBe('course-overview')
  })
})
