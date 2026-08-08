import { flushPromises, mount } from '@vue/test-utils'
import type { CourseAssessmentResultResponse } from '@hanzi/shared'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CheckpointPage from './CheckpointPage.vue'
import LessonAssessmentStep from './components/LessonAssessmentStep.vue'
import { useAuthStore } from '../auth/auth.store'
import { useCourseStore } from './course.store'

const instant = '2026-08-08T00:00:00.000Z'
const attemptId = '50000000-0000-4000-8000-000000000001'
const sessionId = '40000000-0000-4000-8000-000000000001'
const lessons = Array.from({ length: 15 }, (_, index) => ({ id: `hsk1-lesson-${String(index + 1).padStart(2, '0')}`, order: index + 1, titleZh: `第${index + 1}`, titleVi: `Bài ${index + 1}`, description: `Nội dung ${index + 1}` }))
const checkpoints = [5, 10, 15].map((lastLesson, index) => ({ id: `hsk1-checkpoint-0${index + 1}`, order: index + 1, titleVi: `Checkpoint ${index + 1}`, description: `Bài 1-${lastLesson}`, lessonIds: lessons.slice(0, lastLesson).map((lesson) => lesson.id), questionCount: 20, kinds: ['READING'] }))
const course = { courseId: 'hsk1', version: 1, title: 'HSK 1', lessons, stages: [{ id: 'all', order: 1, titleVi: 'HSK 1', lessons: lessons.map(({ description: _, ...lesson }) => ({ ...lesson, available: true })) }], checkpoints }

function checkpointProgress(overrides: Partial<{ checkpointId: string; state: string; latestScore: number | null; bestScore: number | null; attemptCount: number; latestSubmittedAttemptId: string | null; latestStartedAt: string | null; latestSubmittedAt: string | null }> = {}) {
  return {
    checkpointId: 'hsk1-checkpoint-03', state: 'NOT_STARTED', latestScore: null, bestScore: null,
    attemptCount: 0, latestSubmittedAttemptId: null, latestStartedAt: null, latestSubmittedAt: null,
    ...overrides,
  }
}

function progress(summary = checkpointProgress()) {
  return {
    courseId: 'hsk1', courseVersion: 1,
    enrollment: { id: '10000000-0000-4000-8000-000000000010', status: 'IN_PROGRESS', currentLessonId: 'hsk1-lesson-03', currentStepId: 'hsk1-lesson-03-step-overview', startedAt: instant, completedAt: null },
    lessons: [{ lessonId: 'hsk1-lesson-03', status: 'IN_PROGRESS', currentStepId: 'hsk1-lesson-03-step-overview', latestScore: 42, bestScore: 42, attemptCount: 1, studySeconds: 0, revision: 1, startedAt: instant, completedAt: null, steps: [] }],
    checkpoints: [checkpointProgress({ checkpointId: 'hsk1-checkpoint-01' }), checkpointProgress({ checkpointId: 'hsk1-checkpoint-02' }), summary],
    serverNow: instant,
  }
}

function result() {
  const question = (index: number, lessonId: string, isCorrect: boolean) => ({
    id: `70000000-0000-4000-8000-00000000000${index + 1}`, index, lessonId, kind: 'READING', prompt: `Câu ${index + 1}`, audio: [],
    options: [{ id: `60000000-0000-4000-8000-00000000000${index + 1}`, text: 'A' }, { id: `61000000-0000-4000-8000-00000000000${index + 1}`, text: 'B' }],
    selectedOptionId: `60000000-0000-4000-8000-00000000000${index + 1}`, revision: 1,
    correctOptionId: `61000000-0000-4000-8000-00000000000${index + 1}`, explanation: 'Giải thích.', isCorrect,
  })
  return { attemptId, status: 'SUBMITTED', score: 69, lessonStatus: 'NEEDS_REVIEW', submittedAt: instant, questions: [question(0, 'hsk1-lesson-14', false), question(1, 'hsk1-lesson-02', false), question(2, 'hsk1-lesson-14', false), question(3, 'hsk1-lesson-03', true)], serverNow: instant }
}

function attempt(checkpointId = 'hsk1-checkpoint-03') {
  return { attemptId, courseId: 'hsk1', courseVersion: 1, lessonId: null, checkpointId, kind: 'CHECKPOINT', status: 'IN_PROGRESS', revision: 0, startedAt: instant, submittedAt: null, questions: [{ id: '70000000-0000-4000-8000-000000000001', index: 0, lessonId: 'hsk1-lesson-01', kind: 'READING', prompt: 'Chọn đáp án.', audio: [], options: [{ id: '60000000-0000-4000-8000-000000000001', text: 'A' }, { id: '60000000-0000-4000-8000-000000000002', text: 'B' }], selectedOptionId: null, revision: 0 }], serverNow: instant }
}

function session(userId: string) { return { id: sessionId, userId, deckId: null, mode: 'COURSE', startedAt: instant, endedAt: null, completedItems: 0 } }
function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }
function apiError(status: number, code: string) { return json({ error: { code, message: code, requestId: 'request-1' } }, status) }
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (cause: unknown) => void; const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail }); return { promise, resolve, reject } }

async function mountCheckpoint(path = '/courses/hsk1/checkpoints/hsk1-checkpoint-03') {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/courses/:courseId/checkpoints/:checkpointId', name: 'course-checkpoint', component: CheckpointPage },
    { path: '/courses/:courseId/lessons/:lessonId', name: 'course-lesson', component: { template: '<div />' } },
    { path: '/courses/:courseId', name: 'course-overview', component: { template: '<div />' } },
  ] })
  await router.push(path)
  const wrapper = mount(CheckpointPage, { global: { plugins: [router] } })
  await flushPromises()
  return { router, wrapper, store: useCourseStore() }
}

describe('CheckpointPage', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = { id: '10000000-0000-4000-8000-000000000001', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }
    auth.accessToken = 'token'
    vi.stubGlobal('fetch', vi.fn())
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('reloads the latest submitted result, bounded score history, and ordered weak lesson links without changing lesson score', async () => {
    const summary = checkpointProgress({ state: 'NEEDS_REVIEW', latestScore: 69, bestScore: 84, attemptCount: 3, latestSubmittedAttemptId: attemptId, latestStartedAt: instant, latestSubmittedAt: instant })
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/hsk1') return json(course)
      if (path === '/api/v1/courses/hsk1/progress') return json(progress(summary))
      if (path === `/api/v1/course-assessments/${attemptId}/result`) return json(result())
      throw new Error(`Unexpected request: ${path}`)
    })

    const { wrapper, store } = await mountCheckpoint()

    expect(wrapper.get('main').attributes('aria-labelledby')).toBe('checkpoint-title')
    expect(wrapper.findAll('h1')).toHaveLength(1)
    expect(wrapper.get('[data-testid="checkpoint-history"]').text()).toContain('Gần nhất: 69%')
    expect(wrapper.get('[data-testid="checkpoint-history"]').text()).toContain('Tốt nhất: 84%')
    expect(wrapper.get('[data-testid="checkpoint-history"]').text()).toContain('3 lượt đã nộp')
    const weakLinks = wrapper.findAll('[data-testid="weak-lesson-link"]')
    expect(weakLinks.map((link) => link.attributes('href'))).toEqual(['/courses/hsk1/lessons/hsk1-lesson-02', '/courses/hsk1/lessons/hsk1-lesson-14'])
    expect(store.progress?.lessons[0]?.latestScore).toBe(42)
    expect(wrapper.get('[data-testid="assessment-result"]').text()).toContain('69%')
    expect(wrapper.get('[data-testid="assessment-review"]').text()).toContain('Giải thích.')
  })

  it('renders returned listening audio when reviewing a persisted result without an active attempt', () => {
    const persisted = result() as CourseAssessmentResultResponse
    persisted.questions[0]!.audio = [{ id: 'hsk1-audio-workbook-01-04', url: '/course-media/hsk1/workbook/01-04.mp3' }]

    const wrapper = mount(LessonAssessmentStep, {
      props: { attempt: null, result: persisted, loading: false, error: null },
    })

    expect(wrapper.findAll('[data-testid="audio-track"]')).toHaveLength(1)
  })

  it('auto-enrolls only for the exact missing-enrollment response and starts an open checkpoint assessment', async () => {
    const auth = useAuthStore()
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/hsk1') return json(course)
      if (path === '/api/v1/courses/hsk1/progress') return apiError(404, 'COURSE_ENROLLMENT_NOT_FOUND')
      if (path === '/api/v1/courses/hsk1/enrollment') return json(progress(), 201)
      if (path === '/api/v1/study/sessions') return json(session(auth.user!.id), 201)
      if (path === '/api/v1/courses/hsk1/checkpoints/hsk1-checkpoint-03/assessments') return json(attempt(), 201)
      throw new Error(`Unexpected request: ${path}`)
    })

    const { wrapper } = await mountCheckpoint()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Bài 15')
    expect(wrapper.findComponent(LessonAssessmentStep).get('button').text()).toBe('Bắt đầu hoặc tiếp tục checkpoint')

    wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await flushPromises()

    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input) === '/api/v1/courses/hsk1/checkpoints/hsk1-checkpoint-03/assessments')).toBe(true)
    expect(wrapper.findAll('input[type="radio"]')).toHaveLength(2)
  })

  it.each([
    [500, 'INTERNAL_ERROR'],
    [404, 'COURSE_CHECKPOINT_NOT_FOUND'],
  ])('shows a safe retryable state for a missing or failed checkpoint load (%i)', async (status, code) => {
    vi.mocked(fetch).mockResolvedValueOnce(status === 404 ? json({ ...course, checkpoints: [] }) : apiError(status, code))
    const { wrapper } = await mountCheckpoint()

    expect(wrapper.get('[role="alert"] button').text()).toContain('Thử tải lại')
    expect(wrapper.find('input[type="radio"]').exists()).toBe(false)
  })

  it.each(['resolve', 'reject'] as const)('suppresses a late checkpoint start after route replacement on %s', async (settlement) => {
    const pending = deferred<Response>()
    const auth = useAuthStore()
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input)
      if (path === '/api/v1/courses/hsk1') return json(course)
      if (path === '/api/v1/courses/hsk1/progress') return json(progress())
      if (path === '/api/v1/study/sessions') return json(session(auth.user!.id), 201)
      if (path === '/api/v1/courses/hsk1/checkpoints/hsk1-checkpoint-01/assessments') return pending.promise
      throw new Error(`Unexpected request: ${path}`)
    })
    const { router, wrapper, store } = await mountCheckpoint('/courses/hsk1/checkpoints/hsk1-checkpoint-01')
    wrapper.findComponent(LessonAssessmentStep).vm.$emit('start')
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith('/hsk1-checkpoint-01/assessments'))).toBe(true))

    await router.push('/courses/hsk1/checkpoints/hsk1-checkpoint-02')
    await flushPromises()
    if (settlement === 'resolve') pending.resolve(json(attempt('hsk1-checkpoint-01'), 201))
    else pending.reject(new Error('late checkpoint A failure'))
    await flushPromises()

    expect(wrapper.get('h1').text()).toContain('Checkpoint 2')
    expect(store.assessment).toBeNull()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})
