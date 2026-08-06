import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AppLayout from './AppLayout.vue'
import { useAuthStore } from '../features/auth/auth.store'

describe('AppLayout logout', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('navigates to login without waiting for a hanging logout request', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const pinia = createPinia()
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/app', name: 'dashboard', component: { template: '<div />' } },
      { path: '/app/explore', name: 'explore', component: { template: '<div />' } },
      { path: '/app/decks', name: 'decks', component: { template: '<div />' } },
      { path: '/review', name: 'review', component: { template: '<div />' } },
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
})
