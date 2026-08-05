import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import LandingPage from './LandingPage.vue'

describe('LandingPage', () => {
  it('states the learning promise and starter path', () => {
    const text = mount(LandingPage).text()
    expect(text).toContain('Học tiếng Trung')
    expect(text).toContain('HSK')
    expect(text).toContain('Bắt đầu miễn phí')
  })
})
