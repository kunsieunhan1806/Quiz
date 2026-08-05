import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'

const registerPayload = {
  email: 'Learner@Example.COM',
  password: 'correct horse battery staple',
  displayName: 'Hanzi Learner',
}
const jwtAccessSecret = 'test-secret-that-is-at-least-thirty-two-characters-long'

function cookieValue(setCookie: string): string {
  return setCookie.split(';', 1)[0].split('=', 2)[1]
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

  async function app(logger = false) {
    const instance = await buildApp({ logger, jwtAccessSecret })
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
    expect(response.json().error).toMatchObject({ code: 'VALIDATION_FAILED' })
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
    await expect(prisma.refreshSession.count({ where: { revokedAt: null } })).resolves.toBe(1)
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
})
