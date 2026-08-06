import type { DeckDetail, RateCardResult, StudySessionDto } from '@hanzi/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { useStudyStore } from './study.store'
import FlashcardPage from './FlashcardPage.vue'

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}
const deckId = '20000000-0000-4000-8000-000000000001'
const sessionId = '40000000-0000-4000-8000-000000000001'
const now = '2026-08-05T17:30:00.000Z'

const deck: DeckDetail = {
  id: deckId,
  title: 'Hán tự nhập môn',
  description: 'Hai thẻ đầu tiên',
  visibility: 'PUBLIC',
  hskLevel: 'HSK1',
  tags: ['starter'],
  sourceDeckId: null,
  owner: { id: user.id, displayName: 'Mai' },
  version: 1,
  createdAt: now,
  updatedAt: now,
  canEdit: true,
  canCopy: false,
  cards: [
    {
      id: '30000000-0000-4000-8000-000000000001',
      position: 1,
      hanzi: '你好',
      pinyin: 'nǐ hǎo',
      meaningVi: 'xin chào',
      exampleZh: '你好，老师。',
      examplePinyin: 'Nǐ hǎo, lǎoshī.',
      exampleVi: 'Xin chào thầy giáo.',
    },
    {
      id: '30000000-0000-4000-8000-000000000002',
      position: 2,
      hanzi: '谢谢',
      pinyin: 'xiè xie',
      meaningVi: 'cảm ơn',
      exampleZh: '谢谢你。',
      examplePinyin: 'Xièxie nǐ.',
      exampleVi: 'Cảm ơn bạn.',
    },
  ],
}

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
    deckId,
    mode: 'FLASHCARD',
    startedAt: now,
    endedAt: null,
    durationSeconds: null,
    completedItems,
  }
}

function installBackend(options: {
  deck?: DeckDetail
  hook?: RequestHook
} = {}) {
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
    if (path === '/api/v1/study/attempts') {
      attemptNumber += 1
      return json({
        attemptId: `70000000-0000-4000-8000-${String(attemptNumber).padStart(12, '0')}`,
        answeredAt: now,
      })
    }
    if (path.startsWith('/api/v1/review/') && path.endsWith('/rate')) {
      const body = JSON.parse(String(init.body)) as { rating: RateCardResult['rating'] }
      const cardId = path.split('/').at(-2)!
      return json({
        attemptId: '70000000-0000-4000-8000-000000000099',
        answeredAt: now,
        cardId,
        rating: body.rating,
        dueAt: '2026-09-17T04:23:19.000Z',
        intervalDays: 43,
        easeFactor: 2.5,
        repetitions: 4,
        lapses: 0,
      } satisfies RateCardResult)
    }
    if (path === `/api/v1/study/sessions/${sessionId}/complete`) {
      const body = JSON.parse(String(init.body)) as { completedItems: number }
      return json({
        ...session(body.completedItems),
        endedAt: '2026-08-05T17:31:00.000Z',
        durationSeconds: 60,
      })
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, counts }
}

async function mountPage(path = `/study/${deckId}/flashcards`) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore(pinia)
  auth.user = user
  auth.accessToken = 'study-token'
  auth.isBootstrapped = true
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/study/:deckId/flashcards', component: FlashcardPage },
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

function requestCalls(fetchMock: ReturnType<typeof vi.fn>, path: string) {
  return fetchMock.mock.calls.filter(([input]) => String(input) === path)
}

afterEach(async () => {
  while (mounted.length) mounted.pop()?.unmount()
  await flushPromises()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('FlashcardPage', () => {
  it('keeps the back semantically hidden until pointer reveal, then enables all four ratings', async () => {
    installBackend()
    const { wrapper } = await mountPage()

    expect(wrapper.get('[data-testid="study-card-front"]').attributes('aria-hidden')).toBe('false')
    expect(wrapper.get('[data-testid="study-card-back"]').attributes('aria-hidden')).toBe('true')
    expect(wrapper.get('[data-testid="study-card-front"]').text()).toContain('你好')
    expect(wrapper.get('progress').attributes('aria-label')).toBe('Tiến độ flashcard')
    expect(wrapper.findAll('[data-testid="rating-control"]')).toHaveLength(4)
    expect(wrapper.findAll<HTMLButtonElement>('[data-testid="rating-control"]').every((button) => button.element.disabled)).toBe(true)

    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')

    expect(wrapper.get('[data-testid="study-card-back"]').attributes('aria-hidden')).toBe('false')
    expect(wrapper.get('[data-testid="study-card-back"]').text()).toContain('xin chào')
    expect(wrapper.findAll<HTMLButtonElement>('[data-testid="rating-control"]').every((button) => !button.element.disabled)).toBe(true)
  })

  it('supports reverse direction without mutating the authoritative deck snapshot', async () => {
    installBackend()
    const { wrapper } = await mountPage()

    await wrapper.get('[data-testid="direction-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="study-card-front"]').text()).toContain('xin chào')
    expect(wrapper.get('[data-testid="study-card-back"]').text()).toContain('你好')
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    expect(wrapper.get('[data-testid="study-card-back"]').text()).toContain('nǐ hǎo')
    expect(deck.cards[0]?.meaningVi).toBe('xin chào')
  })

  it('accepts Space and R only as safe study actions and focuses the revealed heading after keyboard flip', async () => {
    const spoken: Array<{ text: string; lang: string; rate: number }> = []
    const synthesis = {
      cancel: vi.fn(),
      speak: vi.fn((utterance: { text: string; lang: string; rate: number }) => spoken.push(utterance)),
      getVoices: vi.fn(() => []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
    class Utterance {
      lang = ''
      rate = 1
      voice: SpeechSynthesisVoice | null = null
      constructor(readonly text: string) {}
    }
    vi.stubGlobal('speechSynthesis', synthesis)
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    installBackend()
    const { wrapper } = await mountPage()

    const flip = dispatchKey(' ')
    await flushPromises()
    expect(flip.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="revealed-heading"]').element)

    const speak = dispatchKey('R')
    expect(speak.defaultPrevented).toBe(true)
    expect(spoken.at(-1)).toMatchObject({ text: '你好', lang: 'zh-CN', rate: 0.85 })

    wrapper.unmount()
    await flushPromises()
    expect(synthesis.cancel).toHaveBeenCalled()
    expect(synthesis.removeEventListener).toHaveBeenCalledWith('voiceschanged', expect.any(Function))
  })

  it('ignores editable, interactive, modified, prevented, repeated, and composing shortcuts without preventing defaults', async () => {
    installBackend()
    const { wrapper } = await mountPage()
    const input = document.createElement('input')
    wrapper.element.append(input)
    const realButton = wrapper.get('[data-testid="direction-toggle"]').element

    const ignored = [
      dispatchKey(' ', input),
      dispatchKey(' ', realButton),
      dispatchKey(' ', document.body, { ctrlKey: true }),
      dispatchKey(' ', document.body, { altKey: true }),
      dispatchKey(' ', document.body, { metaKey: true }),
      dispatchKey(' ', document.body, { shiftKey: true }),
      dispatchKey('R', document.body, { shiftKey: true }),
      dispatchKey(' ', document.body, { repeat: true }),
      dispatchKey(' ', document.body, { isComposing: true }),
    ]
    const prevented = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    prevented.preventDefault()
    document.body.dispatchEvent(prevented)
    const earlyRating = dispatchKey('1')

    expect(ignored.every((event) => !event.defaultPrevented)).toBe(true)
    expect(prevented.defaultPrevented).toBe(true)
    expect(earlyRating.defaultPrevented).toBe(false)
    expect(wrapper.get('[data-testid="study-card-back"]').attributes('aria-hidden')).toBe('true')
  })

  it('waits for an in-flight session start during route leave, then closes the exact accepted session', async () => {
    let resolveStart!: (response: Response) => void
    const starting = new Promise<Response>((resolve) => { resolveStart = resolve })
    const { fetchMock } = installBackend({
      hook(path) {
        if (path === '/api/v1/study/sessions') return starting
        return undefined
      },
    })
    const { router } = await mountPage()
    expect(requestCalls(fetchMock, '/api/v1/study/sessions')).toHaveLength(1)

    const navigation = router.push('/next')
    await flushPromises()
    expect(router.currentRoute.value.path).not.toBe('/next')

    resolveStart(json(session(), 201))
    await navigation
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/next')
    const closes = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
    expect(closes).toHaveLength(1)
    expect(JSON.parse(String(closes[0]![1].body))).toEqual({ completedItems: 0 })
  })

  it('records one plain attempt for Next, one rating for a rated display, and completes with server-confirmed progress', async () => {
    const { fetchMock } = installBackend()
    const { wrapper, study } = await mountPage()

    expect(wrapper.get('[data-testid="progress-copy"]').text()).toContain('1 / 2')
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    await wrapper.get('[data-testid="next-card"]').trigger('click')
    await flushPromises()

    expect(requestCalls(fetchMock, '/api/v1/study/attempts')).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/review/'))).toHaveLength(0)
    expect(study.completedItems).toBe(1)
    expect(wrapper.get('[data-testid="progress-copy"]').text()).toContain('2 / 2')
    expect(wrapper.text()).toContain('谢谢')

    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    await wrapper.findAll('[data-testid="rating-control"]')[2]!.trigger('click')
    await flushPromises()

    expect(requestCalls(fetchMock, '/api/v1/study/attempts')).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/review/') && String(input).endsWith('/rate'))).toHaveLength(1)
    expect(requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(1)
    expect(study.completedItems).toBe(2)
    expect(wrapper.get('[data-testid="session-summary"]').text()).toContain('2 thẻ')
  })

  it('latches a failed plain attempt, retries with the same key, and never counts or exposes alternate mutations before server success', async () => {
    const plainCalls: Array<RequestInit> = []
    const { fetchMock } = installBackend({
      hook(path, init, occurrence) {
        if (path !== '/api/v1/study/attempts') return undefined
        plainCalls.push(init)
        if (occurrence === 1) return Promise.reject(new Error('lost response'))
        return json({ attemptId: '70000000-0000-4000-8000-000000000077', answeredAt: now })
      },
    })
    const { wrapper, study } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')

    await wrapper.get('[data-testid="next-card"]').trigger('click')
    await flushPromises()
    expect(study.completedItems).toBe(0)
    expect(wrapper.text()).toContain('Thử lại')
    expect(wrapper.findAll<HTMLButtonElement>('[data-testid="rating-control"]').every((button) => button.element.disabled)).toBe(true)
    expect(wrapper.text()).toContain('你好')

    await wrapper.get('[data-testid="retry-action"]').trigger('click')
    await flushPromises()
    const keys = plainCalls.map((init) => new Headers(init.headers).get('idempotency-key'))
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe(keys[0])
    expect(study.completedItems).toBe(1)
    expect(requestCalls(fetchMock, '/api/v1/study/attempts')).toHaveLength(2)
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/review/'))).toBe(false)
  })

  it('keeps a failed rating choice stable and exposes the exact server next-due instant after replay', async () => {
    const rateCalls: Array<RequestInit> = []
    installBackend({
      hook(path, init, occurrence) {
        if (!path.endsWith('/rate')) return undefined
        rateCalls.push(init)
        if (occurrence === 1) return Promise.reject(new Error('response lost'))
        return json({
          attemptId: '70000000-0000-4000-8000-000000000078',
          answeredAt: now,
          cardId: deck.cards[0]!.id,
          rating: 'EASY',
          dueAt: '2026-10-21T03:14:15.000Z',
          intervalDays: 77,
          easeFactor: 2.65,
          repetitions: 5,
          lapses: 0,
        } satisfies RateCardResult)
      },
    })
    const { wrapper, study } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    await wrapper.findAll('[data-testid="rating-control"]')[3]!.trigger('click')
    await flushPromises()

    expect(study.completedItems).toBe(0)
    expect(wrapper.get('[data-testid="retry-action"]').text()).toContain('Dễ')
    await wrapper.get('[data-testid="retry-action"]').trigger('click')
    await flushPromises()

    expect(new Headers(rateCalls[1]!.headers).get('idempotency-key')).toBe(new Headers(rateCalls[0]!.headers).get('idempotency-key'))
    expect(wrapper.get('[data-testid="next-due"]').attributes('datetime')).toBe('2026-10-21T03:14:15.000Z')
    expect(study.completedItems).toBe(1)
  })

  it('serializes last-card pointer and keyboard rating races into one rating and one first-close completion', async () => {
    let resolveRate!: (response: Response) => void
    const rating = new Promise<Response>((resolve) => { resolveRate = resolve })
    const oneCard = { ...deck, cards: [deck.cards[0]!] }
    const { fetchMock } = installBackend({
      deck: oneCard,
      hook(path) {
        if (path.endsWith('/rate')) return rating
        return undefined
      },
    })
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')

    const button = wrapper.findAll('[data-testid="rating-control"]')[2]!
    await button.trigger('click')
    const keyboardRace = dispatchKey('3')
    await button.trigger('click')
    expect(keyboardRace.defaultPrevented).toBe(false)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/rate'))).toHaveLength(1)
    expect(wrapper.get('[data-testid="study-page"]').attributes('aria-busy')).toBe('true')

    resolveRate(json({
      attemptId: '70000000-0000-4000-8000-000000000079',
      answeredAt: now,
      cardId: oneCard.cards[0]!.id,
      rating: 'GOOD',
      dueAt: '2026-08-06T17:30:00.000Z',
      intervalDays: 1,
      easeFactor: 2.5,
      repetitions: 1,
      lapses: 0,
    } satisfies RateCardResult))
    await flushPromises()

    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/rate'))).toHaveLength(1)
    expect(requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(1)
    expect(wrapper.find('[data-testid="session-summary"]').exists()).toBe(true)
  })

  it.each([
    ['1', 'AGAIN'],
    ['2', 'HARD'],
    ['3', 'GOOD'],
    ['4', 'EASY'],
  ] as const)('maps keyboard %s to the exact %s server rating', async (key, expectedRating) => {
    const oneCard = { ...deck, cards: [deck.cards[0]!] }
    const { fetchMock } = installBackend({ deck: oneCard })
    const { wrapper } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')

    const event = dispatchKey(key)
    await flushPromises()

    expect(event.defaultPrevented).toBe(true)
    const ratingCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/rate'))
    expect(JSON.parse(String(ratingCall?.[1]?.body))).toEqual({ sessionId, rating: expectedRating })
  })

  it('retries a failed first-close without rating or recording the committed display again', async () => {
    const oneCard = { ...deck, cards: [deck.cards[0]!] }
    const { fetchMock } = installBackend({
      deck: oneCard,
      hook(path, init, occurrence) {
        if (path !== `/api/v1/study/sessions/${sessionId}/complete`) return undefined
        if (occurrence === 1) return Promise.reject(new Error('close response lost'))
        const body = JSON.parse(String(init.body)) as { completedItems: number }
        return json({
          ...session(body.completedItems),
          endedAt: '2026-08-05T17:31:00.000Z',
          durationSeconds: 60,
        })
      },
    })
    const { wrapper, study } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    await wrapper.findAll('[data-testid="rating-control"]')[2]!.trigger('click')
    await flushPromises()

    expect(study.completedItems).toBe(1)
    expect(wrapper.find('[data-testid="retry-completion"]').exists()).toBe(true)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/rate'))).toHaveLength(1)

    await wrapper.get('[data-testid="retry-completion"]').trigger('click')
    await flushPromises()
    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/rate'))).toHaveLength(1)
    expect(requestCalls(fetchMock, '/api/v1/study/attempts')).toHaveLength(0)
    expect(requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(2)
    expect(wrapper.find('[data-testid="session-summary"]').exists()).toBe(true)
  })

  it('sends one best-effort keepalive completion with confirmed progress on direct unmount', async () => {
    const { fetchMock } = installBackend()
    const { wrapper } = await mountPage()

    wrapper.unmount()
    await flushPromises()

    const completions = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
    expect(completions).toHaveLength(1)
    expect(completions[0]![1]).toMatchObject({ keepalive: true })
    expect(JSON.parse(String(completions[0]![1].body))).toEqual({ completedItems: 0 })
  })

  it('cleans an accepted start that returns after direct unmount without publishing stale store state', async () => {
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
    expect(requestCalls(fetchMock, '/api/v1/study/sessions')[0]![1].signal).toBeUndefined()
    resolveStart(json(session(), 201))
    await flushPromises()

    const completions = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
    expect(completions).toHaveLength(1)
    expect(completions[0]![1]).toMatchObject({ keepalive: true, credentials: 'omit' })
    expect(new Headers(completions[0]![1].headers).get('authorization')).toBe('Bearer study-token')
    expect(JSON.parse(String(completions[0]![1].body))).toEqual({ completedItems: 0 })
    expect(study.activeSession).toBeNull()
    expect(study.completedItems).toBe(0)
  })

  it('marks a pending start stale on beforeunload and cleans it once if the response arrives', async () => {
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

    const completions = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)
    expect(completions).toHaveLength(1)
    expect(JSON.parse(String(completions[0]![1].body))).toEqual({ completedItems: 0 })
    expect(study.activeSession).toBeNull()
  })

  it('waits for an accepted pending display before route completion and drops all late page publication after unmount', async () => {
    let resolveAttempt!: (response: Response) => void
    const attempt = new Promise<Response>((resolve) => { resolveAttempt = resolve })
    const { fetchMock } = installBackend({
      hook(path) {
        if (path === '/api/v1/study/attempts') return attempt
        return undefined
      },
    })
    const { wrapper, router } = await mountPage()
    await wrapper.get('[data-testid="study-card-surface"]').trigger('click')
    await wrapper.get('[data-testid="next-card"]').trigger('click')

    const navigation = router.push('/next')
    await flushPromises()
    expect(router.currentRoute.value.path).not.toBe('/next')
    expect(requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(0)

    resolveAttempt(json({ attemptId: '70000000-0000-4000-8000-000000000080', answeredAt: now }))
    await navigation
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/next')
    expect(requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)).toHaveLength(1)
    const completion = requestCalls(fetchMock, `/api/v1/study/sessions/${sessionId}/complete`)[0]![1]
    expect(JSON.parse(String(completion.body))).toEqual({ completedItems: 1 })
    expect(wrapper.text()).not.toContain('Hán tự nhập môn')
  })
})
