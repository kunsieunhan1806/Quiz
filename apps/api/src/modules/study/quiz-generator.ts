import type { QuizOption, QuizQuestionPublic, QuizQuestionType } from '@hanzi/shared'
import { createHash, randomUUID } from 'node:crypto'

export type QuizSourceCard = {
  id: string
  hanzi: string
  pinyin: string
  meaningVi: string
}

export type GeneratedQuizQuestion = {
  jti: string
  cardId: string
  type: QuizQuestionType
  prompt: string
  options: QuizOption[]
  correctOptionId: string
  explanation: string
}

export type GenerateDeckQuizOptions = {
  userId: string
  deckId: string
  sessionId: string
  questionCount: number
  randomUuid?: () => string
}

type QuestionDescriptor = {
  type: QuizQuestionType
  promptValue: (card: QuizSourceCard) => string
  answer: (card: QuizSourceCard) => string
  prompt: (card: QuizSourceCard) => string
  explanation: (card: QuizSourceCard) => string
}

const descriptors: QuestionDescriptor[] = [
  {
    type: 'HANZI_TO_MEANING',
    promptValue: (card) => card.hanzi,
    answer: (card) => card.meaningVi,
    prompt: (card) => `“${card.hanzi}” có nghĩa là gì?`,
    explanation: (card) => `“${card.hanzi}” có nghĩa là “${card.meaningVi}”.`,
  },
  {
    type: 'MEANING_TO_HANZI',
    promptValue: (card) => card.meaningVi,
    answer: (card) => card.hanzi,
    prompt: (card) => `Chọn Hán tự có nghĩa “${card.meaningVi}”.`,
    explanation: (card) => `Hán tự đúng cho “${card.meaningVi}” là “${card.hanzi}”.`,
  },
  {
    type: 'PINYIN_TO_HANZI',
    promptValue: (card) => card.pinyin,
    answer: (card) => card.hanzi,
    prompt: (card) => `Chọn Hán tự có pinyin “${card.pinyin}”.`,
    explanation: (card) => `Pinyin “${card.pinyin}” tương ứng với Hán tự “${card.hanzi}”.`,
  },
]

export function generateDeckQuiz(
  cards: readonly QuizSourceCard[],
  options: GenerateDeckQuizOptions,
): GeneratedQuizQuestion[] {
  if (!Number.isInteger(options.questionCount) || options.questionCount < 1 || options.questionCount > 50) {
    throw new RangeError('questionCount must be an integer from 1 to 50')
  }

  const random = seededRandom([
    'hanzi-study-quiz-seed:v1', options.userId, options.deckId, options.sessionId,
  ].join('\0'))
  const createUuid = options.randomUuid ?? randomUUID
  const stableCards = [...cards].sort((left, right) => left.id.localeCompare(right.id))
  const eligible = descriptors.flatMap((descriptor) => {
    const distinctAnswers = unique(stableCards.map(descriptor.answer))
    if (distinctAnswers.length < 2) return []
    const promptGroups = new Map<string, { card: QuizSourceCard; answers: Set<string> }>()
    for (const card of stableCards) {
      const promptValue = descriptor.promptValue(card)
      const group = promptGroups.get(promptValue) ?? { card, answers: new Set<string>() }
      group.answers.add(descriptor.answer(card))
      promptGroups.set(promptValue, group)
    }
    return [...promptGroups.values()]
      .filter((group) => group.answers.size === 1)
      .map((group) => ({ card: group.card, descriptor, distinctAnswers }))
  })

  return shuffle(eligible, random)
    .slice(0, options.questionCount)
    .map(({ card, descriptor, distinctAnswers }) => {
      const correctLabel = descriptor.answer(card)
      const distractors = shuffle(
        distinctAnswers.filter((label) => label !== correctLabel),
        random,
      ).slice(0, 3)
      const optionLabels = shuffle([correctLabel, ...distractors], random)
      const optionPairs = optionLabels.map((label) => ({ id: createUuid(), label }))
      const correctOption = optionPairs.find((option) => option.label === correctLabel)
      if (!correctOption) throw new Error('Generated quiz is missing its correct option')
      return {
        jti: createUuid(),
        cardId: card.id,
        type: descriptor.type,
        prompt: descriptor.prompt(card),
        options: optionPairs,
        correctOptionId: correctOption.id,
        explanation: descriptor.explanation(card),
      }
    })
}

export function toPublicQuizQuestion(
  question: GeneratedQuizQuestion,
  questionToken: string,
): QuizQuestionPublic {
  return {
    questionId: question.jti,
    questionToken,
    type: question.type,
    prompt: question.prompt,
    options: question.options.map((option) => ({ ...option })),
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

function shuffle<T>(values: readonly T[], random: () => number): T[] {
  const result = [...values]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1))
    ;[result[index], result[target]] = [result[target], result[index]]
  }
  return result
}

function seededRandom(seed: string): () => number {
  const digest = createHash('sha256').update(seed, 'utf8').digest()
  let a = digest.readUInt32LE(0)
  let b = digest.readUInt32LE(4)
  let c = digest.readUInt32LE(8)
  let d = digest.readUInt32LE(12)
  return () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0
    const value = (a + b + d) >>> 0
    d = (d + 1) >>> 0
    a = (b ^ (b >>> 9)) >>> 0
    b = (c + (c << 3)) >>> 0
    c = ((c << 21) | (c >>> 11)) >>> 0
    c = (c + value) >>> 0
    return value / 4_294_967_296
  }
}
