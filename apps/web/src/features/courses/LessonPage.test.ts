import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LessonPage from './LessonPage.vue'
import { useAuthStore } from '../auth/auth.store'
import { useCourseStore } from './course.store'
import LessonAssessmentStep from './components/LessonAssessmentStep.vue'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const progress = (stepId: string, revision = 0) => ({ courseId: 'hsk1', courseVersion: 1, enrollment: { id: '10000000-0000-4000-8101-000000000002', status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-01', currentStepId: stepId, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null }, lessons: [{ lessonId: 'hsk1-lesson-01', status: 'IN_PROGRESS', currentStepId: stepId, latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }], serverNow: '2026-08-08T00:00:00.000Z' })
const steps = ['Khởi động', 'Từ vựng', 'Hội thoại', 'Ngữ âm', 'Phát âm', 'Kiểm tra'].map((title, index) => ({ id: `step-${index}`, type: 'OVERVIEW', title, body: 'Nội dung', audio: [] }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

const userB = { id: '10000000-0000-4000-8000-000000000002', email: 'lan@example.com', displayName: 'Lan', timezone: 'Asia/Bangkok' }
const sessionAId = '40000000-0000-4000-8000-000000000001'
const sessionBId = '40000000-0000-4000-8000-000000000002'
const attemptAId = '50000000-0000-4000-8000-000000000001'
const optionAId = '60000000-0000-4000-8000-000000000001'
const optionBId = '60000000-0000-4000-8000-000000000002'
const questionId = '70000000-0000-4000-8000-000000000001'

function lesson(courseId: string, lessonId: string, label: string, type: 'OVERVIEW' | 'ASSESSMENT' = 'OVERVIEW') {
  const step = { id: `${lessonId}-step`, type, title: `${label} step`, ...(type === 'OVERVIEW' ? { body: `${label} body` } : {}), audio: [] }
  return { courseId, courseVersion: 1, lesson: { id: lessonId, order: 1, titleZh: label, titleVi: label, description: `${label} description`, deck: { id: '10000000-0000-4000-8101-000000000001', title: label, description: '', cards: [] }, steps: [step], assessment: { questionCount: 1, kinds: ['READING'] } } }
}

function routeProgress(courseId: string, lessonId: string, revision: number) {
  const stepId = `${lessonId}-step`
  return { courseId, courseVersion: 1, enrollment: { id: '10000000-0000-4000-8101-000000000002', status: 'IN_PROGRESS', currentLessonId: lessonId, currentStepId: stepId, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null }, lessons: [{ lessonId, status: 'IN_PROGRESS', currentStepId: stepId, latestScore: null, bestScore: null, attemptCount: 0, studySeconds: 0, revision, startedAt: '2026-08-08T00:00:00.000Z', completedAt: null, steps: [] }], serverNow: '2026-08-08T00:00:00.000Z' }
}

function session(id: string, userId: string) { return { id, userId, deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 } }
function attempt(courseId: string, lessonId: string, attemptId = attemptAId, selectedOptionId: string | null = null, revision = 0) { return { attemptId, courseId, courseVersion: 1, lessonId, checkpointId: null, kind: 'LESSON', status: 'IN_PROGRESS', revision, startedAt: '2026-08-08T00:00:00.000Z', submittedAt: null, questions: [{ id: questionId, index: 0, kind: 'LISTENING', prompt: 'A?', audio: [{ id: 'workbook-04', url: '/course-media/hsk1/workbook/01-04.mp3' }], options: [{ id: optionAId, text: 'A' }, { id: optionBId, text: 'B' }], selectedOptionId, revision }], serverNow: '2026-08-08T00:00:00.000Z' } }
function result() { return { attemptId: attemptAId, status: 'SUBMITTED', submittedAt: '2026-08-08T00:01:00.000Z', questions: [{ ...attempt('course-a', 'lesson-a').questions[0], correctOptionId: optionAId, explanation: 'Because A.', isCorrect: false }], serverNow: '2026-08-08T00:01:00.000Z', score: 0, lessonStatus: 'NEEDS_REVIEW' } }

async function mountLesson(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: LessonPage }, { path: '/courses/:courseId', name: 'course-overview', component: { template: '<div data-testid="overview-route" />' } }] })
  await router.push(path)
  const wrapper = mount(LessonPage, { global: { plugins: [router] } })
  await flushPromises()
  return { router, wrapper, store: useCourseStore() }
}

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

  it('renders listening audio returned when the assessment starts', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/course-a/lessons/lesson-a') return json(lesson('course-a', 'lesson-a', 'Assessment A', 'ASSESSMENT'))
      if (path === '/api/v1/courses/course-a/progress') return json(routeProgress('course-a', 'lesson-a', 0))
      if (path === '/api/v1/study/sessions') return json(session(sessionAId, useAuthStore().user!.id))
      if (path === '/api/v1/courses/course-a/lessons/lesson-a/assessments') return json(attempt('course-a', 'lesson-a'))
      throw new Error(`Unhandled request: ${path}`)
    })
    const { wrapper } = await mountLesson('/courses/course-a/lessons/lesson-a')

    wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await flushPromises()

    expect(wrapper.findAll('[data-testid="audio-track"]')).toHaveLength(1)
    expect(wrapper.get('[aria-label="Phát âm thanh"]').attributes('type')).toBe('button')
  })

  it('re-enters without auto-starting and restores the canonical attempt with its saved answer', async () => {
    let persistedAttempt = attempt('course-a', 'lesson-a')
    let startRequests = 0
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/course-a/lessons/lesson-a') return json(lesson('course-a', 'lesson-a', 'Assessment A', 'ASSESSMENT'))
      if (path === '/api/v1/courses/course-a/progress') return json(routeProgress('course-a', 'lesson-a', 0))
      if (path === '/api/v1/study/sessions') return json(session(sessionAId, useAuthStore().user!.id))
      if (path === '/api/v1/courses/course-a/lessons/lesson-a/assessments') { startRequests += 1; return json(persistedAttempt) }
      if (path === `/api/v1/course-assessments/${attemptAId}/answers/0`) {
        persistedAttempt = {
          ...persistedAttempt,
          revision: 1,
          questions: [{ ...persistedAttempt.questions[0]!, selectedOptionId: optionAId, revision: 1 }],
        }
        return json({ attemptId: attemptAId, questionIndex: 0, selectedOptionId: optionAId, revision: 1, answeredAt: '2026-08-08T00:00:01.000Z', serverNow: '2026-08-08T00:00:01.000Z' })
      }
      throw new Error(`Unhandled request: ${path}`)
    })

    const firstVisit = await mountLesson('/courses/course-a/lessons/lesson-a')
    expect(firstVisit.wrapper.findComponent(LessonAssessmentStep).get('button').text()).toBe('Bắt đầu hoặc tiếp tục kiểm tra')
    firstVisit.wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await flushPromises()
    await firstVisit.wrapper.findAll('input[type="radio"]')[0]!.trigger('click')
    await flushPromises()
    expect(persistedAttempt.questions[0]!.selectedOptionId).toBe(optionAId)
    firstVisit.wrapper.unmount()

    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = { id: '10000000-0000-4000-8000-000000000001', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }
    auth.accessToken = 'token'
    const secondVisit = await mountLesson('/courses/course-a/lessons/lesson-a')
    expect(startRequests).toBe(1)
    expect(secondVisit.wrapper.find('input[type="radio"]').exists()).toBe(false)
    expect(secondVisit.wrapper.findComponent(LessonAssessmentStep).get('button').text()).toBe('Bắt đầu hoặc tiếp tục kiểm tra')

    secondVisit.wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await flushPromises()

    expect(startRequests).toBe(2)
    expect(secondVisit.store.assessment).toMatchObject({ attemptId: attemptAId, revision: 1 })
    expect((secondVisit.wrapper.findAll('input[type="radio"]')[0]!.element as HTMLInputElement).checked).toBe(true)
  })

  it.each(['resolve', 'reject'] as const)('discards a deferred assessment start after route replacement on late %s', async (settlement) => {
    const pendingStart = deferred<Response>()
    let sessionStarts = 0
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/course-a/lessons/lesson-a') return json(lesson('course-a', 'lesson-a', 'Assessment A', 'ASSESSMENT'))
      if (path === '/api/v1/courses/course-a/progress') return json(routeProgress('course-a', 'lesson-a', 0))
      if (path === '/api/v1/courses/course-a/lessons/lesson-a/assessments') return pendingStart.promise
      if (path === '/api/v1/courses/course-b/lessons/lesson-b') return json(lesson('course-b', 'lesson-b', 'Lesson B'))
      if (path === '/api/v1/courses/course-b/progress') return json(routeProgress('course-b', 'lesson-b', 7))
      if (path === '/api/v1/study/sessions') return json(session(++sessionStarts === 1 ? sessionAId : sessionBId, useAuthStore().user!.id))
      throw new Error(`Unhandled request: ${path}`)
    })
    const { router, wrapper, store } = await mountLesson('/courses/course-a/lessons/lesson-a')
    wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith('/lesson-a/assessments'))).toBe(true))
    const startCall = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith('/lesson-a/assessments'))

    await router.push('/courses/course-b/lessons/lesson-b')
    await flushPromises()
    expect(startCall?.[1]?.signal?.aborted).toBe(true)
    expect(store.lesson?.lesson.id).toBe('lesson-b')
    expect(store.loading).toBe(false)

    if (settlement === 'resolve') pendingStart.resolve(json(attempt('course-a', 'lesson-a')))
    else pendingStart.reject(new Error('late route-A assessment start failure'))
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/courses/course-b/lessons/lesson-b')
    expect(store.lesson?.lesson.id).toBe('lesson-b')
    expect(store.assessment).toBeNull()
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('suppresses a pending answer failure after a route change invalidates the attempt', async () => {
    const pendingAnswer = deferred<Response>()
    let sessionStarts = 0
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/course-a/lessons/lesson-a') return json(lesson('course-a', 'lesson-a', 'Assessment A', 'ASSESSMENT'))
      if (path === '/api/v1/courses/course-a/progress') return json(routeProgress('course-a', 'lesson-a', 0))
      if (path === '/api/v1/courses/course-a/lessons/lesson-a/assessments') return json(attempt('course-a', 'lesson-a'))
      if (path === `/api/v1/course-assessments/${attemptAId}/answers/0`) return pendingAnswer.promise
      if (path === '/api/v1/courses/course-b/lessons/lesson-b') return json(lesson('course-b', 'lesson-b', 'Lesson B'))
      if (path === '/api/v1/courses/course-b/progress') return json(routeProgress('course-b', 'lesson-b', 0))
      if (path === '/api/v1/study/sessions') return json(session(++sessionStarts === 1 ? sessionAId : sessionBId, useAuthStore().user!.id))
      throw new Error(`Unhandled request: ${path}`)
    })
    const { router, wrapper } = await mountLesson('/courses/course-a/lessons/lesson-a')
    wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await flushPromises()
    await wrapper.findAll('input[type="radio"]')[0]!.setValue(true)

    await router.push('/courses/course-b/lessons/lesson-b')
    await flushPromises()
    pendingAnswer.resolve(new Response(JSON.stringify({ error: { code: 'REQUEST_FAILED' } }), { status: 500, headers: { 'content-type': 'application/json' } }))
    await flushPromises()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('clears a settled action error when a different route owns the reused lesson page', async () => {
    let sessionStarts = 0
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/course-a/lessons/lesson-a') return json(lesson('course-a', 'lesson-a', 'Assessment A', 'ASSESSMENT'))
      if (path === '/api/v1/courses/course-a/progress') return json(routeProgress('course-a', 'lesson-a', 0))
      if (path === '/api/v1/courses/course-a/lessons/lesson-a/assessments') return new Response(JSON.stringify({ error: { code: 'REQUEST_FAILED' } }), { status: 500, headers: { 'content-type': 'application/json' } })
      if (path === '/api/v1/courses/course-b/lessons/lesson-b') return json(lesson('course-b', 'lesson-b', 'Lesson B'))
      if (path === '/api/v1/courses/course-b/progress') return json(routeProgress('course-b', 'lesson-b', 4))
      if (path === '/api/v1/study/sessions') return json(session(++sessionStarts === 1 ? sessionAId : sessionBId, useAuthStore().user!.id))
      throw new Error(`Unhandled request: ${path}`)
    })
    const { router, wrapper } = await mountLesson('/courses/course-a/lessons/lesson-a')

    wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)

    await router.push('/courses/course-b/lessons/lesson-b')
    await flushPromises()

    expect(wrapper.get('#lesson-title').text()).toBe('Lesson B')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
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

  it('shows pending sync after an offline step save and saved after the online queue flushes', async () => {
    const lessonSteps = [{ id: 'hsk1-lesson-01-step-overview', type: 'OVERVIEW', title: 'Khởi động', body: 'Nội dung', audio: [] }]
    const saved = progress(lessonSteps[0]!.id, 1)
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ courseId: 'hsk1', courseVersion: 1, lesson: { id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào', description: '...', deck: { id: '10000000-0000-4000-8101-000000000001', title: 'HSK 1', description: '', cards: [] }, steps: lessonSteps, assessment: { questionCount: 1, kinds: ['READING'] } } }))
      .mockResolvedValueOnce(json(progress(lessonSteps[0]!.id)))
      .mockResolvedValueOnce(json({ id: sessionAId, userId: useAuthStore().user!.id, deckId: null, mode: 'COURSE', startedAt: '2026-08-08T00:00:00.000Z', endedAt: null, completedItems: 0 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json(saved))
    const { wrapper, store } = await mountLesson('/courses/hsk1/lessons/hsk1-lesson-01')

    const completeButton = wrapper.findAll('button').find((button) => button.text() === 'Hoàn thành bước')
    expect(completeButton).toBeDefined()
    await completeButton!.trigger('click')
    await flushPromises()
    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input))).toEqual([
      '/api/v1/courses/hsk1/lessons/hsk1-lesson-01',
      '/api/v1/courses/hsk1/progress',
      '/api/v1/study/sessions',
      '/api/v1/courses/hsk1/lessons/hsk1-lesson-01/steps/hsk1-lesson-01-step-overview/progress',
    ])
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(store.syncStatus).toBe('PENDING')
    expect(wrapper.get('[role="status"]').text()).toBe('Đang chờ đồng bộ')

    await store.flushPending('hsk1')
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toBe('Đã lưu tiến độ')
  })

  it.each(['resolve', 'reject'] as const)('discards a deferred route-A save %s after route B owns the workspace', async (settlement) => {
    const pendingSave = deferred<Response>()
    const completionPaths: string[] = []
    let sessionStarts = 0
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/course-a/lessons/lesson-a') return json(lesson('course-a', 'lesson-a', 'Lesson A'))
      if (path === '/api/v1/courses/course-a/progress') return json(routeProgress('course-a', 'lesson-a', 1))
      if (path.includes('/courses/course-a/lessons/lesson-a/steps/')) return pendingSave.promise
      if (path === '/api/v1/courses/course-b/lessons/lesson-b') return json(lesson('course-b', 'lesson-b', 'Lesson B'))
      if (path === '/api/v1/courses/course-b/progress') return json(routeProgress('course-b', 'lesson-b', 7))
      if (path === '/api/v1/study/sessions') return json(session(++sessionStarts === 1 ? sessionAId : sessionBId, useAuthStore().user!.id))
      if (path.endsWith('/complete')) { completionPaths.push(path); return json({ ...session(sessionBId, useAuthStore().user!.id), endedAt: '2026-08-08T00:02:00.000Z' }) }
      throw new Error(`Unhandled request: ${path}`)
    })
    const { router, wrapper, store } = await mountLesson('/courses/course-a/lessons/lesson-a')

    await wrapper.get('[data-testid="save-and-exit"]').trigger('click')
    await router.push('/courses/course-b/lessons/lesson-b')
    await flushPromises()
    expect(store.courseSession?.id).toBe(sessionBId)

    if (settlement === 'resolve') pendingSave.resolve(json(routeProgress('course-a', 'lesson-a', 99)))
    else pendingSave.reject(new Error('late route-A failure'))
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/courses/course-b/lessons/lesson-b')
    expect(store.lesson?.lesson.id).toBe('lesson-b')
    expect(store.progress?.courseId).toBe('course-b')
    expect(store.progress?.lessons[0]?.revision).toBe(7)
    expect(store.courseSession?.id).toBe(sessionBId)
    expect(store.assessment).toBeNull()
    expect(store.assessmentResult).toBeNull()
    expect(completionPaths).toEqual([])
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('does not publish or complete a deferred route-A assessment after route B loads', async () => {
    const pendingSubmit = deferred<Response>()
    const completionPaths: string[] = []
    let sessionStarts = 0
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/course-a/lessons/lesson-a') return json(lesson('course-a', 'lesson-a', 'Assessment A', 'ASSESSMENT'))
      if (path === '/api/v1/courses/course-a/progress') return json(routeProgress('course-a', 'lesson-a', 1))
      if (path === '/api/v1/courses/course-a/lessons/lesson-a/assessments') return json(attempt('course-a', 'lesson-a'))
      if (path === `/api/v1/course-assessments/${attemptAId}/submit`) return pendingSubmit.promise
      if (path === '/api/v1/courses/course-b/lessons/lesson-b') return json(lesson('course-b', 'lesson-b', 'Lesson B'))
      if (path === '/api/v1/courses/course-b/progress') return json(routeProgress('course-b', 'lesson-b', 8))
      if (path === '/api/v1/study/sessions') return json(session(++sessionStarts === 1 ? sessionAId : sessionBId, useAuthStore().user!.id))
      if (path.endsWith('/complete')) { completionPaths.push(path); return json({ ...session(sessionBId, useAuthStore().user!.id), endedAt: '2026-08-08T00:02:00.000Z' }) }
      throw new Error(`Unhandled request: ${path}`)
    })
    const { router, wrapper, store } = await mountLesson('/courses/course-a/lessons/lesson-a')
    wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await flushPromises()
    wrapper.findComponent(LessonAssessmentStep).vm.$emit('submit')
    await router.push('/courses/course-b/lessons/lesson-b')
    await flushPromises()

    pendingSubmit.resolve(json(result()))
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/courses/course-b/lessons/lesson-b')
    expect(store.lesson?.lesson.id).toBe('lesson-b')
    expect(store.progress?.courseId).toBe('course-b')
    expect(store.courseSession?.id).toBe(sessionBId)
    expect(store.assessment).toBeNull()
    expect(store.assessmentResult).toBeNull()
    expect(completionPaths).toEqual([])
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('uses only token B when public login reloads B and discards user A deferred work', async () => {
    const pendingSubmit = deferred<Response>()
    const workspaceRequests: Array<{ path: string; authorization: string | null }> = []
    let lessonLoads = 0
    let progressLoads = 0
    let sessionStarts = 0
    let switchingToB = false
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input)
      if (switchingToB && (path.startsWith('/api/v1/courses/') || path.startsWith('/api/v1/study/'))) {
        workspaceRequests.push({ path, authorization: new Headers(init?.headers).get('authorization') })
      }
      if (path === '/api/v1/auth/login') { switchingToB = true; return json({ accessToken: 'token-b', user: userB }) }
      if (path === '/api/v1/auth/refresh') return json({ accessToken: 'token-b-refreshed', user: userB })
      if (path === '/api/v1/courses/course-a/lessons/lesson-a') return json(lesson('course-a', 'lesson-a', ++lessonLoads === 1 ? 'User A lesson' : 'User B lesson', lessonLoads === 1 ? 'ASSESSMENT' : 'OVERVIEW'))
      if (path === '/api/v1/courses/course-a/progress') return json(routeProgress('course-a', 'lesson-a', ++progressLoads))
      if (path === '/api/v1/courses/course-a/lessons/lesson-a/assessments') return json(attempt('course-a', 'lesson-a'))
      if (path === `/api/v1/course-assessments/${attemptAId}/submit`) return pendingSubmit.promise
      if (path === '/api/v1/study/sessions') { const current = useAuthStore().user!; return json(session(++sessionStarts === 1 ? sessionAId : sessionBId, current.id)) }
      if (path.endsWith('/complete')) throw new Error(`stale completion: ${path}`)
      throw new Error(`Unhandled request: ${path}`)
    })
    useAuthStore().accessToken = 'token-a'
    const { router, wrapper, store } = await mountLesson('/courses/course-a/lessons/lesson-a')
    wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await flushPromises()
    wrapper.findComponent(LessonAssessmentStep).vm.$emit('submit')

    const auth = useAuthStore()
    await auth.login({ email: userB.email, password: 'correct-password' })
    await flushPromises()
    expect(store.courseSession?.id).toBe(sessionBId)
    await auth.refresh()
    await flushPromises()
    expect(auth.accessToken).toBe('token-b-refreshed')
    expect(workspaceRequests).toHaveLength(3)
    pendingSubmit.resolve(json(result()))
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/courses/course-a/lessons/lesson-a')
    expect(store.lesson?.lesson.titleVi).toBe('User B lesson')
    expect(store.progress?.lessons[0]?.revision).toBe(2)
    expect(store.courseSession?.id).toBe(sessionBId)
    expect(store.assessment).toBeNull()
    expect(store.assessmentResult).toBeNull()
    expect(workspaceRequests).toHaveLength(3)
    expect(workspaceRequests.map(({ path }) => path)).toEqual([
      '/api/v1/courses/course-a/lessons/lesson-a',
      '/api/v1/courses/course-a/progress',
      '/api/v1/study/sessions',
    ])
    expect(workspaceRequests.every(({ authorization }) => authorization === 'Bearer token-b')).toBe(true)
    expect(workspaceRequests.some(({ authorization }) => authorization === 'Bearer token-a')).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('silently discards a rejected submit after its assessment attempt is cleared', async () => {
    const pendingSubmit = deferred<Response>()
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/course-a/lessons/lesson-a') return json(lesson('course-a', 'lesson-a', 'Assessment A', 'ASSESSMENT'))
      if (path === '/api/v1/courses/course-a/progress') return json(routeProgress('course-a', 'lesson-a', 1))
      if (path === '/api/v1/courses/course-a/lessons/lesson-a/assessments') return json(attempt('course-a', 'lesson-a'))
      if (path === `/api/v1/course-assessments/${attemptAId}/submit`) return pendingSubmit.promise
      if (path === '/api/v1/study/sessions') return json(session(sessionAId, useAuthStore().user!.id))
      throw new Error(`Unhandled request: ${path}`)
    })
    const { wrapper, store } = await mountLesson('/courses/course-a/lessons/lesson-a')
    wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await flushPromises()
    wrapper.findComponent(LessonAssessmentStep).vm.$emit('submit')
    store.clearAssessment()

    pendingSubmit.resolve(new Response(JSON.stringify({ error: { code: 'REQUEST_FAILED' } }), { status: 500, headers: { 'content-type': 'application/json' } }))
    await flushPromises()

    expect(store.assessment).toBeNull()
    expect(store.assessmentResult).toBeNull()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})
