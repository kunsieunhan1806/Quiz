export function assertSafeTestDatabaseUrl(testDatabaseUrl: string | undefined, databaseUrl: string | undefined): void {
  if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required before integration database writes')
  if (!databaseUrl) throw new Error('DATABASE_URL is required to prove TEST_DATABASE_URL is different')
  const test = parsePostgresUrl(testDatabaseUrl, 'TEST_DATABASE_URL')
  const application = parsePostgresUrl(databaseUrl, 'DATABASE_URL')
  if (test.target === application.target) throw new Error('TEST_DATABASE_URL must differ from DATABASE_URL')
  if (!/(^test([_-]|$)|([_-])test([_-]|$)|([_-])test$)/i.test(test.database)) {
    throw new Error('TEST_DATABASE_URL must use a test-designated database name')
  }
}

function parsePostgresUrl(value: string, label: string): { target: string; database: string } {
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`${label} must be a valid PostgreSQL URL`) }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.pathname || url.pathname === '/') throw new Error(`${label} must be a PostgreSQL database URL`)
  const database = decodeURIComponent(url.pathname.slice(1))
  return { target: `${url.protocol}//${url.host}${url.pathname}`, database }
}
