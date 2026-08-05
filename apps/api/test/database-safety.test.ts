import { describe, expect, it } from 'vitest'
import { assertSafeTestDatabaseUrl } from './database.js'

describe('integration database safety', () => {
  it('refuses a missing test URL before any destructive operation', () => {
    expect(() => assertSafeTestDatabaseUrl(undefined, 'postgresql://postgres:postgres@localhost:5432/hanzi')).toThrow(/TEST_DATABASE_URL/)
  })

  it('refuses the application database and non-test database names', () => {
    expect(() => assertSafeTestDatabaseUrl('postgresql://postgres:postgres@localhost:5432/hanzi', 'postgresql://postgres:postgres@localhost:5432/hanzi')).toThrow(/differ/i)
    expect(() => assertSafeTestDatabaseUrl('postgresql://test-user:secret@localhost:5432/hanzi_test', 'postgresql://app-user:secret@localhost:5432/hanzi_test')).toThrow(/differ/i)
    expect(() => assertSafeTestDatabaseUrl('postgresql://postgres:postgres@localhost:5433/hanzi', 'postgresql://postgres:postgres@localhost:5432/hanzi')).toThrow(/test-designated/i)
  })

  it('permits an explicitly different test-designated database', () => {
    expect(() => assertSafeTestDatabaseUrl('postgresql://postgres:postgres@localhost:5433/hanzi_test', 'postgresql://postgres:postgres@localhost:5432/hanzi')).not.toThrow()
  })
})
