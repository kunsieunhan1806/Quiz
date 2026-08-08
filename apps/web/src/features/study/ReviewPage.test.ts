import type { DueReviewItem, RateCardResult, StudySessionDto } from '@hanzi/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { useStudyStore } from './study.store'
import ReviewPage from './ReviewPage.vue'

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}
const sessionId = '40000000-0000-4000-8000-000000000002'
const now = '2026-08-05T17:30:00.000Z'

const dueItems: DueReviewItem[] = [
  {
    deck: { id: '20000000-0000-4000-8000-000000000001', title: 'HSK 1 starter' },
    card: {
      id: '30000000-0000-4000-8000-000000000001',
      position: 7,
      hanzi: '学习',
      pinyin: 'xué xí',
      meaningVi: 'học tập',
      exampleZh: '我学习汉语。',
      examplePinyin: 'Wǒ xuéxí Hànyǔ.',
      exampleVi: 'Tôi học tiếng Trung.',
    },
    dueAt: '2026-07-31T06:00:00.000Z',
    intervalDays: 3,
    easeFactor: 2.35,
    repetitions: 2,
    lapses: 1,
  },
  {
    deck: { id: '20000000-0000-4000-8000-000000000002', title: 'Bộ cá nhân' },
    card: {
      id: '30000000-0000-4000-8000-000000000002',
      position: 2,
      hanzi: '朋友',
      pinyin: 'péng you',
      meaningVi: 'bạn bè',
      exampleZh: '他是我的朋友。',
      examplePinyin: 'Tā shì wǒ de péngyou.',
      exampleVi: 'Anh ấy là bạn của tôi.',
    },
    dueAt: '2026-08-01T06:00:00.000Z',
    intervalDays: 1,
    easeFactor: 2.5,
    repetitions: 1,
    lapses: 0,
  },
]

type RequestHook = (
  path: string,
  init: RequestInit,
  occurrence: number,
) => Response | Promise<Response> | undefined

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
    deckId: null,
    mode: 'REVIEW',
    startedAt: now,
    endedAt: null,
    durationSeconds: null,
    completedItems,
  }
}

function installBackend(options: {
  items?: DueReviewItem[]
  hook?: RequestHook
} = {}) {
  const counts = new Map<string, number>()
  const fetchMock = vi.fn(async (input: RequestInfo | URL, rawInit?: RequestInit) => {
    const path = String(input)
    const init = rawInit ?? {}
    const occurrence = (counts.get(path) ?? 0) + 1
    counts.set(path, occurrence)
    const custom = options.hook?.(path, init, occurrence)
    if (custom) return await custom

    if (path === '/api/v1/study/sessions') return json(session(), 201)
    if (path.startsWith('/api/v1/review/due')) {
      return json({ serverNow: now, items: options.items ?? dueItems })
    }
    if (path.startsWith('/api/v1/review/') && path.endsWith('/rate')) {
      const body = JSON.parse(String(init.body)) as { rating: RateCardResult['rating'] }
      const cardId = path.split('/').at(-2)!
      return json({
        attemptId: '70000000-0000-4000-8000-000000000201',
        answeredAt: now,
        cardId,
        rating: body.rating,
        dueAt: '2027-01-02T03:04:05.000Z',
        intervalDays: 150,
        easeFactor: 2.3,
        repetitions: 8,
        lapses: 1,
      } satisfies RateCardResult)
    }
    if (path === `/api/v1/study/sessions/${sessionId}/complete`) {
      const body = JSON.parse(String(init.body)) as { completedItems: number }
      return json({
        ...session(body.completedItems),
        endedAt: '2026-08-05T17:32:00.000Z',
        durationSeconds: 120,
      })
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, counts }
}

async function mountPage(path = '/review') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore(pinia)
  auth.user = user
  auth.accessToken = 'review-token'
  auth.isBootstrapped = true
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/review', component: ReviewPage },
      { path: '/next', component: { template: '<main>Trang tiếp theo</main>' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const Host = defineComponent({ components: { RouterView }, template: '<RouterView />' })
  const wrapper = mount(Host, { attachTo: document.body, global: { plugins: [pinia, router] } })
  mounted.push(wrapper)
  await flushPromises()
  return { wrapper, router, pinia, study: useStudyStore(pinia) }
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

function callsMatching(fetchMock: ReturnType<typeof vi.fn>, predicate: (path: string) => boolean) {
  return fetchMock.mock.calls.filter(([input]) => predicate(String(input)))
}

afterEach(async () => {
  while (mounted.length) mounted.pop()?.unmount()
  await flushPromises()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ReviewPage', () => {
  it('renders the server due order, hides the answer before reveal, and exposes four Vietnamese ratings only afterward', async () => {
    installBackend()
    const { wrapper } = await mountPage()

    expect(wrapper.get('[data-testid="review-deck-title"]').text()).toBe('HSK 1 starter')
    expect(wrapper.get('[data-testid="study-card-front"]').text()).toContain('学习')
    expect(wrapper.get('progress').attributes('aria-label')).toBe('Tiến độ ôn tập')
    expect(wrapper.get('[data-testid="study-card-back"]').attributes('aria-hidden')).toBe('true')
    const controls = wrapper.findAll<HTMLButtonElement>('[data-testid="rating-control"]')
    expect(controls.map((control) => control.text())).toEqual([
      expect.stringContaining('Quên'),
      expect.stringContaining('Khó'),
      expect.stringContaining('Tốt'),
      expect.stringContaining('Dễ'),
    ])
    expect(controls.every((control) => control.element.disabled)).toBe(true)

    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    expect(controls.every((control) => !control.element.disabled)).toBe(true)
  })

  it('removes a due item only after rating success, preserves server order, and displays the exact returned nextDue instant', async () => {
    let resolveRate!: (response: Response) => void
    const pendingRate = new Promise<Response>((resolve) => { resolveRate = resolve })
    const { fetchMock } = installBackend({
      hook(path) {
        if (path.endsWith('/rate')) return pendingRate
        return undefined
      },
    })
    const { wrapper, study } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    await wrapper.findAll('[data-testid="rating-control"]')[2]!.trigger('click')

    expect(wrapper.text()).toContain('学习')
    expect(wrapper.text()).not.toContain('朋友')
    expect(study.dueItems).toHaveLength(2)
    expect(wrapper.get('[data-testid="review-page"]').attributes('aria-busy')).toBe('true')

    resolveRate(json({
      attemptId: '70000000-0000-4000-8000-000000000202',
      answeredAt: now,
      cardId: dueItems[0]!.card.id,
      rating: 'GOOD',
      dueAt: '2027-03-04T05:06:07.000Z',
      intervalDays: 211,
      easeFactor: 2.35,
      repetitions: 9,
      lapses: 1,
    } satisfies RateCardResult))
    await flushPromises()

    expect(study.dueItems).toHaveLength(1)
    expect(wrapper.text()).toContain('朋友')
    expect(wrapper.get('[data-testid="review-deck-title"]').text()).toBe('Bộ cá nhân')
    expect(wrapper.get('[data-testid="next-due"]').attributes('datetime')).toBe('2027-03-04T05:06:07.000Z')
    expect(callsMatching(fetchMock, (path) => path.endsWith('/rate'))).toHaveLength(1)
  })

  it('keeps a failed rating in the queue, retries the same rating/key, and increments completedItems only on server replay', async () => {
    const rateInits: RequestInit[] = []
    installBackend({
      hook(path, init, occurrence) {
        if (!path.endsWith('/rate')) return undefined
        rateInits.push(init)
        if (occurrence === 1) return Promise.reject(new Error('response lost'))
        return json({
          attemptId: '70000000-0000-4000-8000-000000000203',
          answeredAt: now,
          cardId: dueItems[0]!.card.id,
          rating: 'HARD',
          dueAt: '2026-08-07T01:02:03.000Z',
          intervalDays: 2,
          easeFactor: 2.2,
          repetitions: 2,
          lapses: 1,
        } satisfies RateCardResult)
      },
    })
    const { wrapper, study } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    await wrapper.findAll('[data-testid="rating-control"]')[1]!.trigger('click')
    await flushPromises()

    expect(study.completedItems).toBe(0)
    expect(study.dueItems).toHaveLength(2)
    expect(wrapper.text()).toContain('学习')
    expect(wrapper.get('[data-testid="retry-action"]').text()).toContain('Khó')
    expect(wrapper.findAll<HTMLButtonElement>('[data-testid="rating-control"]').every((button) => button.element.disabled)).toBe(true)

    await wrapper.get('[data-testid="retry-action"]').trigger('click')
    await flushPromises()
    expect(new Headers(rateInits[1]!.headers).get('idempotency-key')).toBe(new Headers(rateInits[0]!.headers).get('idempotency-key'))
    expect(study.completedItems).toBe(1)
    expect(study.dueItems).toHaveLength(1)
  })

  it('never inserts an unseen deck card locally after the returned due queue is exhausted', async () => {
    const { fetchMock } = installBackend({ items: [dueItems[0]!] })
    const { wrapper, study } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    await wrapper.findAll('[data-testid="rating-control"]')[0]!.trigger('click')
    await flushPromises()

    expect(study.dueItems).toEqual([])
    expect(wrapper.text()).not.toContain('朋友')
    expect(callsMatching(fetchMock, (path) => path.includes('/decks/'))).toHaveLength(0)
    expect(callsMatching(fetchMock, (path) => path.startsWith('/api/v1/review/due'))).toHaveLength(1)
    expect(wrapper.find('[data-testid="session-summary"]').exists()).toBe(true)
  })

  it('closes an empty review session once and presents an accessible zero state without synthesizing cards', async () => {
    const { fetchMock } = installBackend({ items: [] })
    const { wrapper, study } = await mountPage()

    expect(wrapper.get('[data-testid="review-empty"]').text()).toContain('Không có thẻ đến hạn')
    expect(wrapper.find('[data-testid="study-card-surface"]').exists()).toBe(false)
    expect(study.dueItems).toEqual([])
    const closes = callsMatching(fetchMock, (path) => path === `/api/v1/study/sessions/${sessionId}/complete`)
    expect(closes).toHaveLength(1)
    expect(JSON.parse(String(closes[0]![1].body))).toEqual({ completedItems: 0 })
    expect(wrapper.get('[data-testid="review-status"]').attributes('aria-live')).toBe('polite')
  })

  it('retries only completion after the final due card was saved and removed', async () => {
    let resolveRetry!: (response: Response) => void
    const retryCompletion = new Promise<Response>((resolve) => { resolveRetry = resolve })
    const { fetchMock } = installBackend({
      items: [dueItems[0]!],
      hook(path, _init, occurrence) {
        if (path !== `/api/v1/study/sessions/${sessionId}/complete`) return undefined
        if (occurrence === 1) return Promise.reject(new Error('completion response lost'))
        return retryCompletion
      },
    })
    const { wrapper, study } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    await wrapper.findAll('[data-testid="rating-control"]')[2]!.trigger('click')
    await flushPromises()

    expect(study.completedItems).toBe(1)
    expect(study.dueItems).toEqual([])
    expect(wrapper.get('[role="alert"]').text()).toContain('Không thể kết nối')
    expect(wrapper.find('[data-testid="retry-completion"]').exists()).toBe(true)

    const retry = wrapper.get('[data-testid="retry-completion"]')
    await retry.trigger('click')
    await retry.trigger('click')
    expect(callsMatching(fetchMock, (path) => path === `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(2)
    expect(wrapper.get<HTMLButtonElement>('[data-testid="retry-completion"]').element.disabled).toBe(true)

    resolveRetry(json({ ...session(1), endedAt: now, durationSeconds: 45 }))
    await flushPromises()

    expect(wrapper.get('[data-testid="session-summary"]').text()).toContain('1 thẻ')
    expect(callsMatching(fetchMock, (path) => path.endsWith('/rate'))).toHaveLength(1)
    expect(callsMatching(fetchMock, (path) => path.startsWith('/api/v1/review/due'))).toHaveLength(1)
    expect(callsMatching(fetchMock, (path) => path === '/api/v1/study/sessions')).toHaveLength(1)
  })

  it('retries only completion when the initial due queue is empty', async () => {
    let resolveRetry!: (response: Response) => void
    const retryCompletion = new Promise<Response>((resolve) => { resolveRetry = resolve })
    const { fetchMock } = installBackend({
      items: [],
      hook(path, _init, occurrence) {
        if (path !== `/api/v1/study/sessions/${sessionId}/complete`) return undefined
        if (occurrence === 1) return Promise.reject(new Error('completion response lost'))
        return retryCompletion
      },
    })
    const { wrapper, study } = await mountPage()

    expect(study.completedItems).toBe(0)
    expect(study.dueItems).toEqual([])
    expect(wrapper.get('[role="alert"]').text()).toContain('Không thể kết nối')
    const retry = wrapper.get('[data-testid="retry-completion"]')

    await retry.trigger('click')
    await retry.trigger('click')
    expect(callsMatching(fetchMock, (path) => path === `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(2)

    resolveRetry(json({ ...session(0), endedAt: now, durationSeconds: 12 }))
    await flushPromises()

    expect(wrapper.get('[data-testid="review-empty"]').text()).toContain('Không có thẻ đến hạn')
    expect(callsMatching(fetchMock, (path) => path.startsWith('/api/v1/review/due'))).toHaveLength(1)
    expect(callsMatching(fetchMock, (path) => path === '/api/v1/study/sessions')).toHaveLength(1)
    expect(callsMatching(fetchMock, (path) => path.endsWith('/rate'))).toHaveLength(0)
  })

  it('accepts safe keyboard flip/rating but ignores editable, real-button, modifier, prevented, repeat, and composition events', async () => {
    installBackend()
    const { wrapper } = await mountPage()
    const input = document.createElement('textarea')
    wrapper.element.append(input)
    const realButton = wrapper.get('[data-testid="speaker-button"]').element

    const ignored = [
      dispatchKey(' ', input),
      dispatchKey('1', realButton),
      dispatchKey(' ', document.body, { ctrlKey: true }),
      dispatchKey(' ', document.body, { altKey: true }),
      dispatchKey(' ', document.body, { metaKey: true }),
      dispatchKey(' ', document.body, { shiftKey: true }),
      dispatchKey('R', document.body, { shiftKey: true }),
      dispatchKey(' ', document.body, { repeat: true }),
      dispatchKey(' ', document.body, { isComposing: true }),
    ]
    const alreadyPrevented = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    alreadyPrevented.preventDefault()
    document.body.dispatchEvent(alreadyPrevented)
    const beforeReveal = dispatchKey('1')

    expect(ignored.every((event) => !event.defaultPrevented)).toBe(true)
    expect(alreadyPrevented.defaultPrevented).toBe(true)
    expect(beforeReveal.defaultPrevented).toBe(false)
    expect(wrapper.get('[data-testid="study-card-back"]').attributes('aria-hidden')).toBe('true')

    const flip = dispatchKey(' ')
    await flushPromises()
    expect(flip.defaultPrevented).toBe(true)
    const shiftedRating = dispatchKey('1', document.body, { shiftKey: true })
    expect(shiftedRating.defaultPrevented).toBe(false)
    const rate = dispatchKey('4')
    expect(rate.defaultPrevented).toBe(true)
    await flushPromises()
    expect(wrapper.text()).toContain('朋友')
  })

  it('retries a failed due load inside the existing open session instead of abandoning it', async () => {
    const { fetchMock } = installBackend({
      hook(path, _init, occurrence) {
        if (path.startsWith('/api/v1/review/due') && occurrence === 1) {
          return Promise.reject(new Error('due queue offline'))
        }
        return undefined
      },
    })
    const { wrapper } = await mountPage()
    expect(wrapper.text()).toContain('Thử tải lại')

    await wrapper.get('button').trigger('click')
    await flushPromises()

    expect(callsMatching(fetchMock, (path) => path === '/api/v1/study/sessions')).toHaveLength(1)
    expect(callsMatching(fetchMock, (path) => path.startsWith('/api/v1/review/due'))).toHaveLength(2)
    expect(wrapper.text()).toContain('学习')
  })

  it('starts a new review session when retrying an initial session-start failure', async () => {
    const { fetchMock } = installBackend({
      hook(path, _init, occurrence) {
        if (path === '/api/v1/study/sessions' && occurrence === 1) {
          return Promise.reject(new Error('session service offline'))
        }
        return undefined
      },
    })
    const { wrapper } = await mountPage()
    expect(wrapper.text()).toContain('Thử tải lại')

    await wrapper.get('button').trigger('click')
    await flushPromises()

    expect(callsMatching(fetchMock, (path) => path === '/api/v1/study/sessions')).toHaveLength(2)
    expect(callsMatching(fetchMock, (path) => path.startsWith('/api/v1/review/due'))).toHaveLength(1)
    expect(wrapper.text()).toContain('学习')
  })

  it('waits for an in-flight review session start during route leave, then closes the accepted session', async () => {
    let resolveStart!: (response: Response) => void
    const starting = new Promise<Response>((resolve) => { resolveStart = resolve })
    const { fetchMock } = installBackend({
      hook(path) {
        if (path === '/api/v1/study/sessions') return starting
        return undefined
      },
    })
    const { router } = await mountPage()
    expect(callsMatching(fetchMock, (path) => path === '/api/v1/study/sessions')).toHaveLength(1)

    const navigation = router.push('/next')
    await flushPromises()
    expect(router.currentRoute.value.path).not.toBe('/next')

    resolveStart(json(session(), 201))
    await navigation
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/next')
    const closes = callsMatching(fetchMock, (path) => path === `/api/v1/study/sessions/${sessionId}/complete`)
    expect(closes).toHaveLength(1)
    expect(JSON.parse(String(closes[0]![1].body))).toEqual({ completedItems: 0 })
  })

  it('cleans an accepted review start that returns after direct unmount without publishing stale store state', async () => {
    let resolveStart!: (response: Response) => void
    const starting = new Promise<Response>((resolve) => { resolveStart = resolve })
    const { fetchMock } = installBackend({
      hook(path) {
        if (path === '/api/v1/study/sessions') return starting
        return undefined
      },
    })
    const { wrapper, study } = await mountPage()

    wrapper.unmount()
    expect(callsMatching(fetchMock, (path) => path === '/api/v1/study/sessions')[0]![1].signal).toBeUndefined()
    resolveStart(json(session(), 201))
    await flushPromises()

    const completions = callsMatching(fetchMock, (path) => path === `/api/v1/study/sessions/${sessionId}/complete`)
    expect(completions).toHaveLength(1)
    expect(completions[0]![1]).toMatchObject({ keepalive: true, credentials: 'omit' })
    expect(new Headers(completions[0]![1].headers).get('authorization')).toBe('Bearer review-token')
    expect(JSON.parse(String(completions[0]![1].body))).toEqual({ completedItems: 0 })
    expect(study.activeSession).toBeNull()
    expect(study.completedItems).toBe(0)
  })

  it('marks a pending review start stale on beforeunload and cleans it once if the response arrives', async () => {
    let resolveStart!: (response: Response) => void
    const starting = new Promise<Response>((resolve) => { resolveStart = resolve })
    const { fetchMock } = installBackend({
      hook(path) {
        if (path === '/api/v1/study/sessions') return starting
        return undefined
      },
    })
    const { study } = await mountPage()

    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(new Event('beforeunload'))
    resolveStart(json(session(), 201))
    await flushPromises()

    const completions = callsMatching(fetchMock, (path) => path === `/api/v1/study/sessions/${sessionId}/complete`)
    expect(completions).toHaveLength(1)
    expect(JSON.parse(String(completions[0]![1].body))).toEqual({ completedItems: 0 })
    expect(study.activeSession).toBeNull()
  })

  it('completes an already-published review session once on direct unmount', async () => {
    const { fetchMock } = installBackend()
    const { wrapper, study } = await mountPage()
    expect(study.activeSession?.id).toBe(sessionId)

    wrapper.unmount()
    await flushPromises()

    const completions = callsMatching(fetchMock, (path) => path === `/api/v1/study/sessions/${sessionId}/complete`)
    expect(completions).toHaveLength(1)
    expect(completions[0]![1]).toMatchObject({ keepalive: true })
    expect(JSON.parse(String(completions[0]![1].body))).toEqual({ completedItems: 0 })
  })

  it('coalesces pointer/keyboard last-item races, keeps controls disabled/busy, and publishes the first-close summary once', async () => {
    let resolveRate!: (response: Response) => void
    const pendingRate = new Promise<Response>((resolve) => { resolveRate = resolve })
    const { fetchMock } = installBackend({
      items: [dueItems[0]!],
      hook(path) {
        if (path.endsWith('/rate')) return pendingRate
        return undefined
      },
    })
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    const good = wrapper.findAll('[data-testid="rating-control"]')[2]!

    await good.trigger('click')
    const keyboardRace = dispatchKey('3')
    await good.trigger('click')
    expect(keyboardRace.defaultPrevented).toBe(false)
    expect(callsMatching(fetchMock, (path) => path.endsWith('/rate'))).toHaveLength(1)
    expect(wrapper.findAll<HTMLButtonElement>('[data-testid="rating-control"]').every((button) => button.element.disabled)).toBe(true)
    expect(wrapper.get('[data-testid="review-page"]').attributes('aria-busy')).toBe('true')

    resolveRate(json({
      attemptId: '70000000-0000-4000-8000-000000000204',
      answeredAt: now,
      cardId: dueItems[0]!.card.id,
      rating: 'GOOD',
      dueAt: '2026-08-06T17:30:00.000Z',
      intervalDays: 1,
      easeFactor: 2.5,
      repetitions: 1,
      lapses: 1,
    } satisfies RateCardResult))
    await flushPromises()

    expect(callsMatching(fetchMock, (path) => path.endsWith('/rate'))).toHaveLength(1)
    expect(callsMatching(fetchMock, (path) => path.endsWith('/complete'))).toHaveLength(1)
    expect(wrapper.get('[data-testid="session-summary"]').text()).toContain('1 thẻ')
  })

  it('aborts a stale due load and removes keyboard/speech listeners when the route unmounts', async () => {
    const listenerBalance = { added: 0, removed: 0 }
    const synthesis = {
      cancel: vi.fn(),
      speak: vi.fn(),
      getVoices: vi.fn(() => []),
      addEventListener: vi.fn(() => { listenerBalance.added += 1 }),
      removeEventListener: vi.fn(() => { listenerBalance.removed += 1 }),
    }
    class Utterance {
      lang = ''
      rate = 1
      voice: SpeechSynthesisVoice | null = null
      constructor(readonly text: string) {}
    }
    vi.stubGlobal('speechSynthesis', synthesis)
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    const observedDue = { signal: null as AbortSignal | null }
    installBackend({
      hook(path, init) {
        if (!path.startsWith('/api/v1/review/due')) return undefined
        observedDue.signal = init.signal ?? null
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
      },
    })
    const { router, study } = await mountPage()

    await router.push('/next')
    await flushPromises()

    expect(observedDue.signal).not.toBeNull()
    expect(observedDue.signal?.aborted).toBe(true)
    expect(study.dueItems).toEqual([])
    expect(listenerBalance.added).toBe(1)
    expect(listenerBalance.removed).toBe(1)
    const stray = dispatchKey(' ')
    expect(stray.defaultPrevented).toBe(false)
  })
})
