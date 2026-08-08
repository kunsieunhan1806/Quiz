import { describe, expect, it, vi } from 'vitest'
import {
  SystemClock,
  buildSevenDayWindow,
  calculateStreakUpdate,
  effectiveCurrentStreak,
  localDateAt,
  localDateStartUtc,
} from './clock.js'

describe('SystemClock', () => {
  it('returns the current instant without sharing a mutable Date object', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-05T17:30:00.000Z'))
    try {
      const clock = new SystemClock()
      const first = clock.now()
      first.setUTCFullYear(2000)
      expect(clock.now().toISOString()).toBe('2026-08-05T17:30:00.000Z')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('IANA calendar boundaries', () => {
  it('uses Bangkok midnight rather than a UTC calendar boundary', () => {
    expect(localDateAt(new Date('2026-08-05T16:59:59.999Z'), 'Asia/Bangkok')).toBe('2026-08-05')
    expect(localDateAt(new Date('2026-08-05T17:00:00.000Z'), 'Asia/Bangkok')).toBe('2026-08-06')
    expect(localDateStartUtc('2026-08-06', 'Asia/Bangkok').toISOString()).toBe('2026-08-05T17:00:00.000Z')
  })

  it('builds a seven-date Los Angeles spring-forward window with a 23-hour interval', () => {
    const window = buildSevenDayWindow(new Date('2026-03-10T12:00:00.000Z'), 'America/Los_Angeles')
    expect(window.dates).toEqual([
      '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07',
      '2026-03-08', '2026-03-09', '2026-03-10',
    ])
    expect(window.boundaries.map((date) => date.toISOString())).toEqual([
      '2026-03-04T08:00:00.000Z', '2026-03-05T08:00:00.000Z',
      '2026-03-06T08:00:00.000Z', '2026-03-07T08:00:00.000Z',
      '2026-03-08T08:00:00.000Z', '2026-03-09T07:00:00.000Z',
      '2026-03-10T07:00:00.000Z', '2026-03-11T07:00:00.000Z',
    ])
    expect(window.boundaries[5].getTime() - window.boundaries[4].getTime()).toBe(23 * 60 * 60 * 1000)
  })

  it('builds a Los Angeles fall-back boundary with a 25-hour interval', () => {
    const window = buildSevenDayWindow(new Date('2026-11-03T12:00:00.000Z'), 'America/Los_Angeles')
    const index = window.dates.indexOf('2026-11-01')
    expect(window.boundaries[index].toISOString()).toBe('2026-11-01T07:00:00.000Z')
    expect(window.boundaries[index + 1].toISOString()).toBe('2026-11-02T08:00:00.000Z')
    expect(window.boundaries[index + 1].getTime() - window.boundaries[index].getTime()).toBe(25 * 60 * 60 * 1000)
  })

  it('uses the earliest representable instant when a valid local date skips midnight', () => {
    expect(localDateStartUtc('2026-09-06', 'America/Santiago').toISOString())
      .toBe('2026-09-06T04:00:00.000Z')
  })
})

describe('timezone-aware streaks', () => {
  it('increments yesterday, preserves today, and resets older or future local dates', () => {
    const now = new Date('2026-08-05T17:30:00.000Z') // 2026-08-06 in Bangkok
    expect(calculateStreakUpdate({ currentStreak: 4, lastStudyDate: new Date('2026-08-04T17:30:00.000Z'), now, timeZone: 'Asia/Bangkok' })).toBe(5)
    expect(calculateStreakUpdate({ currentStreak: 4, lastStudyDate: new Date('2026-08-05T17:10:00.000Z'), now, timeZone: 'Asia/Bangkok' })).toBe(4)
    expect(calculateStreakUpdate({ currentStreak: 4, lastStudyDate: new Date('2026-08-03T17:30:00.000Z'), now, timeZone: 'Asia/Bangkok' })).toBe(1)
    expect(calculateStreakUpdate({ currentStreak: 4, lastStudyDate: new Date('2026-08-06T17:30:00.000Z'), now, timeZone: 'Asia/Bangkok' })).toBe(1)
  })

  it('reinterprets the saved UTC instant when the user changes timezone', () => {
    const input = {
      currentStreak: 7,
      lastStudyDate: new Date('2026-08-05T16:30:00.000Z'),
      now: new Date('2026-08-05T17:30:00.000Z'),
    }
    expect(calculateStreakUpdate({ ...input, timeZone: 'Asia/Bangkok' })).toBe(8)
    expect(calculateStreakUpdate({ ...input, timeZone: 'America/Los_Angeles' })).toBe(7)
  })

  it('keeps an effective streak only for today or yesterday without mutation', () => {
    const now = new Date('2026-11-02T08:30:00.000Z')
    expect(effectiveCurrentStreak({ currentStreak: 6, lastStudyDate: new Date('2026-11-01T08:30:00.000Z'), now, timeZone: 'America/Los_Angeles' })).toBe(6)
    expect(effectiveCurrentStreak({ currentStreak: 6, lastStudyDate: new Date('2026-10-31T08:30:00.000Z'), now, timeZone: 'America/Los_Angeles' })).toBe(0)
    expect(effectiveCurrentStreak({ currentStreak: 6, lastStudyDate: null, now, timeZone: 'America/Los_Angeles' })).toBe(0)
  })
})
