import type { ExamAttemptResponse, ExamQuestionPublic } from '@hanzi/shared'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { examApi } from './exam.api'
import ExamSetupPage from './ExamSetupPage.vue'

const attemptId = '20000000-0000-4000-8000-000000000001'

function question(index: number): ExamQuestionPublic {
  return {
    id: `30000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    index,
    section: index < 5 ? 'LISTENING' : 'READING',
    kind: index < 5 ? 'LISTENING_WORD' : 'READING_MEANING',
    promptVi: `Câu ${index + 1}`,
    options: Array.from({ length: 4 }, (_value, optionIndex) => ({
      id: `${String(40000000 + index).padStart(8, '0')}-0000-4000-8000-${String(optionIndex + 1).padStart(12, '0')}`,
      text: `Lựa chọn ${optionIndex + 1}`,
    })),
    selectedOptionId: null,
    revision: 0,
    playCount: 0,
  }
}

function attempt(questionCount: 10 | 20): ExamAttemptResponse {
  return {
    attemptId,
    hskLevel: 'HSK1',
    questionCount,
    status: 'IN_PROGRESS',
    effectiveStatus: 'IN_PROGRESS',
    startedAt: '2026-08-07T00:00:00.000Z',
    expiresAt: questionCount === 10 ? '2026-08-07T00:10:00.000Z' : '2026-08-07T00:20:00.000Z',
    finalizedAt: null,
    finalizationRequired: false,
    questions: Array.from({ length: questionCount }, (_value, index) => question(index)),
    serverNow: '2026-08-07T00:00:00.000Z',
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  return { promise: new Promise<T>((done) => { resolve = done }), resolve }
}

function installSpeechSupport(): void {
  class Utterance {
    lang = ''
    rate = 1
    voice: SpeechSynthesisVoice | null = null
  }
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
  vi.stubGlobal('speechSynthesis', {
    cancel: vi.fn(),
    speak: vi.fn(),
    getVoices: vi.fn(() => []),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
}

async function mountSetup() {
  const pinia = createPinia()
  const auth = useAuthStore(pinia)
  auth.user = {
    id: '10000000-0000-4000-8000-000000000001',
    email: 'mai@example.com',
    displayName: 'Mai',
    timezone: 'Asia/Ho_Chi_Minh',
  }
  auth.accessToken = 'active-token'
  auth.isBootstrapped = true
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/exams', name: 'exam-setup', component: ExamSetupPage },
    { path: '/exams/:attemptId', name: 'exam', component: { template: '<div data-testid="exam-route" />' } },
  ] })
  await router.push('/exams')
  await router.isReady()
  const wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [pinia, router] } })
  return { wrapper, router }
}

describe('exam setup page', () => {
  beforeEach(() => localStorage.clear())

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('offers only HSK1 and the exact 10/20 question durations when speech APIs exist without loaded voices', async () => {
    installSpeechSupport()
    const { wrapper } = await mountSetup()

    expect(wrapper.get('h1').text()).toContain('Bài luyện mô phỏng HSK')
    expect(wrapper.text()).toContain('Không phải đề thi HSK chính thức')
    const levels = wrapper.findAll<HTMLButtonElement>('[data-testid^="exam-level-"]')
    expect(levels.map((level) => level.text())).toEqual(['HSK 1', 'HSK 2', 'HSK 3', 'HSK 4', 'HSK 5', 'HSK 6'])
    expect(levels.map((level) => level.element.disabled)).toEqual([false, true, true, true, true, true])
    expect(wrapper.findAll<HTMLInputElement>('input[name="question-count"]').map((input) => input.element.value)).toEqual(['10', '20'])
    expect(wrapper.text()).toContain('10 câu · 10 phút')
    expect(wrapper.text()).toContain('20 câu · 20 phút')
    expect(wrapper.get<HTMLButtonElement>('[data-testid="start-exam"]').element.disabled).toBe(false)
  })

  it('blocks only new starts with Vietnamese guidance when the browser speech APIs are unavailable', async () => {
    const start = vi.spyOn(examApi, 'start')
    const { wrapper } = await mountSetup()

    expect(wrapper.get('[data-testid="speech-unavailable"]').text()).toContain('trình duyệt hỗ trợ phát âm tiếng Trung')
    expect(wrapper.get<HTMLButtonElement>('[data-testid="start-exam"]').element.disabled).toBe(true)
    await wrapper.get('[data-testid="start-exam"]').trigger('click')
    expect(start).not.toHaveBeenCalled()
  })

  it('starts the selected length once and navigates only after the canonical attempt arrives', async () => {
    installSpeechSupport()
    const starting = deferred<ExamAttemptResponse>()
    const start = vi.spyOn(examApi, 'start').mockImplementationOnce(() => starting.promise)
    const { wrapper, router } = await mountSetup()
    await wrapper.get<HTMLInputElement>('input[value="20"]').setValue(true)

    await wrapper.get('form').trigger('submit')
    await wrapper.get('form').trigger('submit')

    expect(start).toHaveBeenCalledTimes(1)
    expect(start.mock.calls[0]?.[0]).toEqual({ hskLevel: 'HSK1', questionCount: 20 })
    expect(wrapper.get<HTMLButtonElement>('[data-testid="start-exam"]').element.disabled).toBe(true)
    expect(wrapper.get('[role="status"]').text()).toContain('Đang tạo bài luyện')
    expect(router.currentRoute.value.name).toBe('exam-setup')

    starting.resolve(attempt(20))
    await flushPromises()

    expect(router.currentRoute.value).toMatchObject({ name: 'exam', params: { attemptId } })
  })
})
