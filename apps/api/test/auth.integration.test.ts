import argon2 from 'argon2'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'
import { seedDatabase } from '../../../prisma/seed.js'

const registerPayload = {
  email: 'Learner@Example.COM',
  password: 'correct horse battery staple',
  displayName: 'Hanzi Learner',
}
const jwtAccessSecret = 'test-secret-that-is-at-least-thirty-two-characters-long'

function cookieValue(setCookie: string): string {
  return setCookie.split(';', 1)[0].split('=', 2)[1]
}

function accessTokenClaims(accessToken: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8'))
}

const publicUserKeys = ['displayName', 'email', 'id', 'timezone'] as const

function assertPrivateAuthPayload(raw: string, capturedPasswordHash: string): void {
  if (raw.includes('"passwordHash"')) throw new Error('Raw auth response exposed a passwordHash key')
  if (raw.includes(capturedPasswordHash)) throw new Error('Raw auth response exposed a password hash value')
  let value: unknown
  try { value = JSON.parse(raw) as unknown } catch { throw new Error('Auth response returned invalid JSON') }
  if (containsKey(value, 'passwordHash')) throw new Error('Parsed auth response exposed a passwordHash key')
  if (containsValue(value, capturedPasswordHash)) throw new Error('Parsed auth response exposed a password hash value')
  if (!isRecord(value) || !isRecord(value.user)) throw new Error('Auth response returned an invalid shape')
  expect(Object.keys(value).sort()).toEqual(['accessToken', 'user'])
  expect(Object.keys(value.user).sort()).toEqual(publicUserKeys)
}

function containsKey(value: unknown, target: string): boolean {
  if (Array.isArray(value)) return value.some((entry) => containsKey(entry, target))
  if (!isRecord(value)) return false
  return Object.entries(value).some(([key, entry]) => key === target || containsKey(entry, target))
}

function containsValue(value: unknown, target: string): boolean {
  if (value === target) return true
  if (Array.isArray(value)) return value.some((entry) => containsValue(entry, target))
  if (!isRecord(value)) return false
  return Object.values(value).some((entry) => containsValue(entry, target))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

describe('authentication API', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []

  beforeEach(async () => {
    await resetDatabase(prisma)
  })

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()))
    await prisma.$disconnect()
  })

  async function app(logger = false, nodeEnv = 'test') {
    const instance = await buildApp({ logger, jwtAccessSecret, nodeEnv })
    apps.push(instance)
    return instance
  }

  it('registers lowercase email and returns only public user data in a protected refresh cookie', async () => {
    const response = await (await app()).inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: registerPayload,
    })

    expect(response.statusCode).toBe(201)
    expect(response.json()).toMatchObject({
      accessToken: expect.any(String),
      user: {
        email: 'learner@example.com',
        displayName: 'Hanzi Learner',
        timezone: 'Asia/Bangkok',
      },
    })
    expect(response.json()).not.toHaveProperty('passwordHash')
    expect(response.headers['set-cookie']).toMatch(/hanzi_refresh=/)
    expect(response.headers['set-cookie']).toMatch(/HttpOnly/)
    expect(response.headers['set-cookie']).toMatch(/SameSite=Lax/)
    expect(response.headers['set-cookie']).toMatch(/Path=\/api\/v1\/auth/)
  })

  it('returns exact public users without stored password material for every session response', async () => {
    const instance = await app()
    const registered = await instance.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: registerPayload,
    })
    const stored = await prisma.user.findUniqueOrThrow({
      where: { email: 'learner@example.com' },
      select: { passwordHash: true },
    })
    const loggedIn = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: registerPayload.email, password: registerPayload.password },
    })
    const refreshed = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: `hanzi_refresh=${cookieValue(registered.headers['set-cookie'] as string)}` },
    })

    expect([registered.statusCode, loggedIn.statusCode, refreshed.statusCode]).toEqual([201, 200, 200])
    for (const response of [registered, loggedIn, refreshed]) {
      assertPrivateAuthPayload(response.body, stored.passwordHash)
    }
  })

  it('rolls back the user when initial refresh-session creation fails', async () => {
    const instance = await app()
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION reject_initial_refresh_session() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'injected session create failure'; END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_initial_refresh_session
      BEFORE INSERT ON "RefreshSession"
      FOR EACH ROW EXECUTE FUNCTION reject_initial_refresh_session();
    `)
    let response
    try {
      response = await instance.inject({ method: 'POST', url: '/api/v1/auth/register', payload: registerPayload })
    } finally {
      await prisma.$executeRawUnsafe(`
        DROP TRIGGER IF EXISTS reject_initial_refresh_session ON "RefreshSession";
        DROP FUNCTION IF EXISTS reject_initial_refresh_session();
      `)
    }

    expect(response.statusCode).toBe(500)
    expect(response.json().error).toMatchObject({ code: 'INTERNAL_ERROR' })
    await expect(prisma.user.count({ where: { email: 'learner@example.com' } })).resolves.toBe(0)
    await expect(prisma.refreshSession.count()).resolves.toBe(0)
  })

  it('returns uniform invalid credentials for the official seed account', async () => {
    await seedDatabase(prisma)
    const response = await (await app()).inject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { email: 'seed@hanzi.local', password: 'not-the-inaccessible-seed-password' },
    })

    expect(response.statusCode).toBe(401)
    expect(response.json().error).toMatchObject({ code: 'INVALID_CREDENTIALS' })
  })

  it('rejects a duplicate email with a conflict envelope', async () => {
    const instance = await app()
    await instance.inject({ method: 'POST', url: '/api/v1/auth/register', payload: registerPayload })
    const response = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { ...registerPayload, email: 'LEARNER@example.com' },
    })

    expect(response.statusCode).toBe(409)
    expect(response.json().error).toMatchObject({ code: 'EMAIL_TAKEN' })
    expect(response.json().error.requestId).toEqual(expect.any(String))
  })

  it('rejects a display name that becomes invalid after normalization', async () => {
    const response = await (await app()).inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { ...registerPayload, displayName: '  ' },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({ code: 'VALIDATION_FAILED', details: [{ field: 'displayName' }] })
  })

  it('returns safe field identifiers for schema validation failures', async () => {
    const response = await (await app()).inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { ...registerPayload, password: 'short' },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({ code: 'VALIDATION_FAILED', details: [{ field: 'password' }] })
    expect(JSON.stringify(response.json().error.details)).not.toContain('limit')
    expect(JSON.stringify(response.json().error.details)).not.toContain('short')
  })

  it('rejects a wrong password without disclosing credentials', async () => {
    const instance = await app()
    await instance.inject({ method: 'POST', url: '/api/v1/auth/register', payload: registerPayload })
    const response = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: registerPayload.email, password: 'not the registered password' },
    })

    expect(response.statusCode).toBe(401)
    expect(response.json().error).toMatchObject({ code: 'INVALID_CREDENTIALS' })
    expect(JSON.stringify(response.json())).not.toContain('passwordHash')
  })

  it('performs Argon2 verification for known and unknown login identities', async () => {
    const instance = await app()
    const verify = vi.spyOn(argon2, 'verify')
    await instance.inject({ method: 'POST', url: '/api/v1/auth/register', payload: registerPayload })

    const known = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: registerPayload.email, password: 'not the registered password' },
    })
    const unknown = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'absent@example.com', password: 'not the registered password' },
    })

    expect([known.statusCode, unknown.statusCode]).toEqual([401, 401])
    expect(verify).toHaveBeenCalledTimes(2)
    verify.mockRestore()
  })

  it('issues principal-only access JWTs with a 15-minute lifetime for register, login, and refresh', async () => {
    const instance = await app()
    const registered = await instance.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: registerPayload,
    })
    const loggedIn = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: registerPayload.email, password: registerPayload.password },
    })
    const refreshed = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: `hanzi_refresh=${cookieValue(registered.headers['set-cookie'] as string)}` },
    })

    for (const response of [registered, loggedIn, refreshed]) {
      expect(response.statusCode).toBeLessThan(300)
      const claims = accessTokenClaims(response.json().accessToken)
      expect(Object.keys(claims).filter((key) => !['iat', 'exp'].includes(key)).sort()).toEqual(['email', 'id'])
      expect(claims).toMatchObject({ id: expect.any(String), email: 'learner@example.com' })
      expect((claims.exp as number) - (claims.iat as number)).toBe(15 * 60)
    }
  })

  it('sets Secure on refresh cookies only in production', async () => {
    const production = await app(false, 'production')
    const response = await production.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: registerPayload,
    })

    expect(response.statusCode).toBe(201)
    expect(response.headers['set-cookie']).toMatch(/Secure/)
  })

  it('redacts credentials from actual Fastify logger output', async () => {
    const writes: string[] = []
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk) => {
      writes.push(String(chunk))
      return true
    }) as typeof process.stdout.write)
    const instance = await app(true)

    instance.log.info({
      credentials: {
        authorization: 'Bearer access-secret',
        cookie: 'hanzi_refresh=refresh-secret',
        password: 'password-secret',
        token: 'body-token-secret',
      },
    }, 'redaction regression')

    expect(writes.join('')).not.toContain('access-secret')
    expect(writes.join('')).not.toContain('refresh-secret')
    expect(writes.join('')).not.toContain('password-secret')
    expect(writes.join('')).not.toContain('body-token-secret')
    expect(writes.join('')).toContain('[REDACTED]')
    write.mockRestore()
  })

  it('rotates refresh sessions and rejects reuse of the previous refresh cookie', async () => {
    const instance = await app()
    const registered = await instance.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: registerPayload,
    })
    const oldCookie = cookieValue(registered.headers['set-cookie'] as string)
    const refreshed = await instance.inject({
      method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie: `hanzi_refresh=${oldCookie}` },
    })

    expect(refreshed.statusCode).toBe(200)
    const replacementCookie = cookieValue(refreshed.headers['set-cookie'] as string)
    expect(replacementCookie).not.toBe(oldCookie)

    const reused = await instance.inject({
      method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie: `hanzi_refresh=${oldCookie}` },
    })
    expect(reused.statusCode).toBe(401)
    expect(reused.json().error).toMatchObject({ code: 'REFRESH_REUSED' })
    await expect(prisma.refreshSession.count({ where: { revokedAt: null } })).resolves.toBe(0)
  })

  it('contains an attacker-first refresh replay by revoking its active successor', async () => {
    const instance = await app()
    const registered = await instance.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: registerPayload,
    })
    const stolenCookie = cookieValue(registered.headers['set-cookie'] as string)
    const attacker = await instance.inject({
      method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie: `hanzi_refresh=${stolenCookie}` },
    })
    const successorCookie = cookieValue(attacker.headers['set-cookie'] as string)
    const replay = await instance.inject({
      method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie: `hanzi_refresh=${stolenCookie}` },
    })
    const successor = await instance.inject({
      method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie: `hanzi_refresh=${successorCookie}` },
    })

    expect(attacker.statusCode).toBe(200)
    expect(replay.statusCode).toBe(401)
    expect(successor.statusCode).toBe(401)
    await expect(prisma.refreshSession.count({ where: { revokedAt: null } })).resolves.toBe(0)
  })

  it('contains concurrent refresh rotation by revoking the resulting session family', async () => {
    const instance = await app()
    const registered = await instance.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: registerPayload,
    })
    const oldCookie = cookieValue(registered.headers['set-cookie'] as string)
    const results = await Promise.all([
      instance.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie: `hanzi_refresh=${oldCookie}` } }),
      instance.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie: `hanzi_refresh=${oldCookie}` } }),
    ])

    expect(results.map((response) => response.statusCode).sort()).toEqual([200, 401])
    await expect(prisma.refreshSession.count({ where: { revokedAt: null } })).resolves.toBe(0)
  })

  it('revokes a refresh session and clears the cookie on logout', async () => {
    const instance = await app()
    const registered = await instance.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: registerPayload,
    })
    const refreshCookie = cookieValue(registered.headers['set-cookie'] as string)
    const response = await instance.inject({
      method: 'POST', url: '/api/v1/auth/logout', headers: { cookie: `hanzi_refresh=${refreshCookie}` },
    })

    expect(response.statusCode).toBe(204)
    expect(response.headers['set-cookie']).toMatch(/hanzi_refresh=;/)
    expect(response.headers['set-cookie']).toMatch(/Max-Age=0/)
    const rejected = await instance.inject({
      method: 'POST', url: '/api/v1/auth/refresh', headers: { cookie: `hanzi_refresh=${refreshCookie}` },
    })
    expect(rejected.statusCode).toBe(401)
  })

  it('rate limits the sixth failed login attempt', async () => {
    const instance = await app()
    await instance.inject({ method: 'POST', url: '/api/v1/auth/register', payload: registerPayload })
    const requests = Array.from({ length: 5 }, () => instance.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: registerPayload.email, password: 'not the registered password' },
    }))
    const responses = await Promise.all(requests)
    expect(responses.map((response) => response.statusCode)).toEqual([401, 401, 401, 401, 401])

    const limited = await instance.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: registerPayload.email, password: 'not the registered password' },
    })
    expect(limited.statusCode).toBe(429)
    expect(limited.json().error).toMatchObject({ code: 'RATE_LIMITED' })
  })

  it('uses the nearest forwarded client for login buckets and ignores a spoofed extra hop', async () => {
    const instance = await app()
    const payload = { email: 'absent@example.com', password: 'not the registered password' }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await instance.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-forwarded-for': '198.51.100.10' }, payload })).statusCode).toBe(401)
    }
    const spoofed = await instance.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-forwarded-for': '203.0.113.250, 198.51.100.10' }, payload })
    const separate = await instance.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-forwarded-for': '198.51.100.11' }, payload })

    expect(spoofed.statusCode).toBe(429)
    expect(separate.statusCode).toBe(401)
  })

  it('rate limits register and refresh per proxied client without sharing their buckets', async () => {
    const instance = await app()
    const client = { 'x-forwarded-for': '198.51.100.20' }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const registered = await instance.inject({ method: 'POST', url: '/api/v1/auth/register', headers: client, payload: { ...registerPayload, email: `learner-${attempt}@example.com` } })
      expect(registered.statusCode).toBe(201)
    }
    expect((await instance.inject({ method: 'POST', url: '/api/v1/auth/register', headers: client, payload: { ...registerPayload, email: 'limited@example.com' } })).statusCode).toBe(429)
    expect((await instance.inject({ method: 'POST', url: '/api/v1/auth/register', headers: { 'x-forwarded-for': '198.51.100.21' }, payload: { ...registerPayload, email: 'separate@example.com' } })).statusCode).toBe(201)

    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await instance.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: client })).statusCode).toBe(401)
    }
    expect((await instance.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: client })).statusCode).toBe(429)
  })
})
