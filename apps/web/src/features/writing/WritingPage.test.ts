import type { DeckDetail, StudySessionDto } from '@hanzi/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter, RouterLink, RouterView } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { useStudyStore } from '../study/study.store'
import { WritingDataUnavailable, type WritingQuizResult } from './writer.adapter'
import WritingPage from './WritingPage.vue'
import WritingCanvas from './components/WritingCanvas.vue'

const writing = vi.hoisted(() => {
  const adapter = {
    load: vi.fn(),
    startQuiz: vi.fn(),
    cancelActiveStroke: vi.fn(),
    restartQuiz: vi.fn(),
    animate: vi.fn(),
    showHint: vi.fn(),
    updateDimensions: vi.fn(),
    dispose: vi.fn(),
  }
  return {
    adapter,
    createWriterAdapter: vi.fn(() => adapter),
  }
})

vi.mock('./writer.adapter', async (importOriginal) => ({
  ...await importOriginal<typeof import('./writer.adapter')>(),
  createWriterAdapter: writing.createWriterAdapter,
}))

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}
const otherUser = {
  ...user,
  id: '10000000-0000-4000-8000-000000000002',
  email: 'lan@example.com',
  displayName: 'Lan',
}
const deckId = '20000000-0000-4000-8000-000000000001'
const sessionId = '40000000-0000-4000-8000-000000000001'
const now = '2026-08-07T14:00:00.000Z'
const writingPageLifecycleRepetitions = Array.from(
  { length: Math.max(1, Number.parseInt(process.env.WRITING_PAGE_LIFECYCLE_REPETITIONS ?? '1', 10) || 1) },
  (_value, index) => index + 1,
)
const pendingAttemptOrders = writingPageLifecycleRepetitions.flatMap((repetition) =>
  (['response-before-navigation', 'response-after-navigation'] as const).map((order) => [order, repetition] as const),
)
const authLifecycleCases = writingPageLifecycleRepetitions.flatMap((repetition) =>
  (['logout', 'crossover'] as const).flatMap((invalidation) =>
    (['response-before-invalidation', 'response-after-invalidation'] as const).map(
      (order) => [invalidation, order, repetition] as const,
    ),
  ),
)

const deck: DeckDetail = {
  id: deckId,
  title: 'Hán tự nhập môn',
  description: 'Luyện các chữ đầu tiên',
  visibility: 'PUBLIC',
  hskLevel: 'HSK1',
  tags: ['starter'],
  sourceDeckId: null,
  owner: { id: user.id, displayName: user.displayName },
  version: 1,
  createdAt: now,
  updatedAt: now,
  canEdit: false,
  canCopy: true,
  cards: [
    {
      id: '30000000-0000-4000-8000-000000000001',
      position: 1,
      hanzi: '你好，你！',
      pinyin: 'nǐ hǎo',
      meaningVi: 'xin chào',
      exampleZh: undefined,
      examplePinyin: undefined,
      exampleVi: undefined,
    },
    {
      id: '30000000-0000-4000-8000-000000000002',
      position: 2,
      hanzi: '好学',
      pinyin: 'hào xué',
      meaningVi: 'ham học',
      exampleZh: undefined,
      examplePinyin: undefined,
      exampleVi: undefined,
    },
    {
      id: '30000000-0000-4000-8000-000000000003',
      position: 3,
      hanzi: 'A中A你。',
      pinyin: 'zhōng',
      meaningVi: 'ở giữa',
      exampleZh: undefined,
      examplePinyin: undefined,
      exampleVi: undefined,
    },
  ],
}

const mounted: VueWrapper[] = []

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function session(completedItems = 0): StudySessionDto {
  return {
    id: sessionId,
    userId: user.id,
    deckId,
    mode: 'WRITING',
    startedAt: now,
    endedAt: null,
    durationSeconds: null,
    completedItems,
  }
}

type RequestHook = (
  path: string,
  init: RequestInit,
  occurrence: number,
) => Response | Promise<Response> | undefined

function installBackend(options: { deck?: DeckDetail; hook?: RequestHook } = {}) {
  const counts = new Map<string, number>()
  let attemptNumber = 0
  const fetchMock = vi.fn(async (input: RequestInfo | URL, rawInit?: RequestInit) => {
    const path = String(input)
    const init = rawInit ?? {}
    const occurrence = (counts.get(path) ?? 0) + 1
    counts.set(path, occurrence)
    const custom = options.hook?.(path, init, occurrence)
    if (custom) return await custom
    if (path === `/api/v1/decks/${deckId}`) return json(options.deck ?? deck)
    if (path === '/api/v1/study/sessions') return json(session(), 201)
    if (path === '/api/v1/writing/attempts') {
      attemptNumber += 1
      return json({
        attemptId: `70000000-0000-4000-8000-${String(attemptNumber).padStart(12, '0')}`,
        answeredAt: now,
      })
    }
    if (path === `/api/v1/study/sessions/${sessionId}/complete`) {
      const body = JSON.parse(String(init.body)) as { completedItems: number }
      return json({
        ...session(body.completedItems),
        endedAt: '2026-08-07T14:01:00.000Z',
        durationSeconds: 60,
      })
    }
    throw new Error(`Unexpected request: ${path} ${rawInit?.method ?? 'GET'}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { counts, fetchMock }
}

function requestCalls(fetchMock: ReturnType<typeof vi.fn>, path: string) {
  return fetchMock.mock.calls.filter(([input]) => String(input) === path)
}

async function mountPage(path = `/write/${deckId}`) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore(pinia)
  auth.user = user
  auth.accessToken = 'writing-page-token'
  auth.isBootstrapped = true
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/write/:deckId', component: WritingPage },
      { path: '/next', component: { template: '<main>Trang tiếp theo</main>' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const Host = defineComponent({
    components: { RouterLink, RouterView },
    template: `
      <div data-testid="app-layout-test-host">
        <nav aria-label="Điều hướng chính">
          <RouterLink data-testid="layout-nav-link" to="/next">
            <span data-testid="layout-nav-copy">Tổng quan</span>
          </RouterLink>
        </nav>
        <RouterView />
      </div>
    `,
  })
  const wrapper = mount(Host, { attachTo: document.body, global: { plugins: [pinia, router] } })
  mounted.push(wrapper)
  await flushPromises()
  return { auth, wrapper, router, pinia, study: useStudyStore(pinia) }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, reject, resolve }
}

async function invalidateAuth(
  auth: ReturnType<typeof useAuthStore>,
  invalidation: 'logout' | 'crossover',
): Promise<void> {
  if (invalidation === 'logout') {
    await auth.logout()
  } else {
    auth.user = otherUser
    auth.accessToken = 'other-writing-token'
  }
}

function dispatchKey(
  key: string,
  target: EventTarget = document.body,
  overrides: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...overrides,
  })
  target.dispatchEvent(event)
  return event
}

beforeEach(() => {
  vi.clearAllMocks()
  writing.adapter.load.mockImplementation(async (character: string) => ({ character, strokeCount: 7 }))
  writing.adapter.animate.mockResolvedValue(undefined)
  writing.adapter.startQuiz.mockImplementation(() => new Promise(() => undefined))
  writing.adapter.cancelActiveStroke.mockImplementation(() => new Promise(() => undefined))
  writing.adapter.restartQuiz.mockImplementation(() => new Promise(() => undefined))
  writing.adapter.showHint.mockResolvedValue(undefined)
  writing.adapter.dispose.mockResolvedValue(undefined)
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  })
})

afterEach(async () => {
  while (mounted.length) mounted.pop()?.unmount()
  await flushPromises()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WritingPage queue and entry states', () => {
  it('uses a valid requested CJK character as the only practice target', async () => {
    installBackend()
    const { wrapper } = await mountPage(`/write/${deckId}?character=好`)

    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('好')
    expect(wrapper.get('[data-testid="writing-progress-copy"]').text()).toContain('1 / 1')
  })
  it('builds one ordered queue entry per unique CJK character using its first source card', async () => {
    const { fetchMock } = installBackend()
    const { wrapper } = await mountPage()

    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')
    expect(wrapper.get('[data-testid="writing-pinyin"]').text()).toBe('nǐ hǎo')
    expect(wrapper.get('[data-testid="writing-meaning"]').text()).toBe('xin chào')
    expect(wrapper.get('[data-testid="writing-progress-copy"]').text()).toBe('Chữ 1 / 4')
    expect(wrapper.get('[data-testid="writing-canvas"]').attributes('aria-label')).toContain('你')
    const startCalls = requestCalls(fetchMock, '/api/v1/study/sessions')
    expect(startCalls).toHaveLength(1)
    expect(JSON.parse(String(startCalls[0]?.[1]?.body))).toEqual({ mode: 'WRITING', deckId })
  })

  it('shows the no-CJK state without creating a writing session', async () => {
    const noCjkDeck: DeckDetail = {
      ...deck,
      cards: [{
        ...deck.cards[0]!,
        hanzi: 'Hello 123，！？',
        pinyin: 'hello',
        meaningVi: 'không có chữ Hán',
      }],
    }
    const { fetchMock } = installBackend({ deck: noCjkDeck })
    const { wrapper } = await mountPage()

    expect(wrapper.get('[data-testid="writing-no-cjk"]').text()).toContain('Bộ thẻ này chưa có chữ Hán để luyện viết')
    expect(wrapper.get('[data-testid="writing-page"]').attributes('aria-label')).toBe('Luyện viết chữ Hán')
    expect(wrapper.get('[data-testid="writing-page"]').attributes('aria-labelledby')).toBeUndefined()
    expect(wrapper.find('[data-testid="writing-canvas"]').exists()).toBe(false)
    expect(requestCalls(fetchMock, '/api/v1/study/sessions')).toHaveLength(0)
  })

  it('routes toolbar and safe H/R shortcuts through the current canvas while cancelling an active gesture', async () => {
    installBackend()
    const { wrapper } = await mountPage()

    await wrapper.get('[data-testid="writing-canvas"]').trigger('mousedown')
    await wrapper.get('[data-testid="writing-hint"]').trigger('click')
    await flushPromises()
    expect(writing.adapter.cancelActiveStroke).toHaveBeenCalledTimes(1)
    expect(writing.adapter.showHint).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="writing-canvas"] + [role="status"]').text()).toContain('gợi ý cho nét hiện tại')

    dispatchKey('h')
    dispatchKey('R')
    await flushPromises()
    expect(writing.adapter.showHint).toHaveBeenCalledTimes(2)
    expect(writing.adapter.restartQuiz).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="writing-canvas"] + [role="status"]').text()).toContain('bắt đầu lại')
  })

  it('ignores modified and form-control shortcuts and does not advance on Enter before persistence', async () => {
    const { fetchMock } = installBackend()
    const { wrapper } = await mountPage()
    const input = document.createElement('input')
    const button = document.createElement('button')
    document.body.append(input, button)

    dispatchKey('h')
    dispatchKey('r')
    await flushPromises()
    expect(writing.adapter.showHint).toHaveBeenCalledTimes(1)
    expect(writing.adapter.restartQuiz).toHaveBeenCalledTimes(1)

    dispatchKey('h', document.body, { ctrlKey: true })
    dispatchKey('r', document.body, { shiftKey: true })
    dispatchKey('h', document.body, { isComposing: true })
    const alreadyHandled = new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true })
    alreadyHandled.preventDefault()
    document.body.dispatchEvent(alreadyHandled)
    dispatchKey('h', input)
    dispatchKey('r', button)
    dispatchKey('Enter')
    await flushPromises()

    expect(writing.adapter.showHint).toHaveBeenCalledTimes(1)
    expect(writing.adapter.restartQuiz).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')
    expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(0)
  })

  it.each(['anchor', 'anchor descendant'] as const)(
    'leaves Enter from an AppLayout %s available after attempt persistence',
    async (targetKind) => {
      const quiz = deferred<WritingQuizResult>()
      writing.adapter.startQuiz.mockReturnValueOnce(quiz.promise)
      const { fetchMock } = installBackend()
      const { router, wrapper } = await mountPage()

      quiz.resolve({ character: '你', strokeCount: 7, mistakes: 0, hints: 0, completed: true })
      await flushPromises()
      expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1)

      const link = wrapper.get('[data-testid="layout-nav-link"]')
      const target = targetKind === 'anchor'
        ? link.element
        : wrapper.get('[data-testid="layout-nav-copy"]').element
      const navigationKeydown = vi.fn()
      link.element.addEventListener('keydown', navigationKeydown)
      const event = dispatchKey('Enter', target)
      await flushPromises()

      expect(event.defaultPrevented).toBe(false)
      expect(navigationKeydown).toHaveBeenCalledTimes(1)
      expect(router.currentRoute.value.path).toBe(`/write/${deckId}`)
      expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')
      expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1)
      expect(requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(0)
    },
  )

  it('leaves Enter on AppLayout navigation available while the writing summary is visible', async () => {
    const oneCharacterDeck: DeckDetail = {
      ...deck,
      cards: [{ ...deck.cards[0]!, hanzi: '你' }],
    }
    const quiz = deferred<WritingQuizResult>()
    writing.adapter.startQuiz.mockReturnValueOnce(quiz.promise)
    const { fetchMock } = installBackend({ deck: oneCharacterDeck })
    const { router, wrapper } = await mountPage()

    quiz.resolve({ character: '你', strokeCount: 7, mistakes: 0, hints: 0, completed: true })
    await flushPromises()
    await wrapper.get('[data-testid="writing-next"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="writing-summary"]').exists()).toBe(true)

    const link = wrapper.get('[data-testid="layout-nav-link"]')
    const navigationKeydown = vi.fn()
    link.element.addEventListener('keydown', navigationKeydown)
    const event = dispatchKey('Enter', wrapper.get('[data-testid="layout-nav-copy"]').element)
    await flushPromises()

    expect(event.defaultPrevented).toBe(false)
    expect(navigationKeydown).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.path).toBe(`/write/${deckId}`)
    expect(wrapper.find('[data-testid="writing-summary"]').exists()).toBe(true)
    expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1)
    expect(requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(1)

    await link.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/next')
  })

  it('retries a completed attempt with one stable body and key before Enter advances to the next unique character', async () => {
    const quiz = deferred<WritingQuizResult>()
    writing.adapter.startQuiz.mockReturnValueOnce(quiz.promise)
    const { fetchMock } = installBackend({
      hook: (path, _init, occurrence) => {
        if (path === '/api/v1/writing/attempts' && occurrence === 1) {
          return Promise.reject(new Error('lost response with private transport detail'))
        }
        return undefined
      },
    })
    const { wrapper, study } = await mountPage()

    quiz.resolve({ character: '你', strokeCount: 7, mistakes: 2, hints: 1, completed: true })
    await flushPromises()

    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')
    expect(wrapper.get('[role="alert"]').text()).toContain('thử lưu lại')
    expect(wrapper.find('[data-testid="writing-hint"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="writing-restart"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="writing-retry-data"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="writing-skip"]').exists()).toBe(false)
    expect(study.completedItems).toBe(0)
    const firstCall = requestCalls(fetchMock, '/api/v1/writing/attempts')[0]!
    expect(JSON.parse(String(firstCall[1]?.body))).toEqual({
      sessionId,
      deckId,
      cardId: deck.cards[0]!.id,
      character: '你',
      strokeCount: 7,
      mistakes: 2,
      hints: 1,
      completed: true,
    })

    await wrapper.get('[data-testid="writing-retry-attempt"]').trigger('click')
    await flushPromises()
    const attempts = requestCalls(fetchMock, '/api/v1/writing/attempts')
    expect(attempts).toHaveLength(2)
    expect(attempts[1]?.[1]?.body).toBe(attempts[0]?.[1]?.body)
    expect(new Headers(attempts[1]?.[1]?.headers).get('idempotency-key')).toBe(
      new Headers(attempts[0]?.[1]?.headers).get('idempotency-key'),
    )
    expect(study.completedItems).toBe(1)
    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')

    dispatchKey('Enter')
    await flushPromises()
    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('好')
    expect(wrapper.get('[data-testid="writing-pinyin"]').text()).toBe('nǐ hǎo')
    expect(wrapper.get('[data-testid="writing-progress-copy"]').text()).toBe('Chữ 2 / 4')
  })

  it('retries unavailable local data on the same character without recording or advancing', async () => {
    writing.adapter.load
      .mockRejectedValueOnce(new WritingDataUnavailable('你'))
      .mockResolvedValueOnce({ character: '你', strokeCount: 7 })
    const { fetchMock } = installBackend()
    const { wrapper } = await mountPage()

    expect(wrapper.get('[data-testid="writing-unavailable"]').text()).toContain('Không có dữ liệu nét cho chữ 你')
    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')
    expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(0)

    await wrapper.get('[data-testid="writing-retry-data"]').trigger('click')
    await flushPromises()

    expect(writing.adapter.load).toHaveBeenCalledTimes(2)
    expect(writing.adapter.load).toHaveBeenNthCalledWith(2, '你')
    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')
    expect(wrapper.find('[data-testid="writing-unavailable"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="writing-hint"]').text()).toBe('Gợi ý nét')
    expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(0)
  })

  it('records an explicit unavailable skip with zero strokes and shows the distinct all-unavailable summary', async () => {
    const oneCharacterDeck: DeckDetail = {
      ...deck,
      cards: [{ ...deck.cards[0]!, hanzi: '你' }],
    }
    writing.adapter.load.mockRejectedValueOnce(new WritingDataUnavailable('你'))
    const { fetchMock } = installBackend({ deck: oneCharacterDeck })
    const { wrapper, study } = await mountPage()

    await wrapper.get('[data-testid="writing-skip"]').trigger('click')
    await flushPromises()
    const attemptCall = requestCalls(fetchMock, '/api/v1/writing/attempts')[0]!
    expect(JSON.parse(String(attemptCall[1]?.body))).toEqual({
      sessionId,
      deckId,
      cardId: oneCharacterDeck.cards[0]!.id,
      character: '你',
      strokeCount: 0,
      mistakes: 0,
      hints: 0,
      completed: false,
    })
    expect(study.completedItems).toBe(0)
    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')

    await wrapper.get('[data-testid="writing-next"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="writing-all-unavailable"]').text()).toContain('không có dữ liệu nét')
    expect(wrapper.find('[data-testid="writing-no-cjk"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="writing-canvas"]').exists()).toBe(false)
  })

  it('counts persisted progress and renders the completed-session summary after the final next action', async () => {
    const oneCharacterDeck: DeckDetail = {
      ...deck,
      cards: [{ ...deck.cards[0]!, hanzi: '你' }],
    }
    const quiz = deferred<WritingQuizResult>()
    writing.adapter.startQuiz.mockReturnValueOnce(quiz.promise)
    const { fetchMock } = installBackend({ deck: oneCharacterDeck })
    const { wrapper } = await mountPage()

    quiz.resolve({ character: '你', strokeCount: 7, mistakes: 0, hints: 0, completed: true })
    await flushPromises()
    expect(wrapper.get('progress').attributes('value')).toBe('1')
    expect(wrapper.get('[data-testid="writing-progress-copy"]').text()).toBe('Chữ 1 / 1')

    await wrapper.get('[data-testid="writing-next"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="writing-summary"]').text()).toContain('Hoàn thành phiên luyện viết')
    expect(wrapper.get('[data-testid="writing-summary"]').text()).toContain('1 chữ')
    expect(wrapper.get('[data-testid="writing-page"]').attributes('aria-label')).toBe('Luyện viết chữ Hán')
    expect(wrapper.get('[data-testid="writing-page"]').attributes('aria-labelledby')).toBeUndefined()
    expect(wrapper.find('[data-testid="writing-all-unavailable"]').exists()).toBe(false)
    const closeCall = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)[0]!
    expect(JSON.parse(String(closeCall[1]?.body))).toEqual({ completedItems: 1 })
  })

  it('coalesces duplicate canvas completion and ignores repeated Enter until the attempt settles', async () => {
    const response = deferred<Response>()
    const { fetchMock } = installBackend({
      hook: (path) => path === '/api/v1/writing/attempts' ? response.promise : undefined,
    })
    const { wrapper } = await mountPage()
    const result: WritingQuizResult = { character: '你', strokeCount: 7, mistakes: 1, hints: 0, completed: true }
    const canvas = wrapper.findComponent(WritingCanvas)

    canvas.vm.$emit('complete', result)
    canvas.vm.$emit('complete', { ...result })
    dispatchKey('Enter')
    dispatchKey('Enter')
    await vi.waitFor(() => expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1))
    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')

    response.resolve(json({ attemptId: '70000000-0000-4000-8000-000000000010', answeredAt: now }))
    await flushPromises()
    dispatchKey('Enter')
    dispatchKey('Enter')
    await flushPromises()

    expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1)
    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('好')
  })

  it.each(['completion-before-skip-response', 'completion-after-skip-response'] as const)(
    'keeps an unavailable skip authoritative during %s',
    async (order) => {
      const response = deferred<Response>()
      writing.adapter.load.mockRejectedValueOnce(new WritingDataUnavailable('你'))
      const { fetchMock } = installBackend({
        hook: (path) => path === '/api/v1/writing/attempts' ? response.promise : undefined,
      })
      const { wrapper, study } = await mountPage()
      const canvas = wrapper.findComponent(WritingCanvas)
      const lateCompletion: WritingQuizResult = {
        character: '你', strokeCount: 7, mistakes: 0, hints: 0, completed: true,
      }

      await wrapper.get('[data-testid="writing-skip"]').trigger('click')
      await vi.waitFor(() => expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1))
      if (order === 'completion-before-skip-response') canvas.vm.$emit('complete', lateCompletion)
      response.resolve(json({ attemptId: '70000000-0000-4000-8000-000000000011', answeredAt: now }))
      await flushPromises()
      if (order === 'completion-after-skip-response') canvas.vm.$emit('complete', lateCompletion)
      await flushPromises()

      const attempts = requestCalls(fetchMock, '/api/v1/writing/attempts')
      expect(attempts).toHaveLength(1)
      expect(JSON.parse(String(attempts[0]?.[1]?.body))).toMatchObject({
        character: '你', strokeCount: 0, completed: false,
      })
      expect(study.completedItems).toBe(0)
      expect(wrapper.get('[aria-live="polite"]').text()).toContain('Đã bỏ qua chữ 你')

      await wrapper.get('[data-testid="writing-next"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('好')
    },
  )

  it('keeps the first close snapshot stable across a failed close, double-submit, and retry', async () => {
    const oneCharacterDeck: DeckDetail = {
      ...deck,
      cards: [{ ...deck.cards[0]!, hanzi: '你' }],
    }
    const quiz = deferred<WritingQuizResult>()
    writing.adapter.startQuiz.mockReturnValueOnce(quiz.promise)
    const closePath = `/api/v1/study/sessions/${sessionId}/complete`
    const { fetchMock } = installBackend({
      deck: oneCharacterDeck,
      hook: (path, _init, occurrence) => {
        if (path === closePath && occurrence === 1) {
          return json({ error: { code: 'REQUEST_FAILED', message: 'private close detail' } }, 500)
        }
        return undefined
      },
    })
    const { wrapper } = await mountPage()

    quiz.resolve({ character: '你', strokeCount: 7, mistakes: 0, hints: 0, completed: true })
    await flushPromises()
    await wrapper.get('[data-testid="writing-next"]').trigger('click')
    await wrapper.get('[data-testid="writing-next"]').trigger('click')
    await flushPromises()

    expect(requestCalls(fetchMock, closePath)).toHaveLength(1)
    expect(wrapper.get('[role="alert"]').text()).toContain('chưa thể kết thúc phiên')
    expect(wrapper.get('[role="alert"]').text()).not.toContain('private close detail')

    await wrapper.get('[data-testid="writing-retry-completion"]').trigger('click')
    await flushPromises()

    const closeCalls = requestCalls(fetchMock, closePath)
    expect(closeCalls).toHaveLength(2)
    expect(closeCalls[1]?.[1]?.body).toBe(closeCalls[0]?.[1]?.body)
    expect(JSON.parse(String(closeCalls[0]?.[1]?.body))).toEqual({ completedItems: 1 })
    expect(wrapper.get('[data-testid="writing-summary"]').text()).toContain('1 chữ')
  })

  it('retries a failed final close with Enter while the summary is not yet visible', async () => {
    const oneCharacterDeck: DeckDetail = {
      ...deck,
      cards: [{ ...deck.cards[0]!, hanzi: '你' }],
    }
    const quiz = deferred<WritingQuizResult>()
    writing.adapter.startQuiz.mockReturnValueOnce(quiz.promise)
    const closePath = `/api/v1/study/sessions/${sessionId}/complete`
    const { fetchMock } = installBackend({
      deck: oneCharacterDeck,
      hook: (path, _init, occurrence) => path === closePath && occurrence === 1
        ? json({ error: { code: 'REQUEST_FAILED', message: 'close failed' } }, 500)
        : undefined,
    })
    const { wrapper } = await mountPage()

    quiz.resolve({ character: '你', strokeCount: 7, mistakes: 0, hints: 0, completed: true })
    await flushPromises()
    await wrapper.get('[data-testid="writing-next"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="writing-summary"]').exists()).toBe(false)
    expect(requestCalls(fetchMock, closePath)).toHaveLength(1)

    const retry = dispatchKey('Enter')
    await flushPromises()

    expect(retry.defaultPrevented).toBe(true)
    expect(requestCalls(fetchMock, closePath)).toHaveLength(2)
    expect(wrapper.find('[data-testid="writing-summary"]').exists()).toBe(true)
  })
})

describe('WritingPage lifecycle ownership', () => {
  it('awaits the real store completion response before leaving an exact-character writing target', async () => {
    const closing = deferred<Response>()
    const closePath = `/api/v1/study/sessions/${sessionId}/complete`
    const { fetchMock } = installBackend({
      hook: (path) => path === closePath ? closing.promise : undefined,
    })
    const { router, study, wrapper } = await mountPage(`/write/${deckId}?character=你`)
    expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')

    const navigation = router.push('/next')
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe(`/write/${deckId}?character=你`)
    expect(requestCalls(fetchMock, closePath)).toHaveLength(1)
    expect(study.activeSession?.endedAt).toBeNull()

    closing.resolve(json({ ...session(), endedAt: now, durationSeconds: 1 }))
    await navigation
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/next')
    expect(requestCalls(fetchMock, closePath)).toHaveLength(1)
    expect(study.activeSession?.endedAt).toBe(now)
  })

  it.each(writingPageLifecycleRepetitions)(
    'waits for an accepted pending start on route leave and closes that exact session normally (repetition %i)',
    async () => {
      const starting = deferred<Response>()
      const { fetchMock } = installBackend({
        hook: (path) => path === '/api/v1/study/sessions' ? starting.promise : undefined,
      })
      const { router } = await mountPage()
      expect(requestCalls(fetchMock, '/api/v1/study/sessions')).toHaveLength(1)

      const navigation = router.push('/next')
      await flushPromises()
      expect(router.currentRoute.value.path).toBe(`/write/${deckId}`)

      starting.resolve(json(session(), 201))
      await navigation
      await flushPromises()

      expect(router.currentRoute.value.path).toBe('/next')
      const closes = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
      expect(closes).toHaveLength(1)
      expect(closes[0]?.[1]?.keepalive).not.toBe(true)
      expect(closes[0]?.[1]?.credentials).toBe('include')
      expect(JSON.parse(String(closes[0]?.[1]?.body))).toEqual({ completedItems: 0 })
    },
  )

  it.each(writingPageLifecycleRepetitions)(
    'sends one captured-authority keepalive close on direct unmount (repetition %i)',
    async () => {
      const { fetchMock } = installBackend()
      const { wrapper } = await mountPage()

      wrapper.unmount()
      await flushPromises()

      const closes = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
      expect(closes).toHaveLength(1)
      expect(closes[0]?.[1]).toMatchObject({ keepalive: true, credentials: 'omit' })
      expect(new Headers(closes[0]?.[1]?.headers).get('authorization')).toBe('Bearer writing-page-token')
      expect(JSON.parse(String(closes[0]?.[1]?.body))).toEqual({ completedItems: 0 })
    },
  )

  it.each(writingPageLifecycleRepetitions)(
    'marks a pending start stale on beforeunload and cleans its accepted session once (repetition %i)',
    async () => {
      const starting = deferred<Response>()
      const { fetchMock } = installBackend({
        hook: (path) => path === '/api/v1/study/sessions' ? starting.promise : undefined,
      })
      const { study, wrapper } = await mountPage()

      window.dispatchEvent(new Event('beforeunload'))
      window.dispatchEvent(new Event('beforeunload'))
      starting.resolve(json(session(), 201))
      await flushPromises()
      wrapper.unmount()
      await flushPromises()

      const closes = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
      expect(closes).toHaveLength(1)
      expect(closes[0]?.[1]).toMatchObject({ keepalive: true, credentials: 'omit' })
      expect(JSON.parse(String(closes[0]?.[1]?.body))).toEqual({ completedItems: 0 })
      expect(study.activeSession).toBeNull()
    },
  )

  it.each(writingPageLifecycleRepetitions)(
    'cleans a start accepted after direct unmount without publishing stale page or store state (repetition %i)',
    async () => {
      const starting = deferred<Response>()
      const { fetchMock } = installBackend({
        hook: (path) => path === '/api/v1/study/sessions' ? starting.promise : undefined,
      })
      const { study, wrapper } = await mountPage()

      wrapper.unmount()
      const textAtUnmount = wrapper.text()
      starting.resolve(json(session(), 201))
      await flushPromises()

      const closes = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
      expect(closes).toHaveLength(1)
      expect(closes[0]?.[1]).toMatchObject({ keepalive: true, credentials: 'omit' })
      expect(new Headers(closes[0]?.[1]?.headers).get('authorization')).toBe('Bearer writing-page-token')
      expect(JSON.parse(String(closes[0]?.[1]?.body))).toEqual({ completedItems: 0 })
      expect(study.activeSession).toBeNull()
      expect(study.completedItems).toBe(0)
      expect(wrapper.element.isConnected).toBe(false)
      expect(wrapper.text()).toBe(textAtUnmount)
    },
  )

  it.each(pendingAttemptOrders)(
    'settles a pending attempt around route teardown without duplicate close (%s, repetition %i)',
    async (order) => {
      const attemptResponse = deferred<Response>()
      const { fetchMock } = installBackend({
        hook: (path) => path === '/api/v1/writing/attempts' ? attemptResponse.promise : undefined,
      })
      const { wrapper, router } = await mountPage()
      const result: WritingQuizResult = {
        character: '你', strokeCount: 7, mistakes: 0, hints: 0, completed: true,
      }
      wrapper.findComponent(WritingCanvas).vm.$emit('complete', result)
      await vi.waitFor(() => expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1))

      let navigation: Promise<unknown>
      if (order === 'response-before-navigation') {
        attemptResponse.resolve(json({ attemptId: '70000000-0000-4000-8000-000000000020', answeredAt: now }))
        await flushPromises()
        navigation = router.push('/next')
      } else {
        navigation = router.push('/next')
        await flushPromises()
        expect(router.currentRoute.value.path).toBe(`/write/${deckId}`)
        expect(requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(0)
        attemptResponse.resolve(json({ attemptId: '70000000-0000-4000-8000-000000000020', answeredAt: now }))
      }

      await navigation
      await flushPromises()

      expect(router.currentRoute.value.path).toBe('/next')
      expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1)
      const closes = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
      expect(closes).toHaveLength(1)
      expect(closes[0]?.[1]?.keepalive).not.toBe(true)
      expect(JSON.parse(String(closes[0]?.[1]?.body))).toEqual({ completedItems: 1 })
      expect(wrapper.text()).not.toContain('Hán tự nhập môn')
    },
  )

  it.each(writingPageLifecycleRepetitions)(
    'normally closes the old session before a deck-id route update publishes the next deck (repetition %i)',
    async () => {
      const nextDeckId = '20000000-0000-4000-8000-000000000002'
      const nextSessionId = '40000000-0000-4000-8000-000000000002'
      const closing = deferred<Response>()
      const closePath = `/api/v1/study/sessions/${sessionId}/complete`
      const nextDeck: DeckDetail = {
        ...deck,
        id: nextDeckId,
        title: 'Bộ chữ của Lan',
        cards: [{ ...deck.cards[0]!, id: '30000000-0000-4000-8000-000000000010', hanzi: '学' }],
      }
      const { fetchMock } = installBackend({
        hook: (path, _init, occurrence) => {
          if (path === closePath) return closing.promise
          if (path === `/api/v1/decks/${nextDeckId}`) return json(nextDeck)
          if (path === '/api/v1/study/sessions' && occurrence === 2) {
            return json({ ...session(), id: nextSessionId, deckId: nextDeckId }, 201)
          }
          return undefined
        },
      })
      const { wrapper, router } = await mountPage()

      const navigation = router.push(`/write/${nextDeckId}`)
      await flushPromises()
      expect(router.currentRoute.value.path).toBe(`/write/${deckId}`)
      expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')
      expect(requestCalls(fetchMock, `/api/v1/decks/${nextDeckId}`)).toHaveLength(0)

      closing.resolve(json({ ...session(), endedAt: now, durationSeconds: 1 }))
      await navigation
      await flushPromises()

      const oldCloses = requestCalls(fetchMock, closePath)
      expect(oldCloses).toHaveLength(1)
      expect(oldCloses[0]?.[1]?.keepalive).not.toBe(true)
      expect(oldCloses[0]?.[1]?.credentials).toBe('include')
      expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('学')
      expect(wrapper.text()).toContain('Bộ chữ của Lan')
      expect(wrapper.text()).not.toContain('你好，你！')
    },
  )

  it.each(authLifecycleCases)(
    'writing auth lifecycle suppresses a start across %s with %s (repetition %i)',
    async (invalidation, order) => {
      const starting = deferred<Response>()
      const nextSessionId = '40000000-0000-4000-8000-000000000101'
      const nextDeck: DeckDetail = {
        ...deck,
        title: 'Bộ chữ riêng của Lan',
        owner: { id: otherUser.id, displayName: otherUser.displayName },
        cards: [{ ...deck.cards[0]!, id: '30000000-0000-4000-8000-000000000101', hanzi: '学' }],
      }
      const { fetchMock } = installBackend({
        hook: (path, _init, occurrence) => {
          if (path === `/api/v1/decks/${deckId}` && occurrence === 2) return json(nextDeck)
          if (path === '/api/v1/study/sessions' && occurrence === 1) return starting.promise
          if (path === '/api/v1/study/sessions' && occurrence === 2) {
            return json({ ...session(), id: nextSessionId, userId: otherUser.id }, 201)
          }
          if (path === '/api/v1/auth/logout') return new Response(null, { status: 204 })
          return undefined
        },
      })
      const { auth, wrapper, study } = await mountPage()

      if (order === 'response-before-invalidation') {
        starting.resolve(json(session(), 201))
        await flushPromises()
        expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('你')
        await invalidateAuth(auth, invalidation)
      } else {
        await invalidateAuth(auth, invalidation)
        starting.resolve(json(session(), 201))
      }
      await flushPromises()

      const cleanup = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
      expect(cleanup).toHaveLength(1)
      expect(cleanup[0]?.[1]).toMatchObject({ keepalive: true, credentials: 'omit' })
      expect(JSON.parse(String(cleanup[0]?.[1]?.body))).toEqual({ completedItems: 0 })
      expect(wrapper.text()).not.toContain('Hán tự nhập môn')
      expect(wrapper.text()).not.toContain('你')
      if (invalidation === 'logout') {
        expect(wrapper.find('[data-testid="writing-character"]').exists()).toBe(false)
        expect(study.activeSession).toBeNull()
      } else {
        expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('学')
        expect(wrapper.text()).toContain('Bộ chữ riêng của Lan')
        expect(study.activeSession).toMatchObject({ id: nextSessionId, userId: otherUser.id })
      }
    },
  )

  it.each(authLifecycleCases)(
    'writing auth lifecycle suppresses an attempt across %s with %s (repetition %i)',
    async (invalidation, order) => {
      const attemptResponse = deferred<Response>()
      const nextSessionId = '40000000-0000-4000-8000-000000000102'
      const nextDeck: DeckDetail = {
        ...deck,
        title: 'Phiên mới của Lan',
        owner: { id: otherUser.id, displayName: otherUser.displayName },
        cards: [{ ...deck.cards[0]!, id: '30000000-0000-4000-8000-000000000102', hanzi: '中' }],
      }
      const { fetchMock } = installBackend({
        hook: (path, _init, occurrence) => {
          if (path === '/api/v1/writing/attempts') return attemptResponse.promise
          if (path === `/api/v1/decks/${deckId}` && occurrence === 2) return json(nextDeck)
          if (path === '/api/v1/study/sessions' && occurrence === 2) {
            return json({ ...session(), id: nextSessionId, userId: otherUser.id }, 201)
          }
          if (path === '/api/v1/auth/logout') return new Response(null, { status: 204 })
          return undefined
        },
      })
      const { auth, wrapper, study } = await mountPage()
      wrapper.findComponent(WritingCanvas).vm.$emit('complete', {
        character: '你', strokeCount: 7, mistakes: 0, hints: 0, completed: true,
      } satisfies WritingQuizResult)
      await vi.waitFor(() => expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1))

      if (order === 'response-before-invalidation') {
        attemptResponse.resolve(json({ attemptId: '70000000-0000-4000-8000-000000000102', answeredAt: now }))
        await flushPromises()
        await invalidateAuth(auth, invalidation)
      } else {
        await invalidateAuth(auth, invalidation)
        attemptResponse.resolve(json({ attemptId: '70000000-0000-4000-8000-000000000102', answeredAt: now }))
      }
      await flushPromises()

      const cleanup = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
      expect(cleanup).toHaveLength(1)
      expect(cleanup[0]?.[1]).toMatchObject({ keepalive: true, credentials: 'omit' })
      expect(JSON.parse(String(cleanup[0]?.[1]?.body))).toEqual({
        completedItems: order === 'response-before-invalidation' ? 1 : 0,
      })
      expect(requestCalls(fetchMock, '/api/v1/writing/attempts')).toHaveLength(1)
      expect(wrapper.text()).not.toContain('Hán tự nhập môn')
      expect(wrapper.text()).not.toContain('你')
      if (invalidation === 'logout') {
        expect(study.activeSession).toBeNull()
        expect(study.completedItems).toBe(0)
      } else {
        expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('中')
        expect(study.activeSession).toMatchObject({ id: nextSessionId, userId: otherUser.id })
        expect(study.completedItems).toBe(0)
      }
    },
  )

  it.each(authLifecycleCases)(
    'writing auth lifecycle suppresses a close across %s with %s (repetition %i)',
    async (invalidation, order) => {
      const closing = deferred<Response>()
      const nextSessionId = '40000000-0000-4000-8000-000000000103'
      const closePath = `/api/v1/study/sessions/${sessionId}/complete`
      const oneCharacterDeck: DeckDetail = { ...deck, cards: [{ ...deck.cards[0]!, hanzi: '你' }] }
      const nextDeck: DeckDetail = {
        ...oneCharacterDeck,
        title: 'Luyện viết của Lan',
        owner: { id: otherUser.id, displayName: otherUser.displayName },
        cards: [{ ...deck.cards[0]!, id: '30000000-0000-4000-8000-000000000103', hanzi: '好' }],
      }
      const { fetchMock } = installBackend({
        deck: oneCharacterDeck,
        hook: (path, init, occurrence) => {
          if (path === closePath && init.keepalive === true) {
            return json({ ...session(1), endedAt: now, durationSeconds: 1 })
          }
          if (path === closePath && occurrence === 1) return closing.promise
          if (path === `/api/v1/decks/${deckId}` && occurrence === 2) return json(nextDeck)
          if (path === '/api/v1/study/sessions' && occurrence === 2) {
            return json({ ...session(), id: nextSessionId, userId: otherUser.id }, 201)
          }
          if (path === '/api/v1/auth/logout') return new Response(null, { status: 204 })
          return undefined
        },
      })
      const { auth, wrapper, study } = await mountPage()
      wrapper.findComponent(WritingCanvas).vm.$emit('complete', {
        character: '你', strokeCount: 7, mistakes: 0, hints: 0, completed: true,
      } satisfies WritingQuizResult)
      await flushPromises()
      await wrapper.get('[data-testid="writing-next"]').trigger('click')
      await vi.waitFor(() => expect(requestCalls(fetchMock, closePath)).toHaveLength(1))

      if (order === 'response-before-invalidation') {
        closing.resolve(json({ ...session(1), endedAt: now, durationSeconds: 60 }))
        await flushPromises()
        expect(wrapper.find('[data-testid="writing-summary"]').exists()).toBe(true)
        await invalidateAuth(auth, invalidation)
      } else {
        await invalidateAuth(auth, invalidation)
        closing.resolve(json({ ...session(1), endedAt: now, durationSeconds: 60 }))
      }
      await flushPromises()

      const closes = requestCalls(fetchMock, closePath)
      expect(closes.filter(([, init]) => init.keepalive === true)).toHaveLength(
        order === 'response-before-invalidation' ? 0 : 1,
      )
      expect(wrapper.find('[data-testid="writing-summary"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Hán tự nhập môn')
      expect(wrapper.text()).not.toContain('你')
      if (invalidation === 'logout') {
        expect(study.activeSession).toBeNull()
        expect(study.completedItems).toBe(0)
      } else {
        expect(wrapper.get('[data-testid="writing-character"]').text()).toBe('好')
        expect(wrapper.text()).toContain('Luyện viết của Lan')
        expect(study.activeSession).toMatchObject({ id: nextSessionId, userId: otherUser.id })
      }
    },
  )
})
