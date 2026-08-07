import argon2 from 'argon2'
import { describe, expect, it, vi } from 'vitest'
import { AuthRepository } from './auth.repository.js'
import { AuthService } from './auth.service.js'

const publicUserKeys = ['displayName', 'email', 'id', 'timezone'] as const

function assertPrivateAuthResult(value: unknown, capturedPasswordHash: string): void {
  if (containsKey(value, 'passwordHash')) throw new Error('Auth service result exposed a passwordHash key')
  if (containsValue(value, capturedPasswordHash)) throw new Error('Auth service result exposed a password hash value')
  if (!isRecord(value) || !isRecord(value.user)) throw new Error('Auth service returned an invalid result shape')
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

describe('AuthService public user projection', () => {
  it('removes stored credentials from register, login, and refresh results', async () => {
    const password = 'correct horse battery staple'
    const passwordHash = await argon2.hash(password)
    const storedUser = {
      id: '75000000-0000-4000-8000-000000000001',
      email: 'learner@example.com',
      displayName: 'Hanzi Learner',
      timezone: 'Asia/Bangkok',
      passwordHash,
    }
    const repository = {
      createUserWithRefreshSession: vi.fn().mockResolvedValue(storedUser),
      findUserByEmail: vi.fn().mockResolvedValue(storedUser),
      createRefreshSession: vi.fn().mockResolvedValue(undefined),
      rotateRefreshSession: vi.fn().mockResolvedValue(storedUser),
    } as unknown as AuthRepository
    const service = new AuthService(repository, () => 'signed-access-token')

    const results = [
      await service.register({ email: storedUser.email, password, displayName: storedUser.displayName }),
      await service.login({ email: storedUser.email, password }),
      await service.refresh('refresh-token'),
    ]

    for (const result of results) assertPrivateAuthResult(result, passwordHash)
  })
})
