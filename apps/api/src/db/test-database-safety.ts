export function assertSafeTestDatabaseUrl(testDatabaseUrl: string | undefined, databaseUrl: string | undefined): void {
  if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required before integration database writes')
  if (!databaseUrl) throw new Error('DATABASE_URL is required to prove TEST_DATABASE_URL is different')
  const test = effectiveDatabaseTarget(testDatabaseUrl, 'TEST_DATABASE_URL')
  const application = effectiveDatabaseTarget(databaseUrl, 'DATABASE_URL')
  if (`${test.host}:${test.port}/${test.database}` === `${application.host}:${application.port}/${application.database}`) throw new Error('TEST_DATABASE_URL must differ from DATABASE_URL')
  if (!/(^test([_-]|$)|([_-])test([_-]|$)|([_-])test$)/i.test(test.database)) {
    throw new Error('TEST_DATABASE_URL must use a test-designated database name')
  }
}

export function effectiveDatabaseTarget(value: string, label = 'PostgreSQL URL'): { host: string; port: number; database: string } {
  let parameters: { host: string; port: string | number; database: string }
  try {
    const url = new URL(value)
    for (const key of ['host', 'port']) if (url.searchParams.getAll(key).length > 1) throw new Error('ambiguous')
    parameters = (new Client({ connectionString: value }) as unknown as { connectionParameters: typeof parameters }).connectionParameters
  } catch { throw new Error(`${label} must be a valid PostgreSQL URL`) }
  const port = Number(parameters.port)
  if (!parameters.host || !parameters.database || !Number.isSafeInteger(port) || port < 1 || port > 65535 || parameters.host.includes(',') || parameters.host.includes(' ')) throw new Error(`${label} has an unsupported or ambiguous PostgreSQL target`)
  return { host: normalizeHost(parameters.host), port, database: parameters.database }
}

function normalizeHost(value: string): string {
  const host = value.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
  return ['localhost', '127.0.0.1', '::1'].includes(host) ? 'loopback' : host
}
import { Client } from 'pg'
