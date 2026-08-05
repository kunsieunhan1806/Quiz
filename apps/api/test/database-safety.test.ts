import { describe, expect, it } from 'vitest'
import { assertSafeTestDatabaseUrl, resetDatabase } from './database.js'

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

  it('compares effective pg targets despite URI spelling differences', () => {
    const app = 'postgres://app:secret@LOCALHOST./hanzi_test'
    for (const test of [
      'postgresql://test:secret@localhost:5432/hanzi_test',
      'postgresql://test:secret@127.0.0.1/hanzi_test',
      'postgresql://test:secret@localhost/%68anzi_test',
      'postgresql://test:secret@ignored:9999/ignored?host=localhost&port=5432&dbname=hanzi_test',
    ]) expect(() => assertSafeTestDatabaseUrl(test, app)).toThrow(/differ/i)
  })

  it('rejects malformed, multi-host, and ambiguous effective targets', () => {
    for (const value of ['postgresql://localhost/test_db?host=one&host=two', 'postgresql://localhost/test_db?port=abc', 'postgresql://localhost/test_db?dbname=a&database=b', 'postgresql://localhost/test_db?host=a,b']) {
      expect(() => assertSafeTestDatabaseUrl(value, 'postgresql://localhost/app')).toThrow()
    }
  })

  it('runs the guard before calling a destructive client method', async () => {
    let calls = 0
    const client = { $executeRawUnsafe: async () => { calls++ } }
    await expect(resetDatabase(client as never, { TEST_DATABASE_URL: 'postgresql://localhost/app', DATABASE_URL: 'postgresql://localhost/app' })).rejects.toThrow(/differ/i)
    expect(calls).toBe(0)
  })
})
