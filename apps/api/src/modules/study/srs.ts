export type ReviewRating = 'AGAIN' | 'HARD' | 'GOOD' | 'EASY'

export type ReviewStateValue = {
  intervalDays: number
  easeFactor: number
  repetitions: number
  lapses: number
}

export type ReviewScheduleInput = {
  current: ReviewStateValue
  rating: ReviewRating
  now: Date
}

export type ReviewScheduleResult = ReviewStateValue & { dueAt: Date }

const clampEase = (value: number) => Math.min(2.8, Math.max(1.3, value))
const addDays = (instant: Date, days: number) => new Date(instant.getTime() + days * 86_400_000)

export function scheduleReview(input: ReviewScheduleInput): ReviewScheduleResult {
  const { current, rating, now } = input

  if (rating === 'AGAIN') {
    return {
      intervalDays: 0,
      easeFactor: clampEase(current.easeFactor - 0.2),
      repetitions: 0,
      lapses: current.lapses + 1,
      dueAt: new Date(now.getTime() + 600_000),
    }
  }

  if (rating === 'HARD') {
    const intervalDays = Math.max(1, Math.ceil(current.intervalDays * 1.2))
    return {
      intervalDays,
      easeFactor: clampEase(current.easeFactor - 0.15),
      repetitions: current.repetitions,
      lapses: current.lapses,
      dueAt: addDays(now, intervalDays),
    }
  }

  if (rating === 'GOOD') {
    const intervalDays = current.repetitions === 0
      ? 1
      : current.repetitions === 1
        ? 3
        : Math.ceil(current.intervalDays * current.easeFactor)
    return {
      intervalDays,
      easeFactor: clampEase(current.easeFactor),
      repetitions: current.repetitions + 1,
      lapses: current.lapses,
      dueAt: addDays(now, intervalDays),
    }
  }

  const easeFactor = clampEase(current.easeFactor + 0.15)
  const intervalDays = current.repetitions === 0
    ? 3
    : current.repetitions === 1
      ? 7
      : Math.ceil(current.intervalDays * current.easeFactor * 1.3)
  return {
    intervalDays,
    easeFactor,
    repetitions: current.repetitions + 1,
    lapses: current.lapses,
    dueAt: addDays(now, intervalDays),
  }
}
