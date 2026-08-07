import type {
  ExamAnswerResponse,
  ExamAttemptResponse,
  ExamPlayResponse,
  ExamQuestionPublic,
  ExamResultResponse,
} from '@hanzi/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia, type Pinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AppLayout from '../../layouts/AppLayout.vue'
import { useAuthStore } from '../auth/auth.store'
import { ExamApiError, examApi } from './exam.api'
import { useExamStore } from './exam.store'
import ExamPage from './ExamPage.vue'

const attemptId = '20000000-0000-4000-8000-000000000001'
const userA = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}
const userB = { ...userA, id: '10000000-0000-4000-8000-000000000002', email: 'lan@example.com' }
const lifecycleRuns = Array.from({ length: 10 }, (_value, index) => index)
const speechBoundaries = lifecycleRuns.flatMap((run) => (
  (['question-change', 'route-leave', 'unmount', 'logout', 'crossover', 'submit'] as const)
    .map((boundary) => [boundary, run] as const)
))

function question(index: number): ExamQuestionPublic {
  return {
    id: `30000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    index,
    section: index < 5 ? 'LISTENING' : 'READING',
    kind: index < 5 ? 'LISTENING_WORD' : 'READING_MEANING',
    promptVi: index < 5 ? `Nghe và chọn nghĩa của câu ${index + 1}` : `你好 ${index + 1} nghĩa là gì?`,
    options: Array.from({ length: 4 }, (_value, optionIndex) => ({
      id: `${String(40000000 + index).padStart(8, '0')}-0000-4000-8000-${String(optionIndex + 1).padStart(12, '0')}`,
      text: `Lựa chọn ${index + 1}.${optionIndex + 1}`,
    })),
    selectedOptionId: null,
    revision: 0,
    playCount: 0,
  }
}

function attempt(overrides: Partial<ExamAttemptResponse> = {}): ExamAttemptResponse {
  return {
    attemptId,
    hskLevel: 'HSK1',
    questionCount: 10,
    status: 'IN_PROGRESS',
    effectiveStatus: 'IN_PROGRESS',
    startedAt: '2026-08-07T00:00:00.000Z',
    expiresAt: '2026-08-07T00:10:00.000Z',
    finalizedAt: null,
    finalizationRequired: false,
    questions: Array.from({ length: 10 }, (_value, index) => question(index)),
    serverNow: '2026-08-07T00:00:00.000Z',
    ...overrides,
  }
}

function answerResponse(index: number, selectedOptionId: string): ExamAnswerResponse {
  return {
    attemptId,
    questionIndex: index,
    selectedOptionId,
    revision: 1,
    answeredAt: '2026-08-07T00:00:01.000Z',
    serverNow: '2026-08-07T00:00:01.000Z',
  }
}

function playResponse(playCount = 1): ExamPlayResponse {
  return {
    speechText: '你好，欢迎学习中文。',
    playCount,
    remainingPlays: playCount === 1 ? 1 : 0,
    serverNow: '2026-08-07T00:00:02.000Z',
  }
}

function result(status: 'SUBMITTED' | 'EXPIRED' = 'SUBMITTED'): ExamResultResponse {
  return {
    attemptId,
    status,
    finalizedAt: '2026-08-07T00:08:00.000Z',
    totalScore: 70,
    listeningScore: 60,
    readingScore: 80,
    questions: attempt().questions.map((item) => ({
      ...item,
      speechText: item.section === 'LISTENING' ? '你好，欢迎学习中文。' : null,
      correctOptionId: item.options[0]!.id,
      explanation: `Giải thích câu ${item.index + 1}`,
      isCorrect: item.index % 2 === 0,
    })),
    serverNow: '2026-08-07T00:08:00.000Z',
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  return {
    promise: new Promise<T>((done, fail) => { resolve = done; reject = fail }),
    resolve,
    reject,
  }
}

function installSpeechSupport(throws = false) {
  class Utterance {
    text: string
    lang = ''
    rate = 1
    voice: SpeechSynthesisVoice | null = null
    constructor(text: string) { this.text = text }
  }
  const synthesis = {
    cancel: vi.fn(),
    speak: throws ? vi.fn(() => { throw new Error('runtime speech failed') }) : vi.fn(),
    getVoices: vi.fn(() => []),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
  vi.stubGlobal('speechSynthesis', synthesis)
  return synthesis
}

let activePinia: Pinia | null = null
let activeWrapper: VueWrapper | null = null

async function mountExam(options: { speech?: 'supported' | 'throws' | 'unsupported'; layout?: boolean } = {}) {
  const synthesis = options.speech === 'supported'
    ? installSpeechSupport()
    : options.speech === 'throws'
      ? installSpeechSupport(true)
      : null
  const pinia = createPinia()
  activePinia = pinia
  const auth = useAuthStore(pinia)
  auth.user = userA
  auth.accessToken = 'active-token'
  auth.isBootstrapped = true
  const placeholder = { template: '<div />' }
  const examRoutes = options.layout
    ? [{ path: '/exams', component: AppLayout, children: [
        { path: '', name: 'exam-setup', component: placeholder },
        { path: ':attemptId', name: 'exam', component: ExamPage },
        { path: ':attemptId/result', name: 'exam-result', component: { template: '<div data-testid="result-route" />' } },
      ] }]
    : [
        { path: '/exams', name: 'exam-setup', component: { template: '<div data-testid="setup-route" />' } },
        { path: '/exams/:attemptId', name: 'exam', component: ExamPage },
        { path: '/exams/:attemptId/result', name: 'exam-result', component: { template: '<div data-testid="result-route" />' } },
      ]
  const router = createRouter({ history: createMemoryHistory(), routes: [
    ...examRoutes,
    { path: '/app', name: 'dashboard', component: placeholder },
    { path: '/explore', name: 'explore', component: placeholder },
    { path: '/decks', name: 'decks', component: placeholder },
    { path: '/courses', name: 'courses', component: placeholder },
    { path: '/review', name: 'review', component: placeholder },
    { path: '/profile', name: 'profile', component: placeholder },
    { path: '/login', name: 'login', component: { template: '<div data-testid="login-route" />' } },
  ] })
  await router.push(`/exams/${attemptId}`)
  await router.isReady()
  const wrapper = mount(
    { template: '<RouterView />' },
    {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: options.layout ? {} : { teleport: true },
      },
    },
  )
  activeWrapper = wrapper
  await flushPromises()
  return { wrapper, router, pinia, auth, synthesis }
}

function keydown(key: string, target: Element = window.document.body, overrides: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...overrides,
  }))
}

describe('exam page', () => {
  beforeEach(() => localStorage.clear())

  afterEach(() => {
    activeWrapper?.unmount()
    activeWrapper = null
    if (activePinia) disposePinia(activePinia)
    activePinia = null
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('resumes sanitized questions without speech support and keeps reading answers and submit usable', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer').mockImplementation(async (_attemptId, index, input) => answerResponse(index, input.selectedOptionId))
    vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result())
    const { wrapper, router } = await mountExam()

    expect(wrapper.get('[data-testid="speech-unavailable"]').text()).toContain('không hỗ trợ phát âm')
    expect(wrapper.get<HTMLButtonElement>('[data-testid="play-question"]').element.disabled).toBe(true)
    const html = wrapper.html()
    for (const hidden of ['correctOptionId', 'explanation', 'speechText', 'sourceCardId', 'Giải thích câu']) {
      expect(html).not.toContain(hidden)
    }
    expect(wrapper.text()).not.toMatch(/chính xác|chưa đúng/i)

    for (let index = 0; index < 5; index += 1) await wrapper.get('[data-testid="next-question"]').trigger('click')
    expect(wrapper.get('[data-testid="question-section"]').text()).toContain('Đọc')
    await wrapper.get('[data-testid="question-option-0"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="question-status"]').text()).toContain('Đã lưu')

    await wrapper.get('[data-testid="open-submit"]').trigger('click')
    await wrapper.get('[data-testid="confirm-submit"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({ name: 'exam-result', params: { attemptId } })
  })

  it('waits for each successful server play before speaking and disables a third distinct play', async () => {
    const first = deferred<ExamPlayResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'play')
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(playResponse(2))
    const { wrapper, synthesis } = await mountExam({ speech: 'supported' })

    await wrapper.get('[data-testid="play-question"]').trigger('click')
    expect(synthesis?.speak).not.toHaveBeenCalled()
    first.resolve(playResponse(1))
    await flushPromises()
    expect(synthesis?.speak).toHaveBeenCalledTimes(1)
    expect(synthesis?.speak.mock.calls[0]?.[0]).toMatchObject({ text: '你好，欢迎学习中文。' })
    expect(wrapper.get('[data-testid="play-count"]').text()).toContain('1 / 2')

    await wrapper.get('[data-testid="play-question"]').trigger('click')
    await flushPromises()
    expect(synthesis?.speak).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="play-count"]').text()).toContain('2 / 2')
    expect(wrapper.get<HTMLButtonElement>('[data-testid="play-question"]').element.disabled).toBe(true)
  })

  it('reports runtime speech failure without refunding the server-recorded play', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'play').mockResolvedValueOnce(playResponse(1))
    const { wrapper } = await mountExam({ speech: 'throws' })

    await wrapper.get('[data-testid="play-question"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="speech-error"]').text()).toContain('Lượt nghe đã được ghi nhận')
    expect(wrapper.get('[data-testid="speech-error"]').text()).toContain('không được hoàn lại')
    expect(wrapper.get('[data-testid="play-count"]').text()).toContain('1 / 2')
    expect(wrapper.get<HTMLButtonElement>('[data-testid="play-question"]').element.disabled).toBe(false)
    expect(wrapper.text()).not.toMatch(/đã hoàn lại|không tính lượt/i)
  })

  it('keeps the selected answer and shows pending then offline state without correctness feedback', async () => {
    const saving = deferred<ExamAnswerResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer').mockImplementationOnce(() => saving.promise)
    const { wrapper } = await mountExam({ speech: 'supported' })

    await wrapper.get('[data-testid="question-option-1"]').trigger('click')
    expect(wrapper.get('[data-testid="question-status"]').text()).toContain('Đang lưu')
    expect(wrapper.get('[data-testid="question-option-1"]').attributes('aria-pressed')).toBe('true')
    saving.reject(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
    await flushPromises()

    expect(wrapper.get('[data-testid="question-status"]').text()).toContain('1 câu chưa đồng bộ')
    expect(wrapper.get('[data-testid="question-option-1"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.text()).not.toContain('Lựa chọn không được lưu')
    expect(wrapper.text()).not.toMatch(/chính xác|chưa đúng/i)
  })

  it('reconciles a terminally rejected answer and never labels it saved or safely retained', async () => {
    const resume = vi.spyOn(examApi, 'resume')
      .mockResolvedValueOnce(attempt())
      .mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer').mockRejectedValueOnce(new ExamApiError(400, 'VALIDATION_ERROR', 'bad'))
    const { wrapper } = await mountExam({ speech: 'supported' })

    await wrapper.get('[data-testid="question-option-0"]').trigger('click')
    await flushPromises()

    expect(resume).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="question-option-0"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.get('[data-testid="question-status"]').text()).toContain('Lựa chọn không được lưu')
    expect(wrapper.get('[data-testid="answer-rejected"]').text()).toContain('Máy chủ từ chối')
    expect(wrapper.text()).not.toContain('Đáp án vẫn được giữ an toàn')
    expect(wrapper.get('[data-testid="question-status"]').text()).not.toContain('Đã lưu')
  })

  it('surfaces and reconciles a terminal rejection from an automatic reconnect flush', async () => {
    const resume = vi.spyOn(examApi, 'resume')
      .mockResolvedValueOnce(attempt())
      .mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer')
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockRejectedValueOnce(new ExamApiError(400, 'VALIDATION_ERROR', 'bad'))
    const { wrapper } = await mountExam({ speech: 'supported' })

    await wrapper.get('[data-testid="question-option-0"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="question-status"]').text()).toContain('1 câu chưa đồng bộ')

    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => {
      expect(wrapper.get('[data-testid="question-status"]').text()).toContain('Lựa chọn không được lưu')
    })

    expect(wrapper.get('[data-testid="question-option-0"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.get('[data-testid="answer-rejected"]').text()).toContain('Máy chủ từ chối')
    expect(wrapper.text()).not.toContain('Đáp án vẫn được giữ an toàn')
  })

  it('blocks unknown answer state and exposes a safe canonical synchronization retry', async () => {
    const canonical = deferred<ExamAttemptResponse>()
    const resume = vi.spyOn(examApi, 'resume')
      .mockResolvedValueOnce(attempt())
      .mockRejectedValueOnce(new ExamApiError(503, 'REQUEST_FAILED', 'secret-refresh'))
      .mockImplementationOnce(() => canonical.promise)
    vi.spyOn(examApi, 'saveAnswer').mockRejectedValueOnce(new ExamApiError(400, 'VALIDATION_ERROR', 'bad'))
    const { wrapper } = await mountExam({ speech: 'supported' })

    await wrapper.get('[data-testid="question-option-0"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="answer-rejected"]').exists()).toBe(false)
    const alert = wrapper.get('[data-testid="answer-reconciliation"]')
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toContain('Không thể đồng bộ')
    expect(alert.text()).not.toContain('secret-refresh')
    expect(wrapper.get('[data-testid="question-status"]').text()).toContain('Cần đồng bộ lại')
    expect(wrapper.text()).not.toContain('Đáp án vẫn được giữ an toàn')
    expect(wrapper.get<HTMLButtonElement>('[data-testid="question-option-1"]').element.disabled).toBe(true)
    expect(wrapper.get<HTMLButtonElement>('[data-testid="play-question"]').element.disabled).toBe(true)
    expect(wrapper.get<HTMLButtonElement>('[data-testid="open-submit"]').element.disabled).toBe(true)

    const retry = wrapper.get<HTMLButtonElement>('[data-testid="retry-answer-reconciliation"]')
    expect(retry.text()).toContain('Thử đồng bộ lại')
    await retry.trigger('click')
    await flushPromises()
    expect(resume).toHaveBeenCalledTimes(3)
    expect(wrapper.get<HTMLButtonElement>('[data-testid="retry-answer-reconciliation"]').element.disabled).toBe(true)

    canonical.resolve(attempt())
    await flushPromises()

    expect(wrapper.find('[data-testid="answer-reconciliation"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="answer-rejected"]').text()).toContain('Lựa chọn không được lưu')
    expect(wrapper.get('[data-testid="question-option-0"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.get<HTMLButtonElement>('[data-testid="open-submit"]').element.disabled).toBe(false)
  })

  it('guards shortcuts and provides an inert focus-trapped submit dialog with Escape restoration', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const save = vi.spyOn(examApi, 'saveAnswer').mockImplementation(async (_attemptId, index, input) => answerResponse(index, input.selectedOptionId))
    const play = vi.spyOn(examApi, 'play').mockResolvedValueOnce(playResponse(1))
    const { wrapper } = await mountExam({ speech: 'supported' })

    keydown('2')
    await flushPromises()
    expect(save).toHaveBeenCalledTimes(1)
    keydown('ArrowRight')
    await flushPromises()
    expect(wrapper.get('h2').text()).toContain('câu 2')
    keydown('ArrowLeft')
    await flushPromises()
    expect(wrapper.get('h2').text()).toContain('câu 1')
    keydown('p')
    await flushPromises()
    expect(play).toHaveBeenCalledTimes(1)
    const interactiveChild = document.createElement('span')
    wrapper.get('[data-testid="next-question"]').element.append(interactiveChild)
    keydown('3', interactiveChild)
    keydown('4', document.body, { repeat: true })
    keydown('1', document.body, { isComposing: true })
    keydown('2', document.body, { altKey: true })
    await flushPromises()
    expect(save).toHaveBeenCalledTimes(1)

    const opener = wrapper.get<HTMLButtonElement>('[data-testid="open-submit"]')
    opener.element.focus()
    keydown('Enter', document.body, { ctrlKey: true })
    await flushPromises()
    expect(wrapper.get('[role="dialog"]').attributes('aria-modal')).toBe('true')
    expect(wrapper.get('[data-testid="exam-content"]').attributes()).toHaveProperty('inert')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="confirm-submit"]').element)

    const cancel = wrapper.get<HTMLButtonElement>('[data-testid="cancel-submit"]')
    cancel.element.focus()
    keydown('Tab', cancel.element)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="confirm-submit"]').element)
    keydown('Escape')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(document.activeElement).toBe(opener.element)
  })

  it('teleports the dialog outside the real AppLayout and restores full-background inert state on close and unmount', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const { wrapper } = await mountExam({ speech: 'supported', layout: true })
    const layout = wrapper.get<HTMLElement>('[data-testid="app-layout"]')
    const opener = wrapper.get<HTMLButtonElement>('[data-testid="open-submit"]')

    opener.element.focus()
    await opener.trigger('click')
    await flushPromises()
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(layout.element.contains(dialog)).toBe(false)
    expect(layout.attributes()).toHaveProperty('inert')
    expect(layout.attributes('aria-hidden')).toBe('true')
    expect(layout.get('aside').element.closest('[inert]')).toBe(layout.element)

    keydown('Escape')
    await flushPromises()
    expect(layout.attributes()).not.toHaveProperty('inert')
    expect(layout.attributes()).not.toHaveProperty('aria-hidden')
    expect(document.activeElement).toBe(opener.element)

    await opener.trigger('click')
    await flushPromises()
    expect(layout.attributes()).toHaveProperty('inert')
    wrapper.unmount()
    activeWrapper = null
    expect(layout.attributes()).not.toHaveProperty('inert')
    expect(layout.attributes()).not.toHaveProperty('aria-hidden')
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  it('routes to the canonical result when an in-flight play records finalization first', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'play').mockRejectedValueOnce(new ExamApiError(409, 'EXAM_FINISHED', 'finished'))
    vi.spyOn(examApi, 'result').mockResolvedValueOnce(result('EXPIRED'))
    const { wrapper, router, synthesis } = await mountExam({ speech: 'supported' })

    await wrapper.get('[data-testid="play-question"]').trigger('click')
    await flushPromises()

    expect(synthesis?.speak).not.toHaveBeenCalled()
    expect(router.currentRoute.value).toMatchObject({ name: 'exam-result', params: { attemptId } })
  })

  it('immediately finalizes a resumed attempt whose effective expiry requires submission', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt({
      effectiveStatus: 'EXPIRED',
      finalizationRequired: true,
      serverNow: '2026-08-07T00:10:00.000Z',
    }))
    const submit = vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result('EXPIRED'))
    const { router } = await mountExam({ speech: 'supported' })

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('exam-result'))
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it.each(lifecycleRuns)(
    'promotes an active manual submit when the timer expires without dispatching a chained answer (run %i)',
    async () => {
      const firstAnswer = deferred<ExamAnswerResponse>()
      const finalizing = deferred<ExamResultResponse>()
      vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
      const save = vi.spyOn(examApi, 'saveAnswer').mockImplementationOnce(() => firstAnswer.promise)
      const submit = vi.spyOn(examApi, 'submit').mockImplementationOnce(() => finalizing.promise)
      const { wrapper, router, pinia } = await mountExam({ speech: 'supported' })
      const push = vi.spyOn(router, 'push')
      const exams = useExamStore(pinia)
      const first = exams.saveAnswer(0, question(0).options[0]!.id).catch((cause) => cause)
      const chained = exams.saveAnswer(0, question(0).options[1]!.id).catch((cause) => cause)

      await wrapper.get('[data-testid="open-submit"]').trigger('click')
      await wrapper.get('[data-testid="confirm-submit"]').trigger('click')
      await flushPromises()
      expect(submit).not.toHaveBeenCalled()

      const timer = wrapper.getComponent({ name: 'ExamTimer' })
      timer.vm.$emit('lock')
      timer.vm.$emit('expired')
      await flushPromises()
      expect(submit).toHaveBeenCalledTimes(1)

      firstAnswer.resolve(answerResponse(0, question(0).options[0]!.id))
      await Promise.allSettled([first, chained])
      expect(save).toHaveBeenCalledTimes(1)
      finalizing.resolve(result('EXPIRED'))
      await flushPromises()

      expect(router.currentRoute.value).toMatchObject({ name: 'exam-result', params: { attemptId } })
      expect(push).toHaveBeenCalledTimes(1)
    },
  )

  it.each(lifecycleRuns)(
    'retries a locked transient expiry failure with the durable submit key and one navigation (run %i)',
    async () => {
      const retrying = deferred<ExamResultResponse>()
      vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
      const submit = vi.spyOn(examApi, 'submit')
        .mockRejectedValueOnce(new ExamApiError(503, 'REQUEST_FAILED', 'temporary'))
        .mockImplementationOnce(() => retrying.promise)
      const { wrapper, router } = await mountExam({ speech: 'supported' })
      const push = vi.spyOn(router, 'push')

      const timer = wrapper.getComponent({ name: 'ExamTimer' })
      timer.vm.$emit('lock')
      timer.vm.$emit('expired')
      await flushPromises()

      const retry = wrapper.get<HTMLButtonElement>('[data-testid="retry-finalization"]')
      expect(retry.text()).toContain('Thử chốt bài lại')
      expect(retry.element.disabled).toBe(false)
      const firstKey = submit.mock.calls[0]?.[1]

      const firstClick = retry.trigger('click')
      const duplicateClick = retry.trigger('click')
      await Promise.all([firstClick, duplicateClick])
      await flushPromises()
      expect(submit).toHaveBeenCalledTimes(2)
      expect(submit.mock.calls[1]?.[1]).toBe(firstKey)

      retrying.resolve(result('EXPIRED'))
      await flushPromises()

      expect(router.currentRoute.value).toMatchObject({ name: 'exam-result', params: { attemptId } })
      expect(push).toHaveBeenCalledTimes(1)
    },
  )

  it('closes an open confirmation dialog before successful timer expiry finalization', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result('EXPIRED'))
    const { wrapper, router } = await mountExam({ speech: 'supported', layout: true })
    const layout = wrapper.get<HTMLElement>('[data-testid="app-layout"]')

    await wrapper.get('[data-testid="open-submit"]').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    expect(layout.attributes()).toHaveProperty('inert')

    const timer = wrapper.getComponent({ name: 'ExamTimer' })
    timer.vm.$emit('lock')
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(layout.attributes()).not.toHaveProperty('inert')
    expect(layout.attributes()).not.toHaveProperty('aria-hidden')

    timer.vm.$emit('expired')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({ name: 'exam-result', params: { attemptId } })
  })

  it.each(lifecycleRuns)(
    'exposes and focuses retry recovery when timer expiry fails behind an open dialog (run %i)',
    async () => {
      vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
      vi.spyOn(examApi, 'submit').mockRejectedValueOnce(new ExamApiError(503, 'REQUEST_FAILED', 'temporary'))
      const { wrapper } = await mountExam({ speech: 'supported', layout: true })
      const layout = wrapper.get<HTMLElement>('[data-testid="app-layout"]')

      await wrapper.get('[data-testid="open-submit"]').trigger('click')
      await flushPromises()
      const timer = wrapper.getComponent({ name: 'ExamTimer' })
      timer.vm.$emit('lock')
      timer.vm.$emit('expired')
      await flushPromises()

      expect(document.body.querySelector('[role="dialog"]')).toBeNull()
      expect(layout.attributes()).not.toHaveProperty('inert')
      expect(layout.attributes()).not.toHaveProperty('aria-hidden')
      const alert = wrapper.get('[data-testid="finalization-error"]')
      expect(alert.attributes('role')).toBe('alert')
      expect(alert.text()).toContain('hãy thử chốt lại')
      const retry = wrapper.get<HTMLButtonElement>('[data-testid="retry-finalization"]')
      expect(retry.element.closest('[inert], [aria-hidden="true"]')).toBeNull()
      expect(document.activeElement).toBe(retry.element)
    },
  )

  it.each(speechBoundaries)(
    'suppresses a late play and cancels speech across %s (run %s)',
    async (boundary) => {
      const playing = deferred<ExamPlayResponse>()
      vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
      vi.spyOn(examApi, 'play').mockImplementationOnce(() => playing.promise)
      vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result())
      const { wrapper, router, auth, synthesis } = await mountExam({ speech: 'supported' })
      await wrapper.get('[data-testid="play-question"]').trigger('click')

      if (boundary === 'question-change') await wrapper.get('[data-testid="next-question"]').trigger('click')
      else if (boundary === 'route-leave') await router.push('/exams')
      else if (boundary === 'unmount') wrapper.unmount()
      else if (boundary === 'logout') await auth.logout()
      else if (boundary === 'crossover') auth.user = userB
      else {
        await wrapper.get('[data-testid="open-submit"]').trigger('click')
        await wrapper.get('[data-testid="confirm-submit"]').trigger('click')
      }

      playing.resolve(playResponse(1))
      await flushPromises()
      expect(synthesis?.speak).not.toHaveBeenCalled()
      expect(synthesis?.cancel).toHaveBeenCalled()
    },
  )
})
