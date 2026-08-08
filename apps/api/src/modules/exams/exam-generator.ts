import type {
  ExamQuestionKind,
  ExamQuestionOption,
  ExamQuestionPublic,
  ExamSection,
} from '@hanzi/shared'
import { createHash } from 'node:crypto'
import { seededRandom, shuffle } from '../../lib/seeded-random.js'

export type ExamSourceCard = {
  id: string
  hanzi: string
  pinyin: string
  meaningVi: string
  exampleZh: string
  examplePinyin: string
  exampleVi: string
}

export type ExamQuestionSnapshot = {
  id: string
  section: ExamSection
  kind: ExamQuestionKind
  promptVi: string
  speechText: string | null
  sourceCardId: string
  options: ExamQuestionOption[]
  correctOptionId: string
  explanation: string
}

export type GenerateExamSnapshotOptions = {
  attemptId: string
  questionCount: 10 | 20
}

export type ExamQuestionProgress = {
  selectedOptionId: string | null
  revision: number
  playCount: number
}

type QuestionDescriptor = {
  kind: ExamQuestionKind
  section: ExamSection
  promptValue: (card: ExamSourceCard) => string
  answer: (card: ExamSourceCard) => string
  promptVi: (card: ExamSourceCard) => string
  speechText: (card: ExamSourceCard) => string | null
}

type EligibleKind = {
  descriptor: QuestionDescriptor
  sources: ExamSourceCard[]
  answerLabels: string[]
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const internalSnapshotKeys = [
  'correctOptionId',
  'explanation',
  'id',
  'kind',
  'options',
  'promptVi',
  'section',
  'sourceCardId',
  'speechText',
] as const
const publicQuestionKeys = [
  'id',
  'index',
  'kind',
  'options',
  'playCount',
  'promptVi',
  'revision',
  'section',
  'selectedOptionId',
] as const
const optionKeys = ['id', 'text'] as const

const descriptors: readonly QuestionDescriptor[] = [
  {
    kind: 'LISTENING_WORD',
    section: 'LISTENING',
    promptValue: (card) => card.hanzi,
    answer: (card) => card.meaningVi,
    promptVi: () => 'Nghe và chọn nghĩa tiếng Việt đúng.',
    speechText: (card) => card.hanzi,
  },
  {
    kind: 'LISTENING_SENTENCE',
    section: 'LISTENING',
    promptValue: (card) => card.exampleZh,
    answer: (card) => card.exampleVi,
    promptVi: () => 'Nghe và chọn bản dịch tiếng Việt đúng.',
    speechText: (card) => card.exampleZh,
  },
  {
    kind: 'READING_MEANING',
    section: 'READING',
    promptValue: (card) => card.hanzi,
    answer: (card) => card.meaningVi,
    promptVi: (card) => `“${card.hanzi}” có nghĩa là gì?`,
    speechText: () => null,
  },
  {
    kind: 'READING_HANZI',
    section: 'READING',
    promptValue: (card) => card.meaningVi,
    answer: (card) => card.hanzi,
    promptVi: (card) => `Chọn Hán tự có nghĩa “${card.meaningVi}”.`,
    speechText: () => null,
  },
  {
    kind: 'READING_PINYIN',
    section: 'READING',
    promptValue: (card) => card.hanzi,
    answer: (card) => card.pinyin,
    promptVi: (card) => `Pinyin của “${card.hanzi}” là gì?`,
    speechText: () => null,
  },
]

const descriptorByKind = new Map(descriptors.map((descriptor) => [descriptor.kind, descriptor]))

export class ExamGenerationError extends Error {
  readonly code = 'EXAM_INSUFFICIENT_CARDS'

  constructor() {
    super('The official deck does not contain enough unambiguous cards to generate this exam')
    this.name = 'ExamGenerationError'
  }
}

export function generateExamSnapshot(
  cards: readonly ExamSourceCard[],
  options: GenerateExamSnapshotOptions,
): ExamQuestionSnapshot[] {
  if (options.questionCount !== 10 && options.questionCount !== 20) {
    throw new RangeError('questionCount must be exactly 10 or 20')
  }
  if (!isUuid(options.attemptId)) throw new TypeError('attemptId must be a UUID')

  const stableCards = [...cards]
    .filter(hasCompleteContent)
    .sort((left, right) => compareText(left.id, right.id))
  if (stableCards.length < 8) throw new ExamGenerationError()

  const random = seededRandom(['hanzi-practice-exam-seed:v1', options.attemptId].join('\0'))
  const kinds = buildKindSequence(options.questionCount)
  const eligibleByKind = new Map<ExamQuestionKind, EligibleKind>()
  for (const descriptor of descriptors) {
    const eligible = buildEligibleKind(stableCards, descriptor)
    const requiredSourceCount = Math.max(4, kinds.filter((kind) => kind === descriptor.kind).length)
    if (eligible.sources.length < requiredSourceCount || eligible.answerLabels.length < requiredSourceCount) {
      throw new ExamGenerationError()
    }
    eligibleByKind.set(descriptor.kind, {
      ...eligible,
      descriptor,
      sources: shuffle(eligible.sources, random),
    })
  }

  const sourceOffsets = new Map<ExamQuestionKind, number>()
  const snapshot = kinds.map((kind, index) => {
    const eligible = eligibleByKind.get(kind)
    if (!eligible) throw new ExamGenerationError()
    const offset = sourceOffsets.get(kind) ?? 0
    sourceOffsets.set(kind, offset + 1)
    const source = eligible.sources[offset % eligible.sources.length]
    const correctText = eligible.descriptor.answer(source)
    const distractors = shuffle(
      eligible.answerLabels.filter((label) => normalize(label) !== normalize(correctText)),
      random,
    ).slice(0, 3)
    const optionTexts = shuffle([correctText, ...distractors], random)
    const questionId = deterministicUuid('hanzi-practice-exam-question-id:v1', [
      options.attemptId,
      String(index),
    ])
    const questionOptions = optionTexts.map((text, position) => ({
      id: deterministicUuid('hanzi-practice-exam-option-id:v1', [
        options.attemptId,
        String(index),
        String(position),
      ]),
      text,
    }))
    const correctOption = questionOptions.find((option) => option.text === correctText)
    if (!correctOption) throw new ExamGenerationError()

    return {
      id: questionId,
      section: eligible.descriptor.section,
      kind,
      promptVi: eligible.descriptor.promptVi(source),
      speechText: eligible.descriptor.speechText(source),
      sourceCardId: source.id,
      options: questionOptions,
      correctOptionId: correctOption.id,
      explanation: buildExplanation(source),
    }
  })

  assertExamSnapshot(snapshot)
  return snapshot
}

export function assertExamSnapshot(value: unknown): asserts value is ExamQuestionSnapshot[] {
  if (!Array.isArray(value) || (value.length !== 10 && value.length !== 20)) {
    invalidSnapshot('expected exactly 10 or 20 questions')
  }

  const globallyUsedIds = new Set<string>()
  const sourceCardIds = collectSourceCardIds(value)
  const expectedKinds = buildKindSequence(value.length)
  for (const [index, rawQuestion] of value.entries()) {
    if (!isRecord(rawQuestion) || rawQuestion.kind !== expectedKinds[index]) {
      invalidSnapshot(`question ${index} breaks the balanced kind sequence`)
    }
    validateSnapshotQuestion(rawQuestion, index, globallyUsedIds, sourceCardIds)
  }
}

export function toPublicQuestion(
  snapshot: ExamQuestionSnapshot,
  index: number,
  progress: ExamQuestionProgress,
): ExamQuestionPublic {
  assertExamSnapshotQuestion(snapshot)
  const publicQuestion: ExamQuestionPublic = {
    id: snapshot.id,
    index,
    section: snapshot.section,
    kind: snapshot.kind,
    promptVi: snapshot.promptVi,
    options: snapshot.options.map((option) => ({ id: option.id, text: option.text })),
    selectedOptionId: progress.selectedOptionId,
    revision: progress.revision,
    playCount: progress.playCount,
  }
  assertExamQuestionPublic(publicQuestion)
  return publicQuestion
}

export function assertExamQuestionPublic(value: unknown): asserts value is ExamQuestionPublic {
  if (!isRecord(value) || !hasExactKeys(value, publicQuestionKeys)) {
    invalidPublicQuestion('invalid shape')
  }
  const question = value as Record<string, unknown>
  if (!isUuid(question.id) || !Number.isInteger(question.index) || (question.index as number) < 0 || (question.index as number) > 19) {
    invalidPublicQuestion('invalid id or index')
  }
  if (!isExamSection(question.section) || !isExamQuestionKind(question.kind)) {
    invalidPublicQuestion('invalid section or kind')
  }
  validatePublicCompatibility(question.section, question.kind, invalidPublicQuestion)
  if (!isNonEmptyText(question.promptVi)) invalidPublicQuestion('invalid prompt')
  const optionIds = validateOptions(question.options, 'public question', invalidPublicQuestion)
  if (optionIds.includes(question.id as string)) invalidPublicQuestion('question and option ids must be unique')
  if (question.selectedOptionId !== null && (
    !isUuid(question.selectedOptionId) || !optionIds.includes(question.selectedOptionId)
  )) {
    invalidPublicQuestion('selected option is not a member of the question')
  }
  if (!Number.isInteger(question.revision) || (question.revision as number) < 0) {
    invalidPublicQuestion('invalid revision')
  }
  if (!Number.isInteger(question.playCount) || (question.playCount as number) < 0 || (question.playCount as number) > 2) {
    invalidPublicQuestion('invalid play count')
  }
}

function buildKindSequence(questionCount: 10 | 20): ExamQuestionKind[] {
  const half = questionCount / 2
  const listening = Array.from({ length: half }, (_, index): ExamQuestionKind => (
    index % 2 === 0 ? 'LISTENING_WORD' : 'LISTENING_SENTENCE'
  ))
  const readingKinds = ['READING_MEANING', 'READING_HANZI', 'READING_PINYIN'] as const
  const reading = Array.from({ length: half }, (_, index): ExamQuestionKind => readingKinds[index % readingKinds.length])
  return [...listening, ...reading]
}

function buildEligibleKind(
  cards: readonly ExamSourceCard[],
  descriptor: QuestionDescriptor,
): Pick<EligibleKind, 'sources' | 'answerLabels'> {
  const promptGroups = groupBy(cards, (card) => normalize(descriptor.promptValue(card)))
  const answerGroups = groupBy(cards, (card) => normalize(descriptor.answer(card)))
  const sources = cards.filter((card) => {
    const promptGroup = promptGroups.get(normalize(descriptor.promptValue(card))) ?? []
    const answerGroup = answerGroups.get(normalize(descriptor.answer(card))) ?? []
    const mappedAnswers = new Set(promptGroup.map((candidate) => normalize(descriptor.answer(candidate))))
    return mappedAnswers.size === 1 && answerGroup.length === 1
  })
  return {
    sources,
    answerLabels: sources.map(descriptor.answer),
  }
}

function groupBy(
  cards: readonly ExamSourceCard[],
  keyFor: (card: ExamSourceCard) => string,
): Map<string, ExamSourceCard[]> {
  const groups = new Map<string, ExamSourceCard[]>()
  for (const card of cards) {
    const key = keyFor(card)
    const group = groups.get(key) ?? []
    group.push(card)
    groups.set(key, group)
  }
  return groups
}

function hasCompleteContent(card: ExamSourceCard): boolean {
  return isUuid(card.id) && [
    card.hanzi,
    card.pinyin,
    card.meaningVi,
    card.exampleZh,
    card.examplePinyin,
    card.exampleVi,
  ].every(isNonEmptyText)
}

function buildExplanation(card: ExamSourceCard): string {
  return `“${card.hanzi}” (${card.pinyin}) có nghĩa là “${card.meaningVi}”. Ví dụ: ${card.exampleZh} (${card.examplePinyin}) — ${card.exampleVi}`
}

function deterministicUuid(domain: string, parts: readonly string[]): string {
  const bytes = createHash('sha256').update([domain, ...parts].join('\0'), 'utf8').digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function assertExamSnapshotQuestion(value: unknown): asserts value is ExamQuestionSnapshot {
  validateSnapshotQuestion(value, 0, new Set<string>(), collectSourceCardIds([value]))
}

function validateSnapshotQuestion(
  rawQuestion: unknown,
  index: number,
  globallyUsedIds: Set<string>,
  sourceCardIds: ReadonlySet<string>,
): void {
  if (!isRecord(rawQuestion) || !hasExactKeys(rawQuestion, internalSnapshotKeys)) {
    invalidSnapshot(`question ${index} has an invalid shape`)
  }
  const question = rawQuestion as Record<string, unknown>
  if (!isUuid(question.id) || globallyUsedIds.has(question.id) || sourceCardIds.has(question.id)) {
    invalidSnapshot(`question ${index} has an invalid or duplicate id`)
  }
  globallyUsedIds.add(question.id as string)
  if (!isExamSection(question.section) || !isExamQuestionKind(question.kind)) {
    invalidSnapshot(`question ${index} has an invalid section or kind`)
  }
  if (!isNonEmptyText(question.promptVi) || !isUuid(question.sourceCardId)) {
    invalidSnapshot(`question ${index} has invalid source metadata`)
  }
  if (!isNonEmptyText(question.explanation)) {
    invalidSnapshot(`question ${index} has an invalid explanation`)
  }
  validateCompatibility(index, question.section, question.kind, question.speechText)
  const optionIds = validateOptions(question.options, `question ${index}`)
  for (const optionId of optionIds) {
    if (globallyUsedIds.has(optionId) || sourceCardIds.has(optionId)) {
      invalidSnapshot(`question ${index} reuses a reserved or opaque id`)
    }
    globallyUsedIds.add(optionId)
  }
  if (!isUuid(question.correctOptionId) || optionIds.filter((id) => id === question.correctOptionId).length !== 1) {
    invalidSnapshot(`question ${index} must have exactly one correct option`)
  }
}

function collectSourceCardIds(questions: readonly unknown[]): Set<string> {
  const sourceCardIds = new Set<string>()
  for (const [index, question] of questions.entries()) {
    if (!isRecord(question) || !isUuid(question.sourceCardId)) {
      invalidSnapshot(`question ${index} has an invalid source card id`)
    }
    sourceCardIds.add(question.sourceCardId)
  }
  return sourceCardIds
}

function validateOptions(
  value: unknown,
  label: string,
  invalid: (detail: string) => never = invalidSnapshot,
): string[] {
  if (!Array.isArray(value) || value.length !== 4) invalid(`${label} must have four options`)
  const ids: string[] = []
  const texts = new Set<string>()
  for (const [index, rawOption] of value.entries()) {
    if (!isRecord(rawOption) || !hasExactKeys(rawOption, optionKeys) || !isUuid(rawOption.id) || !isNonEmptyText(rawOption.text)) {
      invalid(`${label} option ${index} is invalid`)
    }
    const id = rawOption.id as string
    const text = normalize(rawOption.text as string)
    if (ids.includes(id) || texts.has(text)) invalid(`${label} option ids and text must be unique`)
    ids.push(id)
    texts.add(text)
  }
  return ids
}

function validateCompatibility(
  index: number,
  section: unknown,
  kind: unknown,
  speechText: unknown,
): void {
  validatePublicCompatibility(section, kind)
  if (section === 'LISTENING' && !isNonEmptyText(speechText)) {
    invalidSnapshot(`question ${index} listening speech is missing`)
  }
  if (section === 'READING' && speechText !== null) {
    invalidSnapshot(`question ${index} reading speech must be null`)
  }
}

function validatePublicCompatibility(
  section: unknown,
  kind: unknown,
  invalid: (detail: string) => never = invalidSnapshot,
): void {
  const descriptor = isExamQuestionKind(kind) ? descriptorByKind.get(kind) : undefined
  if (!descriptor || descriptor.section !== section) invalid('section and kind are incompatible')
}

function hasExactKeys(record: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(record).sort()
  return keys.length === expected.length && keys.every((key, index) => key === expected[index])
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value)
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && normalize(value).length > 0
}

function normalize(value: string): string {
  return value.normalize('NFC').trim().toLowerCase()
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function isExamSection(value: unknown): value is ExamSection {
  return value === 'LISTENING' || value === 'READING'
}

function isExamQuestionKind(value: unknown): value is ExamQuestionKind {
  return descriptorByKind.has(value as ExamQuestionKind)
}

function invalidSnapshot(detail: string): never {
  throw new TypeError(`Invalid exam snapshot: ${detail}`)
}

function invalidPublicQuestion(detail: string): never {
  throw new TypeError(`Invalid public exam question: ${detail}`)
}
