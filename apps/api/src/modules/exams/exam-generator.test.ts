import { describe, expect, it } from 'vitest'
import {
  assertExamQuestionPublic,
  assertExamSnapshot,
  generateExamSnapshot,
  toPublicQuestion,
  type ExamQuestionSnapshot,
  type ExamSourceCard,
} from './exam-generator.js'

const seedModuleUrl = new URL('../../../../../prisma/seed/hsk1-starter.ts', import.meta.url).href
// A computed URL exercises the canonical root seed without pulling it into the API TypeScript rootDir.
const { hsk1Starter } = await import(seedModuleUrl) as {
  hsk1Starter: readonly ExamSourceCard[]
}

const attemptId = '10000000-0000-4000-8000-000000000001'
const anotherAttemptId = '10000000-0000-4000-8000-000000000002'
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('generateExamSnapshot', () => {
  it.each([10, 20] as const)('creates a balanced %i-question exam with deterministic alternating kinds', (questionCount) => {
    const snapshot = generateExamSnapshot(hsk1Starter, { attemptId, questionCount })
    const half = questionCount / 2

    expect(snapshot).toHaveLength(questionCount)
    expect(snapshot.filter((question) => question.section === 'LISTENING')).toHaveLength(half)
    expect(snapshot.filter((question) => question.section === 'READING')).toHaveLength(half)
    expect(snapshot.slice(0, half).map((question) => question.kind)).toEqual(
      Array.from({ length: half }, (_, index) => (
        index % 2 === 0 ? 'LISTENING_WORD' : 'LISTENING_SENTENCE'
      )),
    )
    expect(snapshot.slice(half).map((question) => question.kind)).toEqual(
      Array.from({ length: half }, (_, index) => (
        ['READING_MEANING', 'READING_HANZI', 'READING_PINYIN'] as const
      )[index % 3]),
    )
  })

  it('is byte deterministic for the same attempt and stable card set, but changes with the attempt seed', () => {
    const first = generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 20 })
    const repeated = generateExamSnapshot([...hsk1Starter].reverse(), { attemptId, questionCount: 20 })
    const changedSeed = generateExamSnapshot(hsk1Starter, { attemptId: anotherAttemptId, questionCount: 20 })

    expect(JSON.stringify(first)).toBe(JSON.stringify(repeated))
    expect(orderingWithoutOpaqueIds(first)).not.toEqual(orderingWithoutOpaqueIds(changedSeed))
  })

  it('uses deterministic opaque UUIDs derived from attempt/index/position rather than source card IDs', () => {
    const first = generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 })
    const repeated = generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 })
    const sourceIds = new Set(hsk1Starter.map((card) => card.id))

    expect(first.map((question) => question.id)).toEqual(repeated.map((question) => question.id))
    for (const [index, question] of first.entries()) {
      expect(question.id).toMatch(uuidPattern)
      expect(sourceIds.has(question.id)).toBe(false)
      expect(question.options.map((option) => option.id))
        .toEqual(repeated[index].options.map((option) => option.id))
      for (const option of question.options) {
        expect(option.id).toMatch(uuidPattern)
        expect(sourceIds.has(option.id)).toBe(false)
      }
    }
  })

  it('implements every kind mapping against the actual HSK1 starter export', () => {
    const sourceById = new Map(hsk1Starter.map((card) => [card.id, card]))
    const snapshot = generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 20 })

    expect(new Set(snapshot.map((question) => question.kind))).toEqual(new Set([
      'LISTENING_WORD',
      'LISTENING_SENTENCE',
      'READING_MEANING',
      'READING_HANZI',
      'READING_PINYIN',
    ]))

    for (const question of snapshot) {
      const source = sourceById.get(question.sourceCardId)
      expect(source).toBeDefined()
      const correctText = question.options.find((option) => option.id === question.correctOptionId)?.text

      if (question.kind === 'LISTENING_WORD') {
        expect(question).toMatchObject({
          section: 'LISTENING',
          promptVi: 'Nghe và chọn nghĩa tiếng Việt đúng.',
          speechText: source!.hanzi,
        })
        expect(correctText).toBe(source!.meaningVi)
      } else if (question.kind === 'LISTENING_SENTENCE') {
        expect(question).toMatchObject({
          section: 'LISTENING',
          promptVi: 'Nghe và chọn bản dịch tiếng Việt đúng.',
          speechText: source!.exampleZh,
        })
        expect(correctText).toBe(source!.exampleVi)
      } else if (question.kind === 'READING_MEANING') {
        expect(question).toMatchObject({
          section: 'READING',
          promptVi: `“${source!.hanzi}” có nghĩa là gì?`,
          speechText: null,
        })
        expect(correctText).toBe(source!.meaningVi)
      } else if (question.kind === 'READING_HANZI') {
        expect(question).toMatchObject({
          section: 'READING',
          promptVi: `Chọn Hán tự có nghĩa “${source!.meaningVi}”.`,
          speechText: null,
        })
        expect(correctText).toBe(source!.hanzi)
      } else {
        expect(question).toMatchObject({
          section: 'READING',
          promptVi: `Pinyin của “${source!.hanzi}” là gì?`,
          speechText: null,
        })
        expect(correctText).toBe(source!.pinyin)
      }

      expect(question.explanation).toContain(source!.hanzi)
      expect(question.explanation).toContain(source!.pinyin)
      expect(question.explanation).toContain(source!.meaningVi)
      expect(question.explanation).toContain(source!.exampleZh)
      expect(question.explanation).toContain(source!.examplePinyin)
      expect(question.explanation).toContain(source!.exampleVi)
      expect(question.options).toHaveLength(4)
      expect(new Set(question.options.map((option) => option.text)).size).toBe(4)
    }
  })

  it('rejects ambiguous prompt groups and the real 他/她 tā homophone labels', () => {
    const homophoneIds = new Set(
      hsk1Starter.filter((card) => card.hanzi === '他' || card.hanzi === '她').map((card) => card.id),
    )
    const actualSeed = generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 20 })
    const pinyinQuestions = actualSeed.filter((question) => question.kind === 'READING_PINYIN')

    expect(pinyinQuestions.every((question) => !homophoneIds.has(question.sourceCardId))).toBe(true)
    expect(pinyinQuestions.every((question) => question.options.every((option) => option.text !== 'tā'))).toBe(true)

    const ambiguous = cloneCards(hsk1Starter.slice(0, 12))
    ambiguous[1] = {
      ...ambiguous[1],
      hanzi: ambiguous[0].hanzi,
      meaningVi: `${ambiguous[0].meaningVi} khác`,
    }
    const ambiguousIds = new Set([ambiguous[0].id, ambiguous[1].id])
    const generated = generateExamSnapshot(ambiguous, { attemptId, questionCount: 10 })
    expect(generated.filter((question) => question.kind === 'READING_MEANING'))
      .toSatisfy((questions: ExamQuestionSnapshot[]) => questions.every(
        (question) => !ambiguousIds.has(question.sourceCardId),
      ))
  })

  it('fails closed with EXAM_INSUFFICIENT_CARDS for incomplete examples, too few cards, or invalid counts', () => {
    expect(() => generateExamSnapshot(hsk1Starter.slice(0, 7), { attemptId, questionCount: 10 }))
      .toThrowError(expect.objectContaining({ code: 'EXAM_INSUFFICIENT_CARDS' }))

    const incomplete = cloneCards(hsk1Starter.slice(0, 8))
    incomplete[0] = { ...incomplete[0], exampleVi: '' }
    expect(() => generateExamSnapshot(incomplete, { attemptId, questionCount: 10 }))
      .toThrowError(expect.objectContaining({ code: 'EXAM_INSUFFICIENT_CARDS' }))

    expect(() => generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 12 as 10 }))
      .toThrow(RangeError)
  })
})

describe('exam snapshot/public DTO validation', () => {
  it.each([
    ['invalid UUID', (question: ExamQuestionSnapshot) => { question.id = 'source-card-id' }],
    ['option count', (question: ExamQuestionSnapshot) => { question.options.pop() }],
    ['duplicate option IDs', (question: ExamQuestionSnapshot) => { question.options[1].id = question.options[0].id }],
    ['duplicate displayed text with unique IDs', (question: ExamQuestionSnapshot) => { question.options[1].text = question.options[0].text }],
    ['missing correct option', (question: ExamQuestionSnapshot) => { question.correctOptionId = anotherAttemptId }],
    ['section/kind mismatch', (question: ExamQuestionSnapshot) => { question.section = 'READING' }],
    ['kind sequence mismatch', (question: ExamQuestionSnapshot) => { question.kind = 'LISTENING_SENTENCE' }],
  ])('rejects snapshot corruption: %s', (_label, corrupt) => {
    const snapshot = structuredClone(generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 }))
    const listening = snapshot.find((question) => question.section === 'LISTENING')!
    corrupt(listening)

    expect(() => assertExamSnapshot(snapshot)).toThrow(TypeError)
  })

  it('whitelists and validates the recursive public DTO without leaking hidden keys or source UUIDs', () => {
    const snapshot = generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 })
    const sourceIds = new Set(snapshot.map((question) => question.sourceCardId))
    const publicQuestions = snapshot.map((question, index) => toPublicQuestion(question, index, {
      selectedOptionId: index === 0 ? question.options[0].id : null,
      revision: index === 0 ? 1 : 0,
      playCount: question.section === 'LISTENING' ? 1 : 0,
    }))

    publicQuestions.forEach(assertExamQuestionPublic)
    const forbiddenKeys = new Set([
      'speechText',
      'sourceCardId',
      'correctOptionId',
      'explanation',
    ])
    walk(publicQuestions, (key) => expect(forbiddenKeys.has(key)).toBe(false))
    const raw = JSON.stringify(publicQuestions)
    for (const key of forbiddenKeys) expect(raw).not.toContain(key)
    for (const sourceId of sourceIds) expect(raw).not.toContain(sourceId)
    expect(publicQuestions[0]).toEqual({
      id: snapshot[0].id,
      index: 0,
      section: snapshot[0].section,
      kind: snapshot[0].kind,
      promptVi: snapshot[0].promptVi,
      options: snapshot[0].options,
      selectedOptionId: snapshot[0].options[0].id,
      revision: 1,
      playCount: 1,
    })
  })

  it('rejects opaque question/option IDs that collide with any source-card UUID', () => {
    const questionCollision = structuredClone(generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 }))
    questionCollision[0].id = questionCollision[0].sourceCardId
    expect(() => assertExamSnapshot(questionCollision)).toThrow(TypeError)
    expect(() => toPublicQuestion(questionCollision[0], 0, emptyProgress())).toThrow(TypeError)

    const optionCollision = structuredClone(generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 }))
    const originalOptionId = optionCollision[0].options[0].id
    optionCollision[0].options[0].id = optionCollision[0].sourceCardId
    if (optionCollision[0].correctOptionId === originalOptionId) {
      optionCollision[0].correctOptionId = optionCollision[0].sourceCardId
    }
    expect(() => assertExamSnapshot(optionCollision)).toThrow(TypeError)
    expect(() => toPublicQuestion(optionCollision[0], 0, emptyProgress())).toThrow(TypeError)

    const crossQuestionCollision = structuredClone(generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 }))
    crossQuestionCollision[0].id = crossQuestionCollision[1].sourceCardId
    expect(() => assertExamSnapshot(crossQuestionCollision)).toThrow(TypeError)

    const crossOptionCollision = structuredClone(generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 }))
    const originalCrossOptionId = crossOptionCollision[0].options[0].id
    crossOptionCollision[0].options[0].id = crossOptionCollision[1].sourceCardId
    if (crossOptionCollision[0].correctOptionId === originalCrossOptionId) {
      crossOptionCollision[0].correctOptionId = crossOptionCollision[1].sourceCardId
    }
    expect(() => assertExamSnapshot(crossOptionCollision)).toThrow(TypeError)
  })

  it('rejects corrupted public DTO state at runtime', () => {
    const [snapshot] = generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 })
    const publicQuestion = toPublicQuestion(snapshot, 0, {
      selectedOptionId: null,
      revision: 0,
      playCount: 0,
    })

    expect(() => assertExamQuestionPublic({
      ...publicQuestion,
      options: publicQuestion.options.map((option, index) => ({
        ...option,
        text: index === 1 ? publicQuestion.options[0].text : option.text,
      })),
    })).toThrow(TypeError)
    expect(() => assertExamQuestionPublic({
      ...publicQuestion,
      options: publicQuestion.options.map((option, index) => ({
        ...option,
        id: index === 0 ? publicQuestion.id : option.id,
      })),
    })).toThrow(TypeError)
    expect(() => toPublicQuestion(snapshot, 0, {
      selectedOptionId: 'not-a-uuid',
      revision: -1,
      playCount: 0,
    })).toThrow(TypeError)
  })

  it.each([
    ['option corruption', (question: ReturnType<typeof toPublicQuestion>) => {
      question.options[1].text = question.options[0].text
    }],
    ['section/kind corruption', (question: ReturnType<typeof toPublicQuestion>) => {
      question.kind = 'READING_MEANING'
    }],
  ])('labels %s as an invalid public question', (_label, corrupt) => {
    const [snapshot] = generateExamSnapshot(hsk1Starter, { attemptId, questionCount: 10 })
    const publicQuestion = toPublicQuestion(snapshot, 0, emptyProgress())
    corrupt(publicQuestion)

    expect(() => assertExamQuestionPublic(publicQuestion))
      .toThrowError(/^Invalid public exam question:/)
  })
})

function cloneCards(cards: readonly ExamSourceCard[]): ExamSourceCard[] {
  return cards.map((card) => ({ ...card }))
}

function emptyProgress() {
  return { selectedOptionId: null, revision: 0, playCount: 0 }
}

function orderingWithoutOpaqueIds(snapshot: readonly ExamQuestionSnapshot[]) {
  return snapshot.map((question) => ({
    kind: question.kind,
    sourceCardId: question.sourceCardId,
    promptVi: question.promptVi,
    speechText: question.speechText,
    optionTexts: question.options.map((option) => option.text),
    correctIndex: question.options.findIndex((option) => option.id === question.correctOptionId),
  }))
}

function walk(value: unknown, visitKey: (key: string) => void): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item) => walk(item, visitKey))
    return
  }
  for (const [key, nested] of Object.entries(value)) {
    visitKey(key)
    walk(nested, visitKey)
  }
}
