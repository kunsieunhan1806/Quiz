import { describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadEnv } from '../src/config/env.js'

describe('GET /api/health', () => {
  it('returns a database-confirmed payload and request id', async () => {
    const app = await buildApp({
      logger: false,
      database: { $queryRaw: async () => [{ '?column?': 1 }] },
    })
    const response = await app.inject({ method: 'GET', url: '/api/health' })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: 'ok', database: 'ok' })
    expect(response.headers['x-request-id']).toBeTruthy()
    await app.close()
  })
})

describe('loadEnv', () => {
  const validEnv = {
    DATABASE_URL: 'postgresql://localhost/hanzi',
    TEST_DATABASE_URL: 'postgresql://localhost/hanzi_test',
    JWT_ACCESS_SECRET: 'unit-health-secret-with-at-least-32-characters',
  }

  it('rejects JWT access secrets shorter than 32 characters', () => {
    expect(() =>
      loadEnv({
        DATABASE_URL: 'postgresql://localhost/hanzi',
        TEST_DATABASE_URL: 'postgresql://localhost/hanzi_test',
        JWT_ACCESS_SECRET: 'too-short',
      }),
    ).toThrow('JWT_ACCESS_SECRET must be at least 32 characters long')
  })

  it.each([
    'local-development-secret-change-before-production',
    'replace-this-with-a-secret-of-at-least-32-characters',
    'GENERATE_A_RANDOM_SECRET_AND_REPLACE_THIS_VALUE',
  ])('rejects the known JWT placeholder %s', (jwtAccessSecret) => {
    expect(() => loadEnv({
      DATABASE_URL: 'postgresql://localhost/hanzi',
      TEST_DATABASE_URL: 'postgresql://localhost/hanzi_test',
      JWT_ACCESS_SECRET: jwtAccessSecret,
    })).toThrow('JWT_ACCESS_SECRET must be a securely generated value')
  })

  it.each(['production', 'development'])('keeps auth budgets at 5/10 by default in %s', (nodeEnv) => {
    expect(loadEnv({ ...validEnv, NODE_ENV: nodeEnv })).toMatchObject({
      authRegisterRateLimitMax: 5,
      authRefreshRateLimitMax: 10,
    })
  })

  it.each(['production', 'development'])('rejects auth budget overrides in %s', (nodeEnv) => {
    expect(() => loadEnv({ ...validEnv, NODE_ENV: nodeEnv, AUTH_REGISTER_RATE_LIMIT_MAX: '10' }))
      .toThrow('AUTH_REGISTER_RATE_LIMIT_MAX is only supported when NODE_ENV is test')
    expect(() => loadEnv({ ...validEnv, NODE_ENV: nodeEnv, AUTH_REFRESH_RATE_LIMIT_MAX: '20' }))
      .toThrow('AUTH_REFRESH_RATE_LIMIT_MAX is only supported when NODE_ENV is test')
  })

  it('accepts bounded auth budget overrides only in the isolated test environment', () => {
    expect(loadEnv({
      ...validEnv,
      NODE_ENV: 'test',
      STUDY_TEST_CLOCK_SECRET: 'unit-test-clock-secret-with-at-least-32-characters',
      AUTH_REGISTER_RATE_LIMIT_MAX: '10',
      AUTH_REFRESH_RATE_LIMIT_MAX: '20',
    })).toMatchObject({
      authRegisterRateLimitMax: 10,
      authRefreshRateLimitMax: 20,
    })
  })

  it.each(['0', '-1', '1.5', '101', 'many'])('rejects invalid auth rate-limit override %s', (value) => {
    const testEnv = { ...validEnv, NODE_ENV: 'test', STUDY_TEST_CLOCK_SECRET: 'unit-test-clock-secret-with-at-least-32-characters' }
    expect(() => loadEnv({ ...testEnv, AUTH_REGISTER_RATE_LIMIT_MAX: value }))
      .toThrow('AUTH_REGISTER_RATE_LIMIT_MAX must be an integer between 1 and 100')
    expect(() => loadEnv({ ...testEnv, AUTH_REFRESH_RATE_LIMIT_MAX: value }))
      .toThrow('AUTH_REFRESH_RATE_LIMIT_MAX must be an integer between 1 and 100')
  })
})
