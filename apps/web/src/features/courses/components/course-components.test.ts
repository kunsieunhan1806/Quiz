import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DialogueStep from './DialogueStep.vue'
import LessonAssessmentStep from './LessonAssessmentStep.vue'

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
    await wrapper.get('[data-testid="toggle-hanzi"]').trigger('click')
    await wrapper.get('[data-testid="toggle-vietnamese"]').trigger('click')
    expect(wrapper.find('[lang="zh-Hans"]').exists()).toBe(false)
    expect(wrapper.find('[lang="vi"]').exists()).toBe(false)
  })

  it.each([
    [69, 'NEEDS_REVIEW', 'Cần ôn lại'],
    [70, 'COMPLETED', 'Đã hoàn thành'],
    [79, 'COMPLETED', 'Đã hoàn thành'],
    [80, 'MASTERED', 'Đã nắm vững'],
  ] as const)('renders the server lesson status for score %i', (score, lessonStatus, copy) => {
    const wrapper = mount(LessonAssessmentStep, { props: { attempt: null, loading: false, error: null, result: { attemptId: '10000000-0000-4000-8000-000000000001', status: 'SUBMITTED', submittedAt: '2026-08-08T00:00:00.000Z', questions: [], serverNow: '2026-08-08T00:00:00.000Z', score, lessonStatus } } })
    expect(wrapper.get('[data-testid="assessment-result"]').text()).toContain(copy)
  })
})
