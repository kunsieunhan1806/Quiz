import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DialogueStep from './DialogueStep.vue'

const dialogue = {
  id: 'hsk1-lesson-01-step-dialogue',
  type: 'DIALOGUE' as const,
  title: 'Hội thoại',
  audio: [],
  lines: [{ speaker: 'A', hanzi: '你好！', pinyin: 'nǐ hǎo!', vietnamese: 'Xin chào!' }],
}

describe('lesson workspace components', () => {
  it('toggles Hanzi, pinyin, and Vietnamese independently', async () => {
    const wrapper = mount(DialogueStep, { props: { step: dialogue } })

    await wrapper.get('[data-testid="toggle-pinyin"]').trigger('click')

    expect(wrapper.find('[lang="zh-Latn-pinyin"]').exists()).toBe(false)
    expect(wrapper.get('[lang="zh-Hans"]').isVisible()).toBe(true)
    expect(wrapper.get('[lang="vi"]').isVisible()).toBe(true)
  })
})
