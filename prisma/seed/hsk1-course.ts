import { officialDeckSeeds, loadCourse, type OfficialDeckSeed } from '@hanzi/course-content'
import { resolve } from 'node:path'

export const OFFICIAL_LESSON_ONE_DECK_ID = '10000000-0000-4000-8101-000000000001'

const HSK1_LESSON_CARD_COUNTS = [6, 4, 9, 10, 10] as const
const OFFICIAL_LESSON_ONE_CARDS = [
  { id: '10000000-0000-4000-8201-000000000001', hanzi: '你' },
  { id: '10000000-0000-4000-8201-000000000002', hanzi: '好' },
  { id: '10000000-0000-4000-8201-000000000003', hanzi: '您' },
  { id: '10000000-0000-4000-8201-000000000004', hanzi: '你们' },
  { id: '10000000-0000-4000-8201-000000000005', hanzi: '对不起' },
  { id: '10000000-0000-4000-8201-000000000006', hanzi: '没关系' },
] as const

function lessonDeckId(order: number): string {
  return `10000000-0000-4000-81${String(order).padStart(2, '0')}-000000000001`
}

function lessonCardId(order: number, position: number): string {
  return `10000000-0000-4000-82${String(order).padStart(2, '0')}-${String(position).padStart(12, '0')}`
}

function hasCompleteCards(seed: OfficialDeckSeed): boolean {
  return seed.cards.every((card) => Object.values(card).every((value) => value.trim().length > 0))
}

function validateOfficialLessonDeck(seed: OfficialDeckSeed, order: number): void {
  const expectedCardCount = HSK1_LESSON_CARD_COUNTS[order - 1]
  const hasExactIdentity = seed.id === lessonDeckId(order)
    && seed.cards.length === expectedCardCount
    && seed.cards.every((card, index) => card.id === lessonCardId(order, index + 1))
  const uniqueIds = new Set(seed.cards.map((card) => card.id)).size === seed.cards.length
  const uniqueHanzi = new Set(seed.cards.map((card) => card.hanzi)).size === seed.cards.length

  if (!hasExactIdentity || !uniqueIds || !uniqueHanzi || !hasCompleteCards(seed)) {
    throw new Error(`Official Lesson ${order} deck must contain the registered cards in canonical order`)
  }
}

export function validateOfficialLessonOneDeck(seed: OfficialDeckSeed): void {
  validateOfficialLessonDeck(seed, 1)
  const hasExactCards = seed.cards.every((card, index) => (
    card.id === OFFICIAL_LESSON_ONE_CARDS[index]?.id && card.hanzi === OFFICIAL_LESSON_ONE_CARDS[index]?.hanzi
  ))

  if (!hasExactCards || seed.id !== OFFICIAL_LESSON_ONE_DECK_ID) {
    throw new Error('Official Lesson 1 deck must contain the exact six cards in canonical order')
  }
}

export function validateOfficialCourseDeckSeeds(seeds: readonly OfficialDeckSeed[]): void {
  if (seeds.length !== HSK1_LESSON_CARD_COUNTS.length) {
    throw new Error('HSK 1 must contain exactly five official lesson decks')
  }
  for (const [index, seed] of seeds.entries()) {
    validateOfficialLessonDeck(seed, index + 1)
  }
  validateOfficialLessonOneDeck(seeds[0] as OfficialDeckSeed)
  if (new Set(seeds.map((seed) => seed.id)).size !== seeds.length) {
    throw new Error('Official HSK 1 lesson deck IDs must be unique')
  }
  const cardIds = seeds.flatMap((seed) => seed.cards.map((card) => card.id))
  if (new Set(cardIds).size !== cardIds.length) {
    throw new Error('Official HSK 1 lesson card IDs must be unique')
  }
}

export async function officialCourseDeckSeeds(): Promise<OfficialDeckSeed[]> {
  const course = await loadCourse(resolve(import.meta.dirname, '../../content/courses'), 'hsk1')
  const seeds = officialDeckSeeds(course)
  validateOfficialCourseDeckSeeds(seeds)

  for (const [index, seed] of seeds.entries()) {
    const lesson = course.lessons[index]
    if (!lesson || lesson.order !== index + 1 || lesson.deck.id !== seed.id) {
      throw new Error(`Course Lesson ${index + 1} must reference its official lesson deck`)
    }
  }
  return seeds
}

export async function officialLessonOneDeckSeed(): Promise<OfficialDeckSeed> {
  const seed = (await officialCourseDeckSeeds())[0]
  if (!seed) throw new Error('Course Lesson 1 must reference the official Lesson 1 deck')
  validateOfficialLessonOneDeck(seed)
  return seed
}
