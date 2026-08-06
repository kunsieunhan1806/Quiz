export interface Clock {
  now(): Date
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date()
  }
}

export type SevenDayWindow = {
  dates: string[]
  boundaries: Date[]
}

export type StreakInput = {
  currentStreak: number
  lastStudyDate: Date | null
  now: Date
  timeZone: string
}

export function localDateAt(instant: Date, timeZone: string): string {
  const parts = zonedParts(instant, timeZone)
  return formatLocalDate(parts.year, parts.month, parts.day)
}

export function localDateStartUtc(localDate: string, timeZone: string): Date {
  const target = parseLocalDate(localDate)
  const targetEpoch = Date.UTC(target.year, target.month - 1, target.day)
  const radius = 48 * 60 * 60 * 1_000
  const sampleStep = 6 * 60 * 60 * 1_000
  const samples: number[] = []
  const offsets = new Set<number>()
  for (let instant = targetEpoch - radius; instant <= targetEpoch + radius; instant += sampleStep) {
    samples.push(instant)
    offsets.add(zonedOffsetMilliseconds(instant, timeZone))
  }

  const candidates = [...offsets].map((offset) => targetEpoch - offset)
  const exactMidnights = candidates.filter((instant) => {
    const parts = zonedParts(new Date(instant), timeZone)
    return parts.year === target.year && parts.month === target.month && parts.day === target.day
      && parts.hour === 0 && parts.minute === 0 && parts.second === 0
  })
  if (exactMidnights.length) return new Date(Math.min(...exactMidnights))

  const points = [...new Set([
    targetEpoch - radius,
    ...samples,
    ...candidates,
    targetEpoch + radius,
  ])].sort((left, right) => left - right)
  const targetOrdinal = calendarOrdinal(localDate)
  for (let index = 0; index < points.length - 1; index += 1) {
    const leftOrdinal = localOrdinalAt(points[index], timeZone)
    const rightOrdinal = localOrdinalAt(points[index + 1], timeZone)
    if (leftOrdinal >= targetOrdinal || rightOrdinal < targetOrdinal) continue
    const first = firstInstantAtOrAfterLocalOrdinal(
      points[index], points[index + 1], targetOrdinal, timeZone,
    )
    if (localDateAt(new Date(first), timeZone) === localDate) return new Date(first)
  }
  throw new RangeError(`Local date does not exist in ${timeZone}: ${localDate}`)
}

export function buildSevenDayWindow(asOf: Date, timeZone: string): SevenDayWindow {
  const today = localDateAt(asOf, timeZone)
  const dates = Array.from({ length: 7 }, (_, index) => shiftLocalDate(today, index - 6))
  const sentinel = shiftLocalDate(today, 1)
  return {
    dates,
    boundaries: [...dates, sentinel].map((date) => localDateStartUtc(date, timeZone)),
  }
}

export function calculateStreakUpdate(input: StreakInput): number {
  if (!input.lastStudyDate) return 1
  const difference = calendarOrdinal(localDateAt(input.now, input.timeZone))
    - calendarOrdinal(localDateAt(input.lastStudyDate, input.timeZone))
  if (difference === 0) return input.currentStreak
  if (difference === 1) return input.currentStreak + 1
  return 1
}

export function effectiveCurrentStreak(input: StreakInput): number {
  if (!input.lastStudyDate) return 0
  const difference = calendarOrdinal(localDateAt(input.now, input.timeZone))
    - calendarOrdinal(localDateAt(input.lastStudyDate, input.timeZone))
  return difference === 0 || difference === 1 ? input.currentStreak : 0
}

export function shiftLocalDate(localDate: string, days: number): string {
  const value = parseLocalDate(localDate)
  const shifted = new Date(Date.UTC(value.year, value.month - 1, value.day + days))
  return formatLocalDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate())
}

function calendarOrdinal(localDate: string): number {
  const value = parseLocalDate(localDate)
  return Math.floor(Date.UTC(value.year, value.month - 1, value.day) / 86_400_000)
}

function zonedOffsetMilliseconds(instant: number, timeZone: string): number {
  const parts = zonedParts(new Date(instant), timeZone)
  const representedEpoch = Date.UTC(
    parts.year, parts.month - 1, parts.day,
    parts.hour, parts.minute, parts.second,
  )
  return representedEpoch - instant
}

function localOrdinalAt(instant: number, timeZone: string): number {
  return calendarOrdinal(localDateAt(new Date(instant), timeZone))
}

function firstInstantAtOrAfterLocalOrdinal(
  lower: number,
  upper: number,
  targetOrdinal: number,
  timeZone: string,
): number {
  let before = lower
  let atOrAfter = upper
  while (atOrAfter - before > 1) {
    const middle = before + Math.floor((atOrAfter - before) / 2)
    if (localOrdinalAt(middle, timeZone) >= targetOrdinal) atOrAfter = middle
    else before = middle
  }
  return atOrAfter
}

type ZonedParts = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function zonedParts(instant: Date, timeZone: string): ZonedParts {
  if (Number.isNaN(instant.getTime())) throw new RangeError('Invalid instant')
  const output: Partial<ZonedParts> = {}
  for (const part of formatter(timeZone).formatToParts(instant)) {
    if (part.type === 'literal') continue
    if (part.type in output || !['year', 'month', 'day', 'hour', 'minute', 'second'].includes(part.type)) continue
    output[part.type as keyof ZonedParts] = Number(part.value)
  }
  if (Object.values(output).length !== 6 || Object.values(output).some((value) => !Number.isInteger(value))) {
    throw new RangeError(`Could not derive local calendar fields for ${timeZone}`)
  }
  return output as ZonedParts
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  const existing = formatters.get(timeZone)
  if (existing) return existing
  const created = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  formatters.set(timeZone, created)
  return created
}

function parseLocalDate(value: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new RangeError(`Invalid local date: ${value}`)
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) {
    throw new RangeError(`Invalid local date: ${value}`)
  }
  return { year, month, day }
}

function formatLocalDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
