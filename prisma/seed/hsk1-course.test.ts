import { describe, expect, it } from 'vitest'
import { loadCourse } from '@hanzi/course-content'
import { resolve } from 'node:path'
import { officialCourseDeckSeeds, officialLessonOneDeckSeed, validateOfficialLessonOneDeck } from './hsk1-course.js'

describe('official HSK 1 course deck seed', () => {
  it('projects the exact fifteen registered course decks with canonical identities and vocabulary links', async () => {
    const [course, seeds] = await Promise.all([
      loadCourse(resolve(import.meta.dirname, '../../content/courses'), 'hsk1'),
      officialCourseDeckSeeds(),
    ])

    expect(seeds).toHaveLength(15)
    expect(seeds.map((seed) => seed.cards.length)).toEqual([6, 4, 9, 10, 10, 12, 12, 15, 14, 12, 11, 13, 10, 16, 9])
    expect(seeds.flatMap((seed) => seed.cards)).toHaveLength(163)
    expect(new Set(seeds.map((seed) => seed.id)).size).toBe(15)
    expect(new Set(seeds.flatMap((seed) => seed.cards.map((card) => card.id))).size).toBe(163)

    for (const [index, seed] of seeds.entries()) {
      const order = index + 1
      const lesson = course.lessons.find((candidate) => candidate.order === order)
      const vocabulary = lesson?.steps.find((step) => step.type === 'VOCABULARY')
      const position = String(order).padStart(2, '0')

      expect(seed.id).toBe(`10000000-0000-4000-81${position}-000000000001`)
      expect(lesson?.deck.id).toBe(seed.id)
      expect(seed.cards.map((card) => card.id)).toEqual(
        Array.from({ length: seed.cards.length }, (_, cardIndex) => (
          `10000000-0000-4000-82${position}-${String(cardIndex + 1).padStart(12, '0')}`
        )),
      )
      expect(vocabulary?.type).toBe('VOCABULARY')
      expect(vocabulary && 'cardIds' in vocabulary ? vocabulary.cardIds : []).toEqual(seed.cards.map((card) => card.id))
      expect(seed.cards.every((card) => Object.values(card).every((value) => value.trim().length > 0))).toBe(true)
    }
  })

  it('loads the six stable cards from validated course content in lesson order', async () => {
    await expect(officialLessonOneDeckSeed()).resolves.toMatchObject({
      id: '10000000-0000-4000-8101-000000000001',
      cards: [
        { id: '10000000-0000-4000-8201-000000000001', hanzi: '你' },
        { id: '10000000-0000-4000-8201-000000000002', hanzi: '好' },
        { id: '10000000-0000-4000-8201-000000000003', hanzi: '您' },
        { id: '10000000-0000-4000-8201-000000000004', hanzi: '你们' },
        { id: '10000000-0000-4000-8201-000000000005', hanzi: '对不起' },
        { id: '10000000-0000-4000-8201-000000000006', hanzi: '没关系' },
      ],
    })
  })

  it('rejects a course deck whose order or Hanzi no longer matches Lesson 1', async () => {
    const seed = await officialLessonOneDeckSeed()
    expect(() => validateOfficialLessonOneDeck({
      ...seed,
      cards: [{ ...seed.cards[0], hanzi: '我' }, ...seed.cards.slice(1)],
    })).toThrow(/exact six cards/i)
  })
})
