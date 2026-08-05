import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import HButton from './HButton.vue'

describe('HButton', () => {
  it('blocks native clicks while disabled and emits after being enabled', async () => {
    const wrapper = mount(HButton, { props: { disabled: true }, slots: { default: 'Lưu' } })
    ;(wrapper.get('button').element as HTMLButtonElement).click()
    expect(wrapper.emitted('click')).toBeUndefined()
    await wrapper.setProps({ disabled: false })
    ;(wrapper.get('button').element as HTMLButtonElement).click()
    expect(wrapper.emitted('click')).toHaveLength(1)
  })
})
