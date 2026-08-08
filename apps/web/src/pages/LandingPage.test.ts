import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import LandingPage from './LandingPage.vue'
import { router } from '../app/router'

describe('LandingPage', () => {
  it('states the learning promise and starter path', () => {
    const text = mount(LandingPage, { global: { plugins: [router] } }).text()
    expect(text).toContain('Học tiếng Trung')
    expect(text).toContain('HSK')
    expect(text).toContain('Bắt đầu miễn phí')
  })

  it('uses in-app navigation for the registration call to action', async () => {
    await router.push('/')
    await router.isReady()
    const wrapper = mount(LandingPage, { global: { plugins: [router] } })

    await wrapper.get('.cta a').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('register')
  })
})
