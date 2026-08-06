import { afterEach, describe, expect, it } from 'vitest'
import { scheduleReview, type ReviewScheduleInput } from './srs.js'

const now = new Date('2026-08-05T10:00:00.000Z')
const fresh = { intervalDays: 0, easeFactor: 2.5, repetitions: 0, lapses: 0 }
const originalTimezone = process.env.TZ

describe('scheduleReview', () => {
  afterEach(() => {
    if (originalTimezone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimezone
  })

  it.each([
    ['AGAIN', 0, 2.3, 0, 1, '2026-08-05T10:10:00.000Z'],
    ['HARD', 1, 2.35, 0, 0, '2026-08-06T10:00:00.000Z'],
    ['GOOD', 1, 2.5, 1, 0, '2026-08-06T10:00:00.000Z'],
    ['EASY', 3, 2.65, 1, 0, '2026-08-08T10:00:00.000Z'],
  ] as const)('%s schedules a fresh card', (rating, intervalDays, easeFactor, repetitions, lapses, dueAt) => {
    expect(scheduleReview({ current: fresh, rating, now })).toEqual({
      intervalDays,
      easeFactor,
      repetitions,
      lapses,
      dueAt: new Date(dueAt),
    })
  })

  it.each([
    [
      'GOOD',
      { intervalDays: 1, easeFactor: 2.5, repetitions: 1, lapses: 2 },
      { intervalDays: 3, easeFactor: 2.5, repetitions: 2, lapses: 2, dueAt: new Date('2026-08-08T10:00:00.000Z') },
    ],
    [
      'EASY',
      { intervalDays: 3, easeFactor: 2.65, repetitions: 1, lapses: 2 },
      { intervalDays: 7, easeFactor: 2.8, repetitions: 2, lapses: 2, dueAt: new Date('2026-08-12T10:00:00.000Z') },
    ],
  ] as const)('%s uses its fixed second-review interval', (rating, current, expected) => {
    expect(scheduleReview({ current, rating, now })).toEqual(expected)
  })

  it.each([
    [
      'HARD',
      { intervalDays: 11, easeFactor: 2.5, repetitions: 4, lapses: 2 },
      { intervalDays: 14, easeFactor: 2.35, repetitions: 4, lapses: 2, dueAt: new Date('2026-08-19T10:00:00.000Z') },
    ],
    [
      'GOOD',
      { intervalDays: 11, easeFactor: 2.51, repetitions: 4, lapses: 2 },
      { intervalDays: 28, easeFactor: 2.51, repetitions: 5, lapses: 2, dueAt: new Date('2026-09-02T10:00:00.000Z') },
    ],
    [
      'EASY',
      { intervalDays: 11, easeFactor: 2.5, repetitions: 4, lapses: 2 },
      { intervalDays: 36, easeFactor: 2.65, repetitions: 5, lapses: 2, dueAt: new Date('2026-09-10T10:00:00.000Z') },
    ],
  ] as const)('%s rounds a mature interval upward', (rating, current, expected) => {
    expect(scheduleReview({ current, rating, now })).toEqual(expected)
  })

  it.each([
    [
      'AGAIN',
      { intervalDays: 20, easeFactor: 1.31, repetitions: 6, lapses: 7 },
      { intervalDays: 0, easeFactor: 1.3, repetitions: 0, lapses: 8, dueAt: new Date('2026-08-05T10:10:00.000Z') },
    ],
    [
      'HARD',
      { intervalDays: 20, easeFactor: 1.3, repetitions: 6, lapses: 7 },
      { intervalDays: 24, easeFactor: 1.3, repetitions: 6, lapses: 7, dueAt: new Date('2026-08-29T10:00:00.000Z') },
    ],
    [
      'EASY',
      { intervalDays: 20, easeFactor: 2.79, repetitions: 6, lapses: 7 },
      { intervalDays: 73, easeFactor: 2.8, repetitions: 7, lapses: 7, dueAt: new Date('2026-10-17T10:00:00.000Z') },
    ],
  ] as const)('%s clamps ease to the approved range', (rating, current, expected) => {
    expect(scheduleReview({ current, rating, now })).toEqual(expected)
  })

  it('does not modify the current state or explicit clock instant', () => {
    const current = Object.freeze({ intervalDays: 8, easeFactor: 2.4, repetitions: 3, lapses: 1 })
    const explicitNow = new Date(now)
    const beforeNow = explicitNow.getTime()

    const result = scheduleReview({ current, rating: 'GOOD', now: explicitNow })

    expect(current).toEqual({ intervalDays: 8, easeFactor: 2.4, repetitions: 3, lapses: 1 })
    expect(explicitNow.getTime()).toBe(beforeNow)
    expect(result.dueAt).not.toBe(explicitNow)
  })

  it('returns the same elapsed-UTC schedule in different process timezones', () => {
    const input: ReviewScheduleInput = {
      current: { intervalDays: 11, easeFactor: 2.51, repetitions: 4, lapses: 2 },
      rating: 'GOOD',
      now: new Date('2026-03-07T12:00:00.000Z'),
    }

    process.env.TZ = 'America/New_York'
    const newYorkHour = input.now.getHours()
    const newYork = scheduleReview(input)
    process.env.TZ = 'Asia/Bangkok'
    const bangkokHour = input.now.getHours()
    const bangkok = scheduleReview(input)

    expect(newYorkHour).not.toBe(bangkokHour)
    expect(newYork).toEqual(bangkok)
    expect(newYork.dueAt.toISOString()).toBe('2026-04-04T12:00:00.000Z')
  })
})
