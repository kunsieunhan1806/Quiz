import { officialDeckSeeds, loadCourse, type OfficialDeckSeed } from '@hanzi/course-content'
import { resolve } from 'node:path'

export const OFFICIAL_LESSON_ONE_DECK_ID = '10000000-0000-4000-8101-000000000001'

const OFFICIAL_LESSON_ONE_CARDS = [
  { id: '10000000-0000-4000-8201-000000000001', hanzi: '你' },
  { id: '10000000-0000-4000-8201-000000000002', hanzi: '好' },
  { id: '10000000-0000-4000-8201-000000000003', hanzi: '您' },
  { id: '10000000-0000-4000-8201-000000000004', hanzi: '你们' },
  { id: '10000000-0000-4000-8201-000000000005', hanzi: '对不起' },
  { id: '10000000-0000-4000-8201-000000000006', hanzi: '没关系' },
] as const

export function validateOfficialLessonOneDeck(seed: OfficialDeckSeed): void {
  const hasExactCards = seed.cards.length === OFFICIAL_LESSON_ONE_CARDS.length
    && seed.cards.every((card, index) => card.id === OFFICIAL_LESSON_ONE_CARDS[index]?.id && card.hanzi === OFFICIAL_LESSON_ONE_CARDS[index]?.hanzi)
  const uniqueIds = new Set(seed.cards.map((card) => card.id)).size === seed.cards.length
  const uniqueHanzi = new Set(seed.cards.map((card) => card.hanzi)).size === seed.cards.length
  const hasCompleteCards = seed.cards.every((card) => Object.values(card).every((value) => value.trim().length > 0))

  if (seed.id !== OFFICIAL_LESSON_ONE_DECK_ID || !hasExactCards || !uniqueIds || !uniqueHanzi || !hasCompleteCards) {
    throw new Error('Official Lesson 1 deck must contain the exact six cards in canonical order')
  }
}

export async function officialLessonOneDeckSeed(): Promise<OfficialDeckSeed> {
  const course = await loadCourse(resolve(import.meta.dirname, '../../content/courses'), 'hsk1')
  const lesson = course.lessons.find((candidate) => candidate.id === 'hsk1-lesson-01' && candidate.order === 1)
  const seed = officialDeckSeeds(course).find((candidate) => candidate.id === OFFICIAL_LESSON_ONE_DECK_ID)

  if (!lesson || !seed || lesson.deck.id !== seed.id) {
    throw new Error('Course Lesson 1 must reference the official Lesson 1 deck')
  }
  validateOfficialLessonOneDeck(seed)
  return seed
}
