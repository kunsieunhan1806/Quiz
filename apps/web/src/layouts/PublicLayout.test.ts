import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, expect, it } from 'vitest'
import { useAuthStore } from '../features/auth/auth.store'
import PublicLayout from './PublicLayout.vue'

function harness() {
  const pinia = createPinia()
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/', name: 'landing', component: { template: '<div />' } },
    { path: '/login', name: 'login', component: { template: '<div />' } },
    { path: '/register', name: 'register', component: { template: '<div />' } },
    { path: '/app', name: 'dashboard', component: { template: '<div />' } },
  ] })
  return { pinia, router }
}

describe('PublicLayout header actions', () => {
  it('shows only guest actions without an authenticated session', async () => {
    const { pinia, router } = harness()
    await router.push('/')
    const wrapper = mount(PublicLayout, { global: { plugins: [pinia, router] } })

    expect(wrapper.text()).toContain('Đăng nhập')
    expect(wrapper.text()).toContain('Bắt đầu học')
    expect(wrapper.find('[data-testid="public-user"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="public-dashboard"]').exists()).toBe(false)
  })

  it('replaces guest actions with the learner name and dashboard link', async () => {
    const { pinia, router } = harness()
    await router.push('/')
    const auth = useAuthStore(pinia)
    auth.accessToken = 'header-token'
    auth.user = { id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }
    const wrapper = mount(PublicLayout, { global: { plugins: [pinia, router] } })

    expect(wrapper.get('[data-testid="public-user"]').text()).toBe('Mai')
    expect(wrapper.get('[data-testid="public-dashboard"]').attributes('href')).toBe('/app')
    expect(wrapper.text()).toContain('Vào học')
    expect(wrapper.text()).not.toContain('Đăng nhập')
    expect(wrapper.text()).not.toContain('Bắt đầu học')
  })

  it('reacts when an authenticated session starts and ends after mount', async () => {
    const { pinia, router } = harness()
    await router.push('/')
    const auth = useAuthStore(pinia)
    const wrapper = mount(PublicLayout, { global: { plugins: [pinia, router] } })

    auth.accessToken = 'reactive-header-token'
    auth.user = { id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }
    await nextTick()
    expect(wrapper.get('[data-testid="public-user"]').text()).toBe('Mai')
    expect(wrapper.text()).not.toContain('Đăng nhập')

    auth.accessToken = null
    auth.user = null
    await nextTick()
    expect(wrapper.text()).toContain('Đăng nhập')
    expect(wrapper.find('[data-testid="public-user"]').exists()).toBe(false)
  })
})
