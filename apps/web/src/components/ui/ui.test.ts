import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import HBadge from './HBadge.vue'
import HButton from './HButton.vue'
import HCard from './HCard.vue'
import HInput from './HInput.vue'
import HProgress from './HProgress.vue'

describe('HButton', () => {
  it('blocks native clicks while disabled and emits after being enabled', async () => {
    const wrapper = mount(HButton, { props: { disabled: true }, slots: { default: 'Lưu' } })
    ;(wrapper.get('button').element as HTMLButtonElement).click()
    expect(wrapper.emitted('click')).toBeUndefined()
    await wrapper.setProps({ disabled: false })
    ;(wrapper.get('button').element as HTMLButtonElement).click()
    expect(wrapper.emitted('click')).toHaveLength(1)
  })

  it('forwards native attributes and remains keyboard focusable', () => {
    const wrapper = mount(HButton, {
      attachTo: document.body,
      attrs: { type: 'submit', 'aria-label': 'Lưu bài học' },
      slots: { default: 'Lưu' },
    })
    const button = wrapper.get('button')

    expect(button.attributes('type')).toBe('submit')
    expect(button.attributes('aria-label')).toBe('Lưu bài học')
    ;(button.element as HTMLButtonElement).focus()
    expect(document.activeElement).toBe(button.element)
  })
})

describe('Hanzi UI primitives', () => {
  it('keeps semantic elements and forwards their public native attributes', async () => {
    const card = mount(HCard, { attrs: { 'aria-label': 'Từ mới' } })
    const badge = mount(HBadge, { attrs: { 'data-testid': 'hsk-level' }, slots: { default: 'HSK 1' } })
    const input = mount(HInput, { attachTo: document.body, attrs: { type: 'email', placeholder: 'Email', 'aria-describedby': 'email-help' }, props: { modelValue: '' } })
    const progress = mount(HProgress, { attrs: { 'aria-label': 'Tiến độ' }, props: { value: 42, max: 60 } })

    expect(card.element.tagName).toBe('SECTION')
    expect(card.attributes('aria-label')).toBe('Từ mới')
    expect(badge.element.tagName).toBe('SPAN')
    expect(badge.attributes('data-testid')).toBe('hsk-level')
    expect(input.attributes('type')).toBe('email')
    expect(input.attributes('placeholder')).toBe('Email')
    expect(input.attributes('aria-describedby')).toBe('email-help')
    ;(input.element as HTMLInputElement).focus()
    expect(document.activeElement).toBe(input.element)
    await input.setValue('hoc@hanzi.vn')
    expect(input.emitted('update:modelValue')?.[0]).toEqual(['hoc@hanzi.vn'])
    expect(progress.element.tagName).toBe('PROGRESS')
    expect(progress.attributes('aria-label')).toBe('Tiến độ')
    expect(progress.attributes('value')).toBe('42')
    expect(progress.attributes('max')).toBe('60')
  })
})
