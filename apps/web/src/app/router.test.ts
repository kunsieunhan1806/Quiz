import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.vue'
import { router } from './router'

describe('application routes', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('resolves every required named route to its path', () => {
    expect(router.resolve({ name: 'landing' }).path).toBe('/')
    expect(router.resolve({ name: 'login' }).path).toBe('/login')
    expect(router.resolve({ name: 'register' }).path).toBe('/register')
    expect(router.resolve({ name: 'dashboard' }).path).toBe('/app')
    expect(router.resolve({ name: 'explore' }).path).toBe('/app/explore')
    expect(router.resolve({ name: 'decks' }).path).toBe('/app/decks')
    expect(router.resolve({ name: 'deck-new' }).path).toBe('/app/decks/new')
    expect(router.resolve({ name: 'deck-detail', params: { deckId: 'starter' } }).path).toBe('/app/decks/starter')
    expect(router.resolve({ name: 'deck-edit', params: { deckId: 'starter' } }).path).toBe('/app/decks/starter/edit')
    expect(router.resolve({ name: 'profile' }).path).toBe('/app/profile')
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
})
