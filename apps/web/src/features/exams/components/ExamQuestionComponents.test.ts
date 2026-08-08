import type { ExamQuestionPublic } from '@hanzi/shared'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ExamProgress from './ExamProgress.vue'
import ListeningQuestion from './ListeningQuestion.vue'
import ReadingQuestion from './ReadingQuestion.vue'

function question(section: 'LISTENING' | 'READING'): ExamQuestionPublic {
  return {
    id: '30000000-0000-4000-8000-000000000001',
    index: section === 'LISTENING' ? 0 : 5,
    section,
    kind: section === 'LISTENING' ? 'LISTENING_WORD' : 'READING_MEANING',
    promptVi: section === 'LISTENING' ? 'Nghe và chọn nghĩa đúng' : '你好 nghĩa là gì?',
    options: Array.from({ length: 4 }, (_value, index) => ({
      id: `40000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      text: `Lựa chọn ${index + 1}`,
    })),
    selectedOptionId: null,
    revision: 0,
    playCount: section === 'LISTENING' ? 1 : 0,
  }
}

describe('exam question components', () => {
  it('links the listening play control to its consumed-play counter and exposes one radio choice', async () => {
    const item = question('LISTENING')
    const wrapper = mount(ListeningQuestion, { props: {
      question: item,
      selectedOptionId: item.options[1]!.id,
      disabled: false,
      playing: false,
      speechSupported: true,
    } })

    const play = wrapper.get('[data-testid="play-question"]')
    const count = wrapper.get('[data-testid="play-count"]')
    expect(play.attributes('aria-describedby')).toBe(count.attributes('id'))
    expect(wrapper.get('[role="radiogroup"]').attributes('aria-label')).toContain('Câu nghe')
    expect(wrapper.findAll('[role="radio"]').map((option) => option.attributes('aria-checked'))).toEqual(['false', 'true', 'false', 'false'])

    await wrapper.get('[data-testid="question-option-2"]').trigger('click')
    expect(wrapper.emitted('select')).toEqual([[item.options[2]!.id]])
  })

  it('gives reading options radio semantics without exposing correctness', () => {
    const item = question('READING')
    const wrapper = mount(ReadingQuestion, { props: {
      question: item,
      selectedOptionId: item.options[0]!.id,
      disabled: false,
    } })

    expect(wrapper.get('[role="radiogroup"]').attributes('aria-label')).toContain('Câu đọc')
    expect(wrapper.findAll('[role="radio"]').map((option) => option.attributes('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])
    expect(wrapper.html()).not.toMatch(/correctOptionId|explanation|chính xác|chưa đúng/i)
  })

  it('announces exact section, position, and answered progress politely', () => {
    const wrapper = mount(ExamProgress, { props: {
      current: 6,
      total: 10,
      answered: 4,
      section: 'READING',
    } })

    expect(wrapper.get('[data-testid="exam-progress"]').attributes()).toMatchObject({
      'aria-live': 'polite',
      'aria-atomic': 'true',
    })
    expect(wrapper.text()).toContain('Đọc')
    expect(wrapper.text()).toContain('Câu 6 / 10')
    expect(wrapper.text()).toContain('4 câu đã chọn')
    expect(wrapper.get('progress').attributes()).toMatchObject({ value: '6', max: '10' })
  })
})
