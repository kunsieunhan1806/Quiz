import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'

const registerPayload = {
  email: 'learner@example.com',
  password: 'correct horse battery staple',
  displayName: 'Hanzi Learner',
}
const jwtAccessSecret = 'test-secret-that-is-at-least-thirty-two-characters-long'

describe('user authorization API', () => {
  const apps: Awaited<ReturnType<typeof buildApp>>[] = []

  beforeEach(async () => {
    await resetDatabase(prisma)
  })

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()))
    await prisma.$disconnect()
  })

  async function app() {
    const instance = await buildApp({ logger: false, jwtAccessSecret })
    apps.push(instance)
    return instance
  }

  async function registeredAccessToken(instance: Awaited<ReturnType<typeof buildApp>>) {
    const response = await instance.inject({
      method: 'POST', url: '/api/v1/auth/register', payload: registerPayload,
    })
    return response.json().accessToken as string
  }

  it('requires a valid bearer token to read the current user', async () => {
    const response = await (await app()).inject({ method: 'GET', url: '/api/v1/users/me' })

    expect(response.statusCode).toBe(401)
    expect(response.json().error).toMatchObject({ code: 'AUTH_REQUIRED' })
  })

  it('returns the authenticated user without password or session fields', async () => {
    const instance = await app()
    const accessToken = await registeredAccessToken(instance)
    const response = await instance.inject({
      method: 'GET',
      url: '/api/v1/users/me',
      headers: { authorization: `Bearer ${accessToken}` },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      email: 'learner@example.com', displayName: 'Hanzi Learner', timezone: 'Asia/Bangkok',
    })
    expect(JSON.stringify(response.json())).not.toMatch(/password|token|session/i)
  })

  it('updates the display name and a valid IANA timezone for the authenticated user', async () => {
    const instance = await app()
    const accessToken = await registeredAccessToken(instance)
    const response = await instance.inject({
      method: 'PATCH',
      url: '/api/v1/users/me',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { displayName: 'Updated Learner', timezone: 'America/Los_Angeles' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      displayName: 'Updated Learner', timezone: 'America/Los_Angeles',
    })
  })

  it('rejects an invalid IANA timezone with the common validation envelope', async () => {
    const instance = await app()
    const accessToken = await registeredAccessToken(instance)
    const response = await instance.inject({
      method: 'PATCH',
      url: '/api/v1/users/me',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { timezone: 'Mars/Olympus_Mons' },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(response.json().error.requestId).toEqual(expect.any(String))
  })

  it('rejects a display name that becomes invalid after normalization', async () => {
    const instance = await app()
    const accessToken = await registeredAccessToken(instance)
    const response = await instance.inject({
      method: 'PATCH',
      url: '/api/v1/users/me',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { displayName: '  ' },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('rejects undeclared profile fields through the shared exact contract', async () => {
    const instance = await app()
    const accessToken = await registeredAccessToken(instance)
    const response = await instance.inject({
      method: 'PATCH',
      url: '/api/v1/users/me',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { timezone: 'Asia/Bangkok', hskLevel: 'HSK1' },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: null,
    })
  })

  it('treats a deleted authenticated user as unauthenticated when updating the profile', async () => {
    const instance = await app()
    const accessToken = await registeredAccessToken(instance)
    await prisma.user.delete({ where: { email: registerPayload.email } })
    const response = await instance.inject({
      method: 'PATCH',
      url: '/api/v1/users/me',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { displayName: 'Still Learner' },
    })

    expect(response.statusCode).toBe(401)
    expect(response.json().error).toMatchObject({ code: 'AUTH_REQUIRED' })
  })
})
