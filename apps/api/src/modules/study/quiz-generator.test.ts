import { createHash } from 'node:crypto'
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

  it('preserves the complete deterministic quiz bytes while the seeded random code moves', () => {
    const questions = generateDeckQuiz(cards, generationOptions(sessionId, 12))

    expect(createHash('sha256').update(JSON.stringify(questions)).digest('hex'))
      .toBe('0e19a00ea093676ea9b71cdcc2753d3b69d657477e960fa4d6158ed0df1b9b3e')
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

    expect(questions).toHaveLength(9)
    expect(new Set(questions.map((question) => `${question.type}\0${question.prompt}`)).size)
      .toBe(questions.length)
    for (const question of questions) {
      const labels = question.options.map((option) => option.label)
      expect(new Set(labels).size).toBe(labels.length)
    }
  })

  it('collapses semantically identical prompt-answer duplicate cards into one question per type', () => {
    const exactDuplicate = {
      ...cards[0],
      id: '00000000-0000-4000-8000-000000000099',
    }
    const duplicatePairs = [cards[0], exactDuplicate, cards[1]]

    const first = generateDeckQuiz(duplicatePairs, generationOptions(sessionId, 50))
    const second = generateDeckQuiz(duplicatePairs, generationOptions(sessionId, 50))

    expect(first).toHaveLength(6)
    expect(ordering(first)).toEqual(ordering(second))
    expect(first.every((question) => question.cardId !== exactDuplicate.id)).toBe(true)
    for (const type of ['HANZI_TO_MEANING', 'MEANING_TO_HANZI', 'PINYIN_TO_HANZI'] as const) {
      const questions = first.filter((question) => question.type === type)
      expect(questions).toHaveLength(2)
      expect(new Set(questions.map((question) => question.prompt)).size).toBe(2)
      for (const question of questions) {
        expect(question.options).toHaveLength(2)
        expect(new Set(question.options.map((option) => option.label)).size).toBe(2)
      }
    }
  })

  it.each([
    ['HANZI_TO_MEANING', [{ ...cards[0] }, { ...cards[1], hanzi: cards[0].hanzi }, { ...cards[2] }]],
    ['MEANING_TO_HANZI', [{ ...cards[0] }, { ...cards[1], meaningVi: cards[0].meaningVi }, { ...cards[2] }]],
    ['PINYIN_TO_HANZI', [{ ...cards[0] }, { ...cards[1], pinyin: cards[0].pinyin }, { ...cards[2] }]],
  ] as const)('excludes an ambiguous %s prompt instead of asserting an arbitrary answer', (type, ambiguous) => {
    const questions = generateDeckQuiz([...ambiguous], generationOptions(sessionId, 50))
      .filter((question) => question.type === type)

    expect(questions).toHaveLength(1)
    expect(questions[0].cardId).toBe(cards[2].id)
    const source = ambiguous.find((card) => card.id === questions[0].cardId)
    expect(source).toBeDefined()
    const sourcePrompt = promptValue(type, source!)
    const mappedAnswers = ambiguous
      .filter((card) => promptValue(type, card) === sourcePrompt)
      .map((card) => answerValue(type, card))
    expect(new Set(mappedAnswers).size).toBe(1)
    const correctLabel = questions[0].options.find((option) => option.id === questions[0].correctOptionId)?.label
    expect(correctLabel).toBe(mappedAnswers[0])
    expect(questions[0].explanation).toContain(correctLabel)
  })

  it('omits types with ambiguous prompts or fewer than two distinct displayed answers', () => {
    const insufficient: QuizSourceCard[] = [
      { ...cards[0], hanzi: '同', pinyin: 'tóng', meaningVi: 'giống' },
      { ...cards[1], hanzi: '同', pinyin: 'tóng', meaningVi: 'khác' },
      { ...cards[2], hanzi: '同', pinyin: 'tóng', meaningVi: 'nữa' },
    ]

    const questions = generateDeckQuiz(insufficient, generationOptions(sessionId, 50))

    expect(questions).toEqual([])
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

function promptValue(type: GeneratedQuizQuestion['type'], card: QuizSourceCard): string {
  if (type === 'HANZI_TO_MEANING') return card.hanzi
  if (type === 'MEANING_TO_HANZI') return card.meaningVi
  return card.pinyin
}

function answerValue(type: GeneratedQuizQuestion['type'], card: QuizSourceCard): string {
  return type === 'HANZI_TO_MEANING' ? card.meaningVi : card.hanzi
}
