import { describe, expect, it } from 'vitest'
import {
  generateDeckQuiz,
  toPublicQuizQuestion,
  type GeneratedQuizQuestion,
  type QuizSourceCard,
} from './quiz-generator.js'

const userId = '00000000-0000-4000-8000-000000000001'
const deckId = '00000000-0000-4000-8000-000000000002'
const sessionId = '00000000-0000-4000-8000-000000000003'

const cards: QuizSourceCard[] = [
  { id: '00000000-0000-4000-8000-000000000011', hanzi: '你', pinyin: 'nǐ', meaningVi: 'bạn' },
  { id: '00000000-0000-4000-8000-000000000012', hanzi: '我', pinyin: 'wǒ', meaningVi: 'tôi' },
  { id: '00000000-0000-4000-8000-000000000013', hanzi: '他', pinyin: 'tā', meaningVi: 'anh ấy' },
  { id: '00000000-0000-4000-8000-000000000014', hanzi: '好', pinyin: 'hǎo', meaningVi: 'tốt' },
  { id: '00000000-0000-4000-8000-000000000015', hanzi: '学', pinyin: 'xué', meaningVi: 'học' },
]

describe('generateDeckQuiz', () => {
  it('uses the domain-separated SHA-256 seed for repeatable type, card, and option-label ordering', () => {
    const first = generateDeckQuiz(cards, generationOptions(sessionId, 12))
    const second = generateDeckQuiz(cards, generationOptions(sessionId, 12))
    const anotherSession = generateDeckQuiz(cards, generationOptions(
      '00000000-0000-4000-8000-000000000004',
      12,
    ))

    expect(ordering(first)).toEqual(ordering(second))
    expect(ordering(first)).not.toEqual(ordering(anotherSession))
    expect(new Set(first.map((question) => `${question.type}:${question.cardId}`)).size).toBe(12)
  })

  it('returns exactly the requested count up to the eligible card/type pairs', () => {
    expect(generateDeckQuiz(cards, generationOptions(sessionId, 1))).toHaveLength(1)
    expect(generateDeckQuiz(cards, generationOptions(sessionId, 15))).toHaveLength(15)
    expect(generateDeckQuiz(cards, generationOptions(sessionId, 50))).toHaveLength(15)
  })

  it.each([0, 51, 1.5])('rejects an out-of-contract question count of %s', (questionCount) => {
    expect(() => generateDeckQuiz(cards, generationOptions(sessionId, questionCount))).toThrow(RangeError)
  })

  it('uses four distinct displayed answers when four values exist', () => {
    const questions = generateDeckQuiz(cards, generationOptions(sessionId, 15))

    expect(questions).toHaveLength(15)
    for (const question of questions) {
      expect(question.options).toHaveLength(4)
      expect(new Set(question.options.map((option) => option.label)).size).toBe(4)
      expect(question.options.some((option) => option.id === question.correctOptionId)).toBe(true)
    }
  })

  it.each([
    [2, cards.slice(0, 2)],
    [3, cards.slice(0, 3)],
  ] as const)('falls back to all %i distinct values for a small deck', (optionCount, smallDeck) => {
    const questions = generateDeckQuiz([...smallDeck], generationOptions(sessionId, 50))

    expect(questions).toHaveLength(optionCount * 3)
    for (const question of questions) {
      expect(question.options).toHaveLength(optionCount)
      expect(new Set(question.options.map((option) => option.label)).size).toBe(optionCount)
    }
  })

  it('deduplicates displayed distractors even when distinct source cards repeat values', () => {
    const duplicated: QuizSourceCard[] = [
      { ...cards[0] },
      { ...cards[1], meaningVi: cards[0].meaningVi },
      { ...cards[2], pinyin: cards[0].pinyin },
      { ...cards[3], hanzi: cards[0].hanzi },
      { ...cards[4] },
    ]

    const questions = generateDeckQuiz(duplicated, generationOptions(sessionId, 50))

    expect(questions).toHaveLength(15)
    for (const question of questions) {
      const labels = question.options.map((option) => option.label)
      expect(new Set(labels).size).toBe(labels.length)
    }
  })

  it('omits each question type whose answer field has fewer than two distinct displays', () => {
    const insufficient: QuizSourceCard[] = [
      { ...cards[0], hanzi: '同', pinyin: 'tóng', meaningVi: 'giống' },
      { ...cards[1], hanzi: '同', pinyin: 'tóng', meaningVi: 'khác' },
      { ...cards[2], hanzi: '同', pinyin: 'tóng', meaningVi: 'nữa' },
    ]

    const questions = generateDeckQuiz(insufficient, generationOptions(sessionId, 50))

    expect(new Set(questions.map((question) => question.type))).toEqual(new Set(['HANZI_TO_MEANING']))
    expect(questions).toHaveLength(3)
    expect(generateDeckQuiz(insufficient.map((card) => ({ ...card, meaningVi: 'giống' })), generationOptions(sessionId, 50))).toEqual([])
  })

  it('creates UUID identifiers but maps only public fields before answering', () => {
    const [question] = generateDeckQuiz(cards, generationOptions(sessionId, 1))
    const publicQuestion = toPublicQuizQuestion(question, 'A'.repeat(43))

    expect(question.jti).toMatch(/^[0-9a-f-]{36}$/)
    expect(question.options.every((option) => /^[0-9a-f-]{36}$/.test(option.id))).toBe(true)
    expect(question.explanation).toMatch(/nghĩa|Hán tự|Pinyin/)
    expect(publicQuestion).toEqual({
      questionId: question.jti,
      questionToken: 'A'.repeat(43),
      type: question.type,
      prompt: question.prompt,
      options: question.options,
    })
    expect(publicQuestion).not.toHaveProperty('cardId')
    expect(publicQuestion).not.toHaveProperty('correctOptionId')
    expect(publicQuestion).not.toHaveProperty('explanation')
  })
})

function generationOptions(activeSessionId: string, questionCount: number) {
  let sequence = 100
  return {
    userId,
    deckId,
    sessionId: activeSessionId,
    questionCount,
    randomUuid: () => `00000000-0000-4000-8000-${String(sequence++).padStart(12, '0')}`,
  }
}

function ordering(questions: GeneratedQuizQuestion[]) {
  return questions.map((question) => ({
    type: question.type,
    cardId: question.cardId,
    prompt: question.prompt,
    labels: question.options.map((option) => option.label),
    correctIndex: question.options.findIndex((option) => option.id === question.correctOptionId),
  }))
}
