import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.vue'
import { router } from './router'
import { pinia } from './pinia'
import { useAuthStore } from '../features/auth/auth.store'
import DashboardPage from '../features/dashboard/DashboardPage.vue'
import ProfilePage from '../features/dashboard/ProfilePage.vue'
import QuizPage from '../features/study/QuizPage.vue'

describe('application routes', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('resolves every required named route to its path', () => {
    expect(router.resolve({ name: 'landing' }).path).toBe('/')
    expect(router.resolve({ name: 'login' }).path).toBe('/login')
    expect(router.resolve({ name: 'register' }).path).toBe('/register')
    expect(router.resolve({ name: 'dashboard' }).path).toBe('/app')
    expect(router.resolve({ name: 'explore' }).path).toBe('/explore')
    expect(router.resolve({ name: 'decks' }).path).toBe('/decks')
    expect(router.resolve({ name: 'deck-new' }).path).toBe('/decks/new')
    expect(router.resolve({ name: 'deck-detail', params: { deckId: 'starter' } }).path).toBe('/decks/starter')
    expect(router.resolve({ name: 'deck-edit', params: { deckId: 'starter' } }).path).toBe('/decks/starter/edit')
    expect(router.resolve({ name: 'study-flashcards', params: { deckId: 'starter' } }).path).toBe('/study/starter/flashcards')
    expect(router.resolve({ name: 'study-quiz', params: { deckId: 'starter' } }).path).toBe('/study/starter/quiz')
    expect(router.resolve({ name: 'review' }).path).toBe('/review')
    expect(router.resolve({ name: 'profile' }).path).toBe('/profile')
  })

  it('scrolls landing hash navigation to its target section', async () => {
    const scrollBehavior = router.options.scrollBehavior

    expect(scrollBehavior).toBeTypeOf('function')
    expect(scrollBehavior?.({ hash: '#tinh-nang' } as never, {} as never, null)).toEqual({ el: '#tinh-nang' })
  })

  it('restores saved positions and otherwise starts new pages at the top', async () => {
    const scrollBehavior = router.options.scrollBehavior
    const savedPosition = { left: 24, top: 96 }

    expect(scrollBehavior).toBeTypeOf('function')
    if (!scrollBehavior) return
    expect(scrollBehavior({ hash: '' } as never, {} as never, savedPosition)).toBe(savedPosition)
    expect(scrollBehavior({ hash: '' } as never, {} as never, null)).toEqual({ top: 0 })
  })

  it('returns to the landing feature section from the login header', async () => {
    await router.push('/login')
    await router.isReady()
    const wrapper = mount(App, { global: { plugins: [router] } })
    const link = wrapper.findAll('nav a').find((anchor) => anchor.text() === 'Tính năng')

    expect(link?.attributes('href')).toBe('/#tinh-nang')
    await link?.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({ name: 'landing', hash: '#tinh-nang' })
  })

  it('returns to the landing path section from the register header', async () => {
    await router.push('/register')
    const wrapper = mount(App, { global: { plugins: [router] } })
    const link = wrapper.findAll('nav a').find((anchor) => anchor.text() === 'Lộ trình')

    expect(link?.attributes('href')).toBe('/#lo-trinh')
    await link?.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({ name: 'landing', hash: '#lo-trinh' })
  })

  it('redirects an unauthenticated guest to login with its intended app path', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))
    const auth = useAuthStore(pinia)
    auth.$reset()

    await router.push('/app')

    expect(router.currentRoute.value.fullPath).toBe('/login?redirect=/app')
  })

  it.each([
    '/study/starter/flashcards?direction=reverse#card-2',
    '/study/starter/quiz?count=10#question-3',
    '/review?deckId=starter#due-card',
    '/app?period=7d#progress',
    '/profile?section=timezone#settings',
  ])('redirects unauthenticated study visits to login with the complete target %s', async (target) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))
    const auth = useAuthStore(pinia)
    auth.$reset()

    await router.push(target)

    expect(router.currentRoute.value).toMatchObject({ name: 'login', query: { redirect: target } })
  })

  it.each([
    '/study/starter/flashcards',
    '/study/starter/quiz',
    '/review',
    '/app',
    '/profile',
  ])('allows an authenticated learner to enter %s', async (target) => {
    const auth = useAuthStore(pinia)
    auth.$reset()
    auth.user = { id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' }
    auth.accessToken = 'active-token'
    auth.isBootstrapped = true

    await router.push(target)

    expect(router.currentRoute.value.path).toBe(target)
  })

  it('keeps public deck detail outside the authenticated AppLayout tree', () => {
    const matched = router.resolve('/decks/public-deck').matched

    expect(matched).toHaveLength(2)
    expect(matched.some((record) => record.meta.requiresAuth)).toBe(false)
    expect(matched[0]?.path).toBe('/')
    expect(matched[1]?.name).toBe('deck-detail')
  })

  it('routes the three Task 7 destinations to their real page components', () => {
    expect(router.resolve('/app').matched.at(-1)?.components?.default).toBe(DashboardPage)
    expect(router.resolve('/study/starter/quiz').matched.at(-1)?.components?.default).toBe(QuizPage)
    expect(router.resolve('/profile').matched.at(-1)?.components?.default).toBe(ProfilePage)
  })

  it('keeps public discovery and public deck detail available to guests', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))
    const auth = useAuthStore(pinia)
    auth.$reset()

    await router.push('/explore')
    expect(router.currentRoute.value.path).toBe('/explore')
    await router.push('/decks/public-deck')
    expect(router.currentRoute.value.path).toBe('/decks/public-deck')
  })

  it('keeps authenticated users out of guest-only login routes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      accessToken: 'restored-token',
      user: { id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })))
    const auth = useAuthStore(pinia)
    auth.$reset()

    await router.push('/login')

    expect(router.currentRoute.value.path).toBe('/app')
  })
})
