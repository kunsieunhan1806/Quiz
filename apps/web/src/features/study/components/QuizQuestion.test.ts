import type { QuizAnswerResult, QuizQuestionPublic } from '@hanzi/shared'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import QuizQuestion from './QuizQuestion.vue'

const optionA = '60000000-0000-4000-8000-000000000001'
const optionB = '60000000-0000-4000-8000-000000000002'
const question: QuizQuestionPublic = {
  questionId: '50000000-0000-4000-8000-000000000001',
  questionToken: 'A'.repeat(43),
  type: 'HANZI_TO_MEANING',
  prompt: '“你” có nghĩa là gì?',
  options: [
    { id: optionA, label: 'bạn' },
    { id: optionB, label: 'tôi' },
  ],
}
const incorrect: QuizAnswerResult = {
  attemptId: '70000000-0000-4000-8000-000000000001',
  answeredAt: '2026-08-06T05:00:00.000Z',
  questionId: question.questionId,
  isCorrect: false,
  correctOptionId: optionA,
  explanation: '“你” có nghĩa là “bạn”.',
}

describe('QuizQuestion', () => {
  it('exposes all server options as keyboard buttons without pre-answer feedback', async () => {
    const wrapper = mount(QuizQuestion, { props: { question } })

    expect(wrapper.get('[data-testid="quiz-prompt"]').text()).toBe(question.prompt)
    expect(wrapper.findAll('[data-testid="quiz-option"]')).toHaveLength(2)
    expect(wrapper.text()).not.toContain(incorrect.explanation)
    await wrapper.findAll('[data-testid="quiz-option"]')[1]!.trigger('click')
    expect(wrapper.emitted('select')).toEqual([[optionB]])
  })

  it('locks every option while pending and ignores further activation', async () => {
    const wrapper = mount(QuizQuestion, {
      props: { question, selectedOptionId: optionB, pending: true },
    })

    const options = wrapper.findAll<HTMLButtonElement>('[data-testid="quiz-option"]')
    expect(options.every((option) => option.element.disabled)).toBe(true)
    await options[0]!.trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('announces the signed server result and marks selected-wrong plus correct options', () => {
    const wrapper = mount(QuizQuestion, {
      props: { question, selectedOptionId: optionB, result: incorrect },
    })

    expect(wrapper.get('[data-testid="quiz-feedback"]').attributes()).toMatchObject({
      role: 'status',
      'aria-live': 'polite',
    })
    expect(wrapper.get('[data-testid="quiz-feedback"]').text()).toContain('Chưa đúng')
    expect(wrapper.get('[data-testid="quiz-feedback"]').text()).toContain(incorrect.explanation)
    expect(wrapper.find(`[data-option-id="${optionA}"]`).attributes('data-state')).toBe('correct')
    expect(wrapper.find(`[data-option-id="${optionB}"]`).attributes('data-state')).toBe('incorrect')
    expect(wrapper.findAll<HTMLButtonElement>('[data-testid="quiz-option"]').every((option) => option.element.disabled)).toBe(true)
  })
})
