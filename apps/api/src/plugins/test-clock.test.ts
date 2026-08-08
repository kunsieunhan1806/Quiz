import Fastify, { type FastifyInstance } from 'fastify'
import { readFileSync, readdirSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { buildApp } from '../app.js'
import { loadEnv } from '../config/env.js'
import { registerErrorHandler } from '../errors.js'
import type { Clock } from '../modules/study/clock.js'
import { registerTestClock } from './test-clock.js'

const unitTestClockSecret = 'unit-test-clock-secret-distinct-from-jwt-2026'
const jwtAccessSecret = 'unit-test-jwt-secret-distinct-from-clock-2026'
const fallbackInstant = '2031-02-03T04:05:06.007Z'
const repositoryRoot = fileURLToPath(new URL('../../../..', import.meta.url))
const apps: FastifyInstance[] = []

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

function fixedClock(instant = fallbackInstant): Clock {
  return { now: () => new Date(instant) }
}

function clockApp(input: {
  nodeEnv?: string
  secret?: string
  enabled?: boolean
  logger?: Parameters<typeof Fastify>[0]['logger']
} = {}): { app: FastifyInstance; clock: Clock } {
  const app = Fastify({ logger: input.logger ?? false, genReqId: () => crypto.randomUUID() })
  apps.push(app)
  registerErrorHandler(app)
  const clock = registerTestClock(app, {
    nodeEnv: input.nodeEnv ?? 'test',
    secret: input.secret ?? unitTestClockSecret,
    enabled: input.enabled ?? true,
    fallback: fixedClock(),
  })
  app.get('/now/:delay', async (request) => {
    const first = clock.now().toISOString()
    const delay = Number((request.params as { delay: string }).delay)
    await new Promise((resolveDelay) => setTimeout(resolveDelay, delay))
    return { first, second: clock.now().toISOString() }
  })
  app.post('/now', async () => ({ now: clock.now().toISOString() }))
  return { app, clock }
}

function clockHeaders(now: string, secret = unitTestClockSecret): Record<string, string> {
  return {
    'x-hanzi-test-now': now,
    'x-hanzi-test-clock-secret': secret,
  }
}

describe('header-only request clock', () => {
  it('keeps parallel request instants isolated across asynchronous work and delegates headerless calls', async () => {
    const { app, clock } = clockApp()
    const firstInstant = '2026-08-05T10:00:00.000Z'
    const secondInstant = '2028-11-12T13:14:15.016Z'

    const [first, second, headerless] = await Promise.all([
      app.inject({ method: 'GET', url: '/now/25', headers: clockHeaders(firstInstant) }),
      app.inject({ method: 'GET', url: '/now/1', headers: clockHeaders(secondInstant) }),
      app.inject({ method: 'GET', url: '/now/10' }),
    ])

    expect(first.statusCode).toBe(200)
    expect(first.json()).toEqual({ first: firstInstant, second: firstInstant })
    expect(second.statusCode).toBe(200)
    expect(second.json()).toEqual({ first: secondInstant, second: secondInstant })
    expect(headerless.statusCode).toBe(200)
    expect(headerless.json()).toEqual({ first: fallbackInstant, second: fallbackInstant })
    expect(clock.now().toISOString()).toBe(fallbackInstant)
  })

  it.each([
    ['a missing secret', undefined],
    ['a wrong secret', 'wrong-test-clock-secret-that-is-still-long-enough'],
  ])('rejects a test-time header carrying %s without invoking the route', async (_label, secret) => {
    const { app } = clockApp()
    const response = await app.inject({
      method: 'GET',
      url: '/now/0',
      headers: {
        'x-hanzi-test-now': '2026-08-05T10:00:00.000Z',
        ...(secret ? { 'x-hanzi-test-clock-secret': secret } : {}),
      },
    })

    expect(response.statusCode).toBe(403)
    expect(response.json().error).toMatchObject({
      code: 'TEST_CLOCK_UNAUTHORIZED',
      details: null,
      requestId: expect.any(String),
    })
  })

  it.each([
    'not-an-instant',
    '2026-02-30T10:00:00.000Z',
    '2026-08-05T10:00:00.000+00:00',
    '2026-08-05 10:00:00Z',
  ])('rejects malformed or non-UTC test instant %s', async (now) => {
    const { app } = clockApp()
    const response = await app.inject({ method: 'GET', url: '/now/0', headers: clockHeaders(now) })

    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: null,
      requestId: expect.any(String),
    })
  })

  it.each([
    { 'x-hanzi-test-now': '2026-08-05T10:00:00.000Z' },
    { 'x-hanzi-test-clock-secret': unitTestClockSecret },
    clockHeaders('2026-08-05T10:00:00.000Z'),
  ])('rejects either clock header outside test mode and leaves the fallback unchanged', async (headers) => {
    const { app, clock } = clockApp({ nodeEnv: 'production', enabled: false })
    const response = await app.inject({ method: 'GET', url: '/now/0', headers })

    expect(response.statusCode).toBe(403)
    expect(response.json().error).toMatchObject({ code: 'TEST_CLOCK_FORBIDDEN', details: null })
    expect(clock.now().toISOString()).toBe(fallbackInstant)
    const ordinary = await app.inject({ method: 'GET', url: '/now/0' })
    expect(ordinary.json()).toEqual({ first: fallbackInstant, second: fallbackInstant })
  })

  it('ignores query/body time input and does not install a mutation or debug endpoint', async () => {
    const { app } = clockApp()
    const query = await app.inject({
      method: 'GET',
      url: '/now/0?x-hanzi-test-now=2026-08-05T10%3A00%3A00.000Z',
    })
    const body = await app.inject({
      method: 'POST',
      url: '/now',
      payload: { now: '2026-08-05T10:00:00.000Z' },
    })
    const debug = await app.inject({ method: 'POST', url: '/api/v1/test-clock' })

    expect(query.json()).toEqual({ first: fallbackInstant, second: fallbackInstant })
    expect(body.json()).toEqual({ now: fallbackInstant })
    expect(debug.statusCode).toBe(404)
    expect(debug.json().error).toMatchObject({ code: 'ROUTE_NOT_FOUND' })
  })
})

describe('test-clock startup and secret boundary', () => {
  it.each([undefined, '', 'too-short'])('fails startup when an enabled test clock has invalid secret %s', (secret) => {
    const app = Fastify({ logger: false })
    apps.push(app)

    expect(() => registerTestClock(app, {
      nodeEnv: 'test',
      enabled: true,
      secret,
      fallback: fixedClock(),
    })).toThrow('STUDY_TEST_CLOCK_SECRET must be at least 32 characters long')
  })

  it('loads a distinct test-only secret and rejects reuse of the JWT access secret', () => {
    const base = {
      DATABASE_URL: 'postgresql://localhost/hanzi',
      TEST_DATABASE_URL: 'postgresql://localhost/hanzi_test',
      JWT_ACCESS_SECRET: jwtAccessSecret,
      NODE_ENV: 'test',
    }

    expect(loadEnv({ ...base, STUDY_TEST_CLOCK_SECRET: unitTestClockSecret })).toMatchObject({
      jwtAccessSecret,
      studyTestClockSecret: unitTestClockSecret,
      nodeEnv: 'test',
    })
    expect(() => loadEnv({ ...base, STUDY_TEST_CLOCK_SECRET: jwtAccessSecret }))
      .toThrow('STUDY_TEST_CLOCK_SECRET must differ from JWT_ACCESS_SECRET')
    expect(() => loadEnv(base)).toThrow('STUDY_TEST_CLOCK_SECRET must be at least 32 characters long')
  })

  it('registers the adapter before application routes and fails closed through buildApp', async () => {
    const app = await buildApp({
      logger: false,
      database: { $queryRaw: async () => [{ ok: 1 }] },
      nodeEnv: 'test',
      studyTestClockSecret: unitTestClockSecret,
      clock: fixedClock(),
    })
    apps.push(app)

    const valid = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: clockHeaders('2026-08-05T10:00:00.000Z'),
    })
    const rejected = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: clockHeaders('2026-08-05T10:00:00.000Z', 'wrong-secret'),
    })

    expect(valid.statusCode).toBe(200)
    expect(rejected.statusCode).toBe(403)
    expect(rejected.json().error).toMatchObject({ code: 'TEST_CLOCK_UNAUTHORIZED' })
  })

  it('redacts the test-clock secret from actual Fastify logger output', async () => {
    const messages: string[] = []
    const app = await buildApp({
      logger: { stream: { write: (message: string) => { messages.push(message) } } },
      database: { $queryRaw: async () => [{ ok: 1 }] },
      nodeEnv: 'test',
      studyTestClockSecret: unitTestClockSecret,
      clock: fixedClock(),
    })
    apps.push(app)

    app.log.info({ requestHeaders: { 'x-hanzi-test-clock-secret': unitTestClockSecret } }, 'clock redaction')

    const output = messages.join('')
    expect(output).not.toContain(unitTestClockSecret)
    expect(output).toContain('[REDACTED]')
  })

  it('keeps the E2E secret out of web sources and all outbound clock headers inside the helper', () => {
    const composePath = resolve(repositoryRoot, 'compose.test.yaml')
    const compose = readFileSync(composePath, 'utf8')
    const e2eSecret = /^\s*STUDY_TEST_CLOCK_SECRET:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(compose)?.[1]
    const composeJwt = /^\s*JWT_ACCESS_SECRET:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(compose)?.[1]
    expect(e2eSecret).toEqual(expect.any(String))
    expect(e2eSecret!.length).toBeGreaterThanOrEqual(32)
    expect(e2eSecret).not.toBe(composeJwt)

    const webSources = readTree(resolve(repositoryRoot, 'apps/web/src'))
    expect(webSources.map((entry) => entry.text).join('\n')).not.toMatch(
      /STUDY_TEST_CLOCK_SECRET|x-hanzi-test-now|x-hanzi-test-clock-secret/,
    )

    const e2eSources = readTree(resolve(repositoryRoot, 'tests/e2e'))
    const outboundHeaderReferences = e2eSources
      .filter((entry) => /x-hanzi-test-now|x-hanzi-test-clock-secret/.test(entry.text))
      .map((entry) => entry.path)
    expect(outboundHeaderReferences).toEqual(['tests/e2e/test-clock.ts'])

    const e2eSecretLocations = [
      { path: 'compose.test.yaml', text: compose },
      ...e2eSources,
      ...readTree(resolve(repositoryRoot, 'apps')),
      ...readTree(resolve(repositoryRoot, 'packages')),
    ].filter((entry) => entry.text.includes(e2eSecret!)).map((entry) => entry.path).sort()
    expect(e2eSecretLocations).toEqual(['compose.test.yaml', 'tests/e2e/test-clock.ts'])
  })
})

function readTree(root: string): Array<{ path: string; text: string }> {
  const output: Array<{ path: string; text: string }> = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'dist' || entry.name === 'node_modules' || entry.name === 'generated') continue
      const path = resolve(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (/\.(?:ts|tsx|vue|js|json|ya?ml)$/.test(entry.name)) {
        output.push({ path: relative(repositoryRoot, path).replaceAll('\\', '/'), text: readFileSync(path, 'utf8') })
      }
    }
  }
  visit(root)
  return output.sort((left, right) => left.path.localeCompare(right.path))
}
