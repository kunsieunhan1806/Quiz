import type { CreateDeckQuizResult, QuizAnswerResult, StudySessionDto } from '@hanzi/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { useStudyStore } from './study.store'
import QuizPage from './QuizPage.vue'

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Bangkok',
}
const deckA = '20000000-0000-4000-8000-000000000001'
const deckB = '20000000-0000-4000-8000-000000000002'
const sessionA = '40000000-0000-4000-8000-000000000001'
const sessionB = '40000000-0000-4000-8000-000000000002'
const questionA = '50000000-0000-4000-8000-000000000001'
const questionB = '50000000-0000-4000-8000-000000000002'
const optionA = '60000000-0000-4000-8000-000000000001'
const optionB = '60000000-0000-4000-8000-000000000002'
const optionC = '60000000-0000-4000-8000-000000000003'
const optionD = '60000000-0000-4000-8000-000000000004'
const tokenA = 'A'.repeat(43)
const tokenB = 'B'.repeat(43)
const now = '2026-08-06T05:00:00.000Z'

const quiz: CreateDeckQuizResult = {
  questions: [
    {
      questionId: questionA,
      questionToken: tokenA,
      type: 'HANZI_TO_MEANING',
      prompt: '“你” có nghĩa là gì?',
      options: [{ id: optionA, label: 'bạn' }, { id: optionB, label: 'tôi' }],
    },
    {
      questionId: questionB,
      questionToken: tokenB,
      type: 'MEANING_TO_HANZI',
      prompt: 'Chọn Hán tự có nghĩa “tôi”.',
      options: [{ id: optionC, label: '我' }, { id: optionD, label: '你' }],
    },
  ],
}

function openSession(id = sessionA, deckId = deckA): StudySessionDto {
  return {
    id,
    userId: user.id,
    deckId,
    mode: 'QUIZ',
    startedAt: now,
    endedAt: null,
    durationSeconds: null,
    completedItems: 0,
  }
}

function answer(questionId: string, correctOptionId: string, isCorrect: boolean): QuizAnswerResult {
  return {
    attemptId: questionId === questionA
      ? '70000000-0000-4000-8000-000000000001'
      : '70000000-0000-4000-8000-000000000002',
    answeredAt: now,
    questionId,
    isCorrect,
    correctOptionId,
    explanation: questionId === questionA ? '“你” có nghĩa là “bạn”.' : '“我” có nghĩa là “tôi”.',
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  return { promise: new Promise<T>((done, fail) => { resolve = done; reject = fail }), resolve, reject }
}

type RequestHook = (path: string, init: RequestInit, occurrence: number) => Response | Promise<Response> | undefined
const mounted: VueWrapper[] = []

function installBackend(hook?: RequestHook) {
  const counts = new Map<string, number>()
  const fetchMock = vi.fn(async (input: RequestInfo | URL, rawInit?: RequestInit) => {
    const path = String(input)
    const init = rawInit ?? {}
    const occurrence = (counts.get(path) ?? 0) + 1
    counts.set(path, occurrence)
    const custom = hook?.(path, init, occurrence)
    if (custom) return await custom
    if (path === '/api/v1/study/sessions') {
      const body = JSON.parse(String(init.body)) as { deckId: string }
      return json(body.deckId === deckB ? openSession(sessionB, deckB) : openSession(), 201)
    }
    if (path === '/api/v1/study/quiz') return json(quiz)
    if (path === '/api/v1/study/quiz/answer') {
      const body = JSON.parse(String(init.body)) as { questionToken: string; selectedOptionId: string }
      return body.questionToken === tokenA
        ? json(answer(questionA, optionA, body.selectedOptionId === optionA))
        : json(answer(questionB, optionC, body.selectedOptionId === optionC))
    }
    if (path.includes('/api/v1/study/sessions/') && path.endsWith('/complete')) {
      const body = JSON.parse(String(init.body)) as { completedItems: number }
      const id = path.split('/').at(-2)!
      return json({
        ...openSession(id, id === sessionB ? deckB : deckA),
        endedAt: '2026-08-06T05:02:00.000Z',
        durationSeconds: 120,
        completedItems: body.completedItems,
      })
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function mountPage(path = `/study/${deckA}/quiz`) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore(pinia)
  auth.user = user
  auth.accessToken = 'quiz-token'
  auth.isBootstrapped = true
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/study/:deckId/quiz', component: QuizPage },
    { path: '/next', component: { template: '<main>Trang tiếp theo</main>' } },
  ] })
  await router.push(path)
  await router.isReady()
  const Host = defineComponent({ components: { RouterView }, template: '<RouterView />' })
  const wrapper = mount(Host, { attachTo: document.body, global: { plugins: [pinia, router] } })
  mounted.push(wrapper)
  await flushPromises()
  return { auth, pinia, router, study: useStudyStore(pinia), wrapper }
}

function callsFor(fetchMock: ReturnType<typeof vi.fn>, path: string) {
  return fetchMock.mock.calls.filter(([input]) => String(input) === path)
}

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('deck quiz page', () => {
  it('focuses the prompt after the initially issued QuizQuestion is mounted', async () => {
    installBackend()
    const { wrapper } = await mountPage()

    const prompt = wrapper.get<HTMLElement>('[data-testid="quiz-prompt"]')
    expect(wrapper.findAll('[data-testid="quiz-option"]')).toHaveLength(2)
    expect(document.activeElement).toBe(prompt.element)
  })

  it('retries a lost issuance with one exact key/body and installs the recovered opaque tokens', async () => {
    const fetchMock = installBackend((path, _init, occurrence) => {
      if (path === '/api/v1/study/quiz' && occurrence === 1) return Promise.reject(new Error('response lost'))
      return undefined
    })
    const { wrapper } = await mountPage()

    expect(wrapper.get('[data-testid="quiz-issuance-error"]').text()).toContain('Không thể tải câu hỏi')
    await wrapper.get('[data-testid="retry-issuance"]').trigger('click')
    await flushPromises()

    const issuanceCalls = callsFor(fetchMock, '/api/v1/study/quiz')
    expect(issuanceCalls).toHaveLength(2)
    expect(issuanceCalls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { deckId: deckA, sessionId: sessionA, questionCount: 10 },
      { deckId: deckA, sessionId: sessionA, questionCount: 10 },
    ])
    expect(new Headers(issuanceCalls[0]?.[1]?.headers).get('idempotency-key')).toBe(
      new Headers(issuanceCalls[1]?.[1]?.headers).get('idempotency-key'),
    )
    expect(wrapper.get('[data-testid="quiz-prompt"]').text()).toBe(quiz.questions[0]?.prompt)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="quiz-prompt"]').element)

    await wrapper.findAll('[data-testid="quiz-option"]')[1]!.trigger('click')
    await flushPromises()
    const answerBody = JSON.parse(String(callsFor(fetchMock, '/api/v1/study/quiz/answer')[0]?.[1]?.body))
    expect(answerBody.questionToken).toBe(tokenA)
  })

  it('locks one selected option, suppresses duplicate answer attempts, and announces immediate signed feedback', async () => {
    const pending = deferred<Response>()
    const fetchMock = installBackend((path) => path === '/api/v1/study/quiz/answer' ? pending.promise : undefined)
    const { wrapper, study } = await mountPage()
    const options = wrapper.findAll('[data-testid="quiz-option"]')

    await options[1]!.trigger('click')
    await options[0]!.trigger('click')
    expect(callsFor(fetchMock, '/api/v1/study/quiz/answer')).toHaveLength(1)
    expect(wrapper.findAll<HTMLButtonElement>('[data-testid="quiz-option"]').every((option) => option.element.disabled)).toBe(true)

    pending.resolve(json(answer(questionA, optionA, false)))
    await flushPromises()

    expect(study.completedItems).toBe(1)
    expect(wrapper.get('[data-testid="quiz-feedback"]').text()).toContain('Chưa đúng')
    expect(wrapper.get('[data-testid="quiz-feedback"]').text()).toContain('“你” có nghĩa là “bạn”.')
    expect(wrapper.get('[data-testid="next-question"]').text()).toContain('Câu tiếp theo')
  })

  it('keeps the selected option and answer key stable after failure, then completes once after the final response', async () => {
    const fetchMock = installBackend((path, init, occurrence) => {
      if (path !== '/api/v1/study/quiz/answer') return undefined
      const body = JSON.parse(String(init.body)) as { questionToken: string; selectedOptionId: string }
      if (body.questionToken === tokenA && occurrence === 1) return Promise.reject(new Error('answer lost'))
      return body.questionToken === tokenA
        ? json(answer(questionA, optionA, body.selectedOptionId === optionA))
        : json(answer(questionB, optionC, body.selectedOptionId === optionC))
    })
    const { wrapper } = await mountPage()

    await wrapper.findAll('[data-testid="quiz-option"]')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="retry-answer"]').text()).toContain('Thử gửi lại')
    expect(wrapper.findAll<HTMLButtonElement>('[data-testid="quiz-option"]').every((option) => option.element.disabled)).toBe(true)
    await wrapper.get('[data-testid="retry-answer"]').trigger('click')
    await flushPromises()

    const firstQuestionCalls = callsFor(fetchMock, '/api/v1/study/quiz/answer').slice(0, 2)
    expect(new Headers(firstQuestionCalls[0]?.[1]?.headers).get('idempotency-key')).toBe(
      new Headers(firstQuestionCalls[1]?.[1]?.headers).get('idempotency-key'),
    )
    expect(firstQuestionCalls.map(([, init]) => init?.body)).toEqual([firstQuestionCalls[0]?.[1]?.body, firstQuestionCalls[0]?.[1]?.body])

    await wrapper.get('[data-testid="next-question"]').trigger('click')
    await wrapper.findAll('[data-testid="quiz-option"]')[0]!.trigger('click')
    await flushPromises()

    expect(callsFor(fetchMock, `/api/v1/study/sessions/${sessionA}/complete`)).toHaveLength(1)
    expect(wrapper.get('[data-testid="session-summary"]').text()).toContain('2 câu')
  })

  it('retries only first-close after the final answer without answering that question twice', async () => {
    const fetchMock = installBackend((path, init, occurrence) => {
      if (!path.endsWith('/complete')) return undefined
      if (occurrence === 1) return Promise.reject(new Error('close response lost'))
      const body = JSON.parse(String(init.body)) as { completedItems: number }
      return json({ ...openSession(), endedAt: now, durationSeconds: 30, completedItems: body.completedItems })
    })
    const { wrapper } = await mountPage()
    await wrapper.findAll('[data-testid="quiz-option"]')[0]!.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="next-question"]').trigger('click')
    await wrapper.findAll('[data-testid="quiz-option"]')[0]!.trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="retry-completion"]').exists()).toBe(true)
    expect(callsFor(fetchMock, '/api/v1/study/quiz/answer')).toHaveLength(2)
    await wrapper.get('[data-testid="retry-completion"]').trigger('click')
    await flushPromises()

    expect(callsFor(fetchMock, '/api/v1/study/quiz/answer')).toHaveLength(2)
    expect(callsFor(fetchMock, `/api/v1/study/sessions/${sessionA}/complete`)).toHaveLength(2)
    expect(wrapper.find('[data-testid="session-summary"]').exists()).toBe(true)
  })

  it('waits for a pending accepted answer on navigation and closes with the committed count', async () => {
    const pending = deferred<Response>()
    const fetchMock = installBackend((path) => path === '/api/v1/study/quiz/answer' ? pending.promise : undefined)
    const { router, wrapper } = await mountPage()
    await wrapper.findAll('[data-testid="quiz-option"]')[0]!.trigger('click')

    const navigation = router.push('/next')
    await flushPromises()
    expect(router.currentRoute.value.path).not.toBe('/next')
    expect(callsFor(fetchMock, `/api/v1/study/sessions/${sessionA}/complete`)).toHaveLength(0)
    pending.resolve(json(answer(questionA, optionA, true)))
    await navigation
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/next')
    const completion = callsFor(fetchMock, `/api/v1/study/sessions/${sessionA}/complete`)
    expect(completion).toHaveLength(1)
    expect(JSON.parse(String(completion[0]?.[1]?.body))).toEqual({ completedItems: 1 })
  })

  it('sends one keepalive close on unload and ignores an answer that settles after logout', async () => {
    const pending = deferred<Response>()
    const fetchMock = installBackend((path) => path === '/api/v1/study/quiz/answer' ? pending.promise : undefined)
    const { auth, study, wrapper } = await mountPage()
    await wrapper.findAll('[data-testid="quiz-option"]')[0]!.trigger('click')

    auth.user = null
    auth.accessToken = null
    pending.resolve(json(answer(questionA, optionA, true)))
    await flushPromises()
    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(new Event('beforeunload'))

    expect(study.activeSession).toBeNull()
    expect(study.completedItems).toBe(0)
    expect(wrapper.find('[data-testid="quiz-feedback"]').exists()).toBe(false)
    expect(callsFor(fetchMock, `/api/v1/study/sessions/${sessionA}/complete`)).toHaveLength(1)
    expect(callsFor(fetchMock, `/api/v1/study/sessions/${sessionA}/complete`)[0]?.[1]).toMatchObject({
      keepalive: true,
      credentials: 'omit',
    })
  })

  it('closes the old route generation and never installs its late issuance over the new deck', async () => {
    const oldIssuance = deferred<Response>()
    const fetchMock = installBackend((path, init) => {
      if (path !== '/api/v1/study/quiz') return undefined
      const body = JSON.parse(String(init.body)) as { deckId: string }
      return body.deckId === deckA ? oldIssuance.promise : json({ questions: [quiz.questions[1]!] })
    })
    const { router, study, wrapper } = await mountPage()

    const navigation = router.push(`/study/${deckB}/quiz`)
    await flushPromises()
    oldIssuance.resolve(json(quiz))
    await navigation
    await flushPromises()

    expect(study.activeSession?.id).toBe(sessionB)
    expect(wrapper.get('[data-testid="quiz-prompt"]').text()).toBe(quiz.questions[1]?.prompt)
    expect(wrapper.text()).not.toContain(quiz.questions[0]?.prompt)
    expect(callsFor(fetchMock, `/api/v1/study/sessions/${sessionA}/complete`)).toHaveLength(1)
  })
})
