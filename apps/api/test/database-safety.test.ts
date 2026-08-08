import { describe, expect, it } from 'vitest'
import { Client } from 'pg'
import { assertSafeTestDatabaseUrl, resetDatabase } from './database.js'
import { effectiveDatabaseTarget } from '../src/db/test-database-safety.js'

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
      'postgresql://test:secret@127.1/hanzi_test',
      'postgresql://test:secret@2130706433/hanzi_test',
      'postgresql://test:secret@localhost/%68anzi_test',
      'postgresql://test:secret@ignored:9999/hanzi_test?host=localhost&port=5432&dbname=ignored',
    ]) expect(() => assertSafeTestDatabaseUrl(test, app)).toThrow(/differ/i)
  })

  it('normalizes installed-pg IPv6 loopback and IPv4-mapped targets', () => {
    const application = 'postgresql://app:secret@[::1]:5432/hanzi_test'
    const cases = [
      ['postgresql://test:secret@ignored:9999/hanzi_test?host=::1&port=5432', '::1'],
      ['postgresql://test:secret@[::1]:5432/hanzi_test', '[::1]'],
      ['postgresql://test:secret@[::ffff:127.0.0.1]:5432/hanzi_test', '[::ffff:7f00:1]'],
      ['postgresql://test:secret@[::ffff:7f00:1]:5432/hanzi_test', '[::ffff:7f00:1]'],
    ] as const

    for (const [value, pgHost] of cases) {
      expect(new Client({ connectionString: value }).connectionParameters.host).toBe(pgHost)
      expect(effectiveDatabaseTarget(value).host).toBe('loopback')
      expect(() => assertSafeTestDatabaseUrl(value, application)).toThrow(/differ/i)
    }
  })

  it('canonicalizes equivalent non-loopback IPv6 without conflating distinct targets', () => {
    const compressed = 'postgresql://app:secret@[2001:db8::1]:5432/hanzi_test'
    const expanded = 'postgresql://test:secret@[2001:0db8:0:0:0:0:0:1]:5432/hanzi_test'
    const distinct = 'postgresql://test:secret@[2001:db8::2]:5432/hanzi_test'

    expect(new Client({ connectionString: expanded }).connectionParameters.host).toBe('[2001:db8::1]')
    expect(effectiveDatabaseTarget(expanded).host).toBe('2001:db8::1')
    expect(() => assertSafeTestDatabaseUrl(expanded, compressed)).toThrow(/differ/i)
    expect(() => assertSafeTestDatabaseUrl(distinct, compressed)).not.toThrow()
  })

  it('rejects scoped and malformed effective hosts', () => {
    for (const value of [
      'postgresql://localhost/hanzi_test?host=fe80::1%25eth0',
      'postgresql://localhost/hanzi_test?host=%5B::1',
      'postgresql://localhost/hanzi_test?host=%5Blocalhost%5D',
      'postgresql://localhost/hanzi_test?host=2001:::1',
    ]) expect(() => effectiveDatabaseTarget(value)).toThrow(/PostgreSQL|unsupported|noncanonical/i)
  })

  it('uses the installed pg Client parsing contract, including reserved paths and ignored dbname', () => {
    for (const value of ['postgres://u:p@localhost/%5Ftest', 'postgresql://u:p@localhost/a%2Fb', 'postgresql://u:p@ignored:9999/hanzi_test?host=localhost&port=5432&dbname=ignored']) {
      const parsed = new Client({ connectionString: value }).connectionParameters
      expect(effectiveDatabaseTarget(value)).toMatchObject({ host: ['localhost', '127.0.0.1', '::1'].includes(parsed.host) ? 'loopback' : parsed.host, port: Number(parsed.port), database: parsed.database })
    }
  })

  it('rejects malformed, multi-host, and ambiguous effective targets', () => {
    for (const value of ['postgresql://localhost/test_db?host=one&host=two', 'postgresql://localhost/test_db?port=abc', 'postgresql://localhost/test_db?host=a,b']) {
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
