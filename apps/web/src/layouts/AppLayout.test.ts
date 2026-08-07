import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AppLayout from './AppLayout.vue'
import { useAuthStore } from '../features/auth/auth.store'

describe('AppLayout logout', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('navigates to login without waiting for a hanging logout request', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const pinia = createPinia()
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/app', name: 'dashboard', component: { template: '<div />' } },
      { path: '/app/explore', name: 'explore', component: { template: '<div />' } },
      { path: '/app/decks', name: 'decks', component: { template: '<div />' } },
      { path: '/courses', name: 'courses', component: { template: '<div />' } },
      { path: '/review', name: 'review', component: { template: '<div />' } },
      { path: '/exams', name: 'exam-setup', component: { template: '<div />' } },
      { path: '/app/profile', name: 'profile', component: { template: '<div />' } },
      { path: '/login', name: 'login', component: { template: '<div />' } },
    ] })
    await router.push('/app')
    await router.isReady()
    const auth = useAuthStore(pinia)
    auth.accessToken = 'token-to-clear'
    auth.user = { id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Ho_Chi_Minh' }
    const wrapper = mount(AppLayout, { global: { plugins: [pinia, router] } })

    await wrapper.get('button.logout').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('login')
    expect(auth.isAuthenticated).toBe(false)
  })

  it('shows the authenticated identity, links the exact profile route, and triggers one timezone comparison', async () => {
    vi.stubGlobal('fetch', vi.fn())
    const pinia = createPinia()
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/app', name: 'dashboard', component: { template: '<div />' } },
      { path: '/explore', name: 'explore', component: { template: '<div />' } },
      { path: '/decks', name: 'decks', component: { template: '<div />' } },
      { path: '/courses', name: 'courses', component: { template: '<div />' } },
      { path: '/review', name: 'review', component: { template: '<div />' } },
      { path: '/exams', name: 'exam-setup', component: { template: '<div />' } },
      { path: '/profile', name: 'profile', component: { template: '<div />' } },
      { path: '/login', name: 'login', component: { template: '<div />' } },
    ] })
    await router.push('/app')
    await router.isReady()
    const auth = useAuthStore(pinia)
    auth.accessToken = 'layout-token'
    auth.user = { id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }
    const sync = vi.spyOn(auth, 'syncBrowserTimezone').mockResolvedValue(undefined)

    const wrapper = mount(AppLayout, { global: { plugins: [pinia, router] } })
    await flushPromises()

    expect(wrapper.get('[data-testid="layout-user"]').text()).toContain('Mai')
    expect(wrapper.get('a[href="/profile"]').text()).toContain('Hồ sơ')
    expect(wrapper.get('a[href="/exams"]').text()).toContain('Thi thử HSK')
    expect(wrapper.get('nav').attributes('aria-label')).toBe('Điều hướng chính')
    expect(wrapper.get('[data-testid="course-nav"]').attributes('href')).toBe('/courses')
    expect(sync).toHaveBeenCalledTimes(1)
  })
})
