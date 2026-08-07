import { describe, expect, it } from 'vitest'
import { officialLessonOneDeckSeed, validateOfficialLessonOneDeck } from './hsk1-course.js'

describe('official Lesson 1 deck seed', () => {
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
