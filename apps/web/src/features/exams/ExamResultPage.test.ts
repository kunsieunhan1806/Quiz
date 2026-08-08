import type { ExamAttemptResponse, ExamQuestionPublic, ExamResultResponse } from '@hanzi/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia, type Pinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { ExamApiError, examApi } from './exam.api'
import ExamResultPage from './ExamResultPage.vue'
import { useExamStore } from './exam.store'

const attemptId = '20000000-0000-4000-8000-000000000001'

function question(index: number): ExamQuestionPublic {
  const options = Array.from({ length: 4 }, (_value, optionIndex) => ({
    id: `${String(40000000 + index).padStart(8, '0')}-0000-4000-8000-${String(optionIndex + 1).padStart(12, '0')}`,
    text: `Đáp án ${index + 1}.${optionIndex + 1}`,
  }))
  return {
    id: `30000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    index,
    section: index < 5 ? 'LISTENING' : 'READING',
    kind: index < 5 ? 'LISTENING_WORD' : 'READING_MEANING',
    promptVi: `Câu hỏi ${index + 1}`,
    options,
    selectedOptionId: options[index % 4]!.id,
    revision: 1,
    playCount: index < 5 ? 1 : 0,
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
    serverNow: '2026-08-07T00:08:00.000Z',
    ...overrides,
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
      speechText: item.section === 'LISTENING' ? `你好 ${item.index + 1}` : null,
      correctOptionId: item.options[0]!.id,
      explanation: `Giải thích rõ câu ${item.index + 1}`,
      isCorrect: item.selectedOptionId === item.options[0]!.id,
    })),
    serverNow: '2026-08-07T00:08:01.000Z',
  }
}

let activePinia: Pinia | null = null
let activeWrapper: VueWrapper | null = null

async function mountResult(seed?: (pinia: Pinia) => void) {
  const pinia = createPinia()
  activePinia = pinia
  const auth = useAuthStore(pinia)
  auth.user = {
    id: '10000000-0000-4000-8000-000000000001',
    email: 'mai@example.com',
    displayName: 'Mai',
    timezone: 'Asia/Ho_Chi_Minh',
  }
  auth.accessToken = 'active-token'
  auth.isBootstrapped = true
  seed?.(pinia)
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/exams', name: 'exam-setup', component: { template: '<div data-testid="setup-route" />' } },
    { path: '/exams/:attemptId', name: 'exam', component: { template: '<div data-testid="exam-route" />' } },
    { path: '/exams/:attemptId/result', name: 'exam-result', component: ExamResultPage },
  ] })
  await router.push(`/exams/${attemptId}/result`)
  await router.isReady()
  const wrapper = mount(
    { template: '<RouterView />' },
    { attachTo: document.body, global: { plugins: [pinia, router] } },
  )
  activeWrapper = wrapper
  await flushPromises()
  return { wrapper, router, pinia }
}

describe('exam result page', () => {
  beforeEach(() => localStorage.clear())

  afterEach(() => {
    activeWrapper?.unmount()
    activeWrapper = null
    if (activePinia) disposePinia(activePinia)
    activePinia = null
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('gates an in-progress or not-yet-finalized attempt back to the exam without requesting result data', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const loadResult = vi.spyOn(examApi, 'result')
    const { router } = await mountResult()

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('exam'))
    expect(loadResult).not.toHaveBeenCalled()
  })

  it('loads a finalized result and renders exact scores, timing, answers, explanations, and disclaimer', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt({
      status: 'SUBMITTED',
      effectiveStatus: 'SUBMITTED',
      finalizedAt: '2026-08-07T00:08:00.000Z',
    }))
    vi.spyOn(examApi, 'result').mockResolvedValueOnce(result())
    const { wrapper } = await mountResult()

    await vi.waitFor(() => expect(wrapper.find('[data-testid="result-total-score"]').exists()).toBe(true))
    expect(wrapper.get('[data-testid="result-total-score"]').text()).toBe('70%')
    expect(wrapper.get('[data-testid="result-listening-score"]').text()).toBe('60%')
    expect(wrapper.get('[data-testid="result-reading-score"]').text()).toBe('80%')
    expect(wrapper.get('[data-testid="result-elapsed"]').text()).toContain('8 phút 00 giây')
    expect(wrapper.get('[data-testid="result-finalized-at"]').attributes('datetime')).toBe('2026-08-07T00:08:00.000Z')
    expect(wrapper.get('[data-testid="result-finalized-at"]').text()).toContain('07:08')
    expect(wrapper.text()).toContain('Bài luyện mô phỏng')
    expect(wrapper.text()).toContain('Không phải đề thi HSK chính thức')

    const first = wrapper.get('[data-testid="result-question-0"]')
    expect(first.get('[data-testid="selected-answer"]').text()).toContain('Đáp án 1.1')
    expect(first.get('[data-testid="correct-answer"]').text()).toContain('Đáp án 1.1')
    expect(first.text()).toContain('Giải thích rõ câu 1')
    const second = wrapper.get('[data-testid="result-question-1"]')
    expect(second.get('[data-testid="selected-answer"]').text()).toContain('Đáp án 2.2')
    expect(second.get('[data-testid="correct-answer"]').text()).toContain('Đáp án 2.1')
    expect(wrapper.html()).not.toContain('sourceCardId')
  })

  it('reuses the accepted canonical result and reports the frozen client-only unsynced count without refetching', async () => {
    const resume = vi.spyOn(examApi, 'resume')
    const loadResult = vi.spyOn(examApi, 'result')
    const { wrapper } = await mountResult((pinia) => {
      const exams = useExamStore(pinia)
      exams.examResult = result('EXPIRED')
      exams.resultUnsyncedCount = 2
    })

    expect(wrapper.get('[data-testid="result-unsynced"]').text()).toContain('2 câu trả lời trên thiết bị chưa kịp đồng bộ')
    expect(wrapper.text()).toContain('Hết giờ')
    expect(resume).not.toHaveBeenCalled()
    expect(loadResult).not.toHaveBeenCalled()
  })

  it('keeps a finalized result load error retryable without resuming the attempt twice', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt({
      status: 'SUBMITTED',
      effectiveStatus: 'SUBMITTED',
      finalizedAt: '2026-08-07T00:08:00.000Z',
    }))
    const loadResult = vi.spyOn(examApi, 'result')
      .mockRejectedValueOnce(new ExamApiError(503, 'REQUEST_FAILED', 'Máy chủ đang bận'))
      .mockResolvedValueOnce(result())
    const { wrapper } = await mountResult()

    expect(wrapper.get('[role="alert"]').text()).toContain('Máy chủ đang bận')
    await wrapper.get('[data-testid="retry-result"]').trigger('click')
    await flushPromises()

    expect(loadResult).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="result-total-score"]').text()).toBe('70%')
    expect(examApi.resume).toHaveBeenCalledTimes(1)
  })
})
