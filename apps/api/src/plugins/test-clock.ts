import { AsyncLocalStorage } from 'node:async_hooks'
import { timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { AppError } from '../errors.js'
import { SystemClock, type Clock } from '../modules/study/clock.js'

const nowHeader = 'x-hanzi-test-now'
const secretHeader = 'x-hanzi-test-clock-secret'

export function registerTestClock(
  app: FastifyInstance,
  options: {
    nodeEnv: string
    secret?: string
    enabled?: boolean
    fallback?: Clock
  },
): Clock {
  const enabled = options.enabled ?? false
  if (enabled && options.nodeEnv === 'test' && (!options.secret || options.secret.length < 32)) {
    throw new Error('STUDY_TEST_CLOCK_SECRET must be at least 32 characters long')
  }

  const fallback = options.fallback ?? new SystemClock()
  const requestInstant = new AsyncLocalStorage<Date | null>()
  const clock: Clock = {
    now(): Date {
      const scoped = requestInstant.getStore()
      return scoped ? new Date(scoped.getTime()) : fallback.now()
    },
  }

  app.addHook('onRequest', (request, _reply, done) => {
    const suppliedNow = request.headers[nowHeader]
    const suppliedSecret = request.headers[secretHeader]
    const hasClockHeader = suppliedNow !== undefined || suppliedSecret !== undefined

    if (!hasClockHeader) {
      requestInstant.run(null, done)
      return
    }
    if (options.nodeEnv !== 'test') {
      done(new AppError(403, 'TEST_CLOCK_FORBIDDEN', 'Test clock headers are forbidden'))
      return
    }
    if (!enabled || !secretMatches(suppliedSecret, options.secret)) {
      done(new AppError(403, 'TEST_CLOCK_UNAUTHORIZED', 'Test clock authorization failed'))
      return
    }
    const instant = parseUtcInstant(suppliedNow)
    if (!instant) {
      done(new AppError(400, 'VALIDATION_FAILED', 'Request validation failed'))
      return
    }
    requestInstant.run(instant, done)
  })

  return clock
}

function secretMatches(candidate: FastifyRequest['headers'][string], expected: string | undefined): boolean {
  if (typeof candidate !== 'string' || !expected) return false
  const candidateBytes = Buffer.from(candidate)
  const expectedBytes = Buffer.from(expected)
  return candidateBytes.length === expectedBytes.length && timingSafeEqual(candidateBytes, expectedBytes)
}

function parseUtcInstant(value: FastifyRequest['headers'][string]): Date | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,3}))?Z$/.exec(value)
  if (!match) return null
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number)
  const millisecond = Number((match[7] ?? '').padEnd(3, '0'))
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null

  const instant = new Date(0)
  instant.setUTCFullYear(year, month - 1, day)
  instant.setUTCHours(hour, minute, second, millisecond)
  if (
    instant.getUTCFullYear() !== year
    || instant.getUTCMonth() !== month - 1
    || instant.getUTCDate() !== day
    || instant.getUTCHours() !== hour
    || instant.getUTCMinutes() !== minute
    || instant.getUTCSeconds() !== second
    || instant.getUTCMilliseconds() !== millisecond
  ) return null
  return instant
}
