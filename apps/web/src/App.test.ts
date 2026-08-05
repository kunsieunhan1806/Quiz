import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { router } from './app/router'
import App from './App.vue'

describe('App', () => {
  it('renders the landing route through the application router', async () => {
    await router.push('/')
    await router.isReady()

    expect(mount(App, { global: { plugins: [router] } }).text()).toContain('Hanzi')
  })
})
