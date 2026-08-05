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
  const host = effectiveScalar(url, 'host') ?? url.hostname
  const port = effectivePort(effectiveScalar(url, 'port') ?? (url.port || '5432'), label)
  const database = effectiveScalar(url, 'dbname') ?? decodeURIComponent(url.pathname.slice(1))
  if (url.searchParams.has('database') || !host || !database || database.includes('/') || host.includes(',') || host.includes(' ')) throw new Error(`${label} has an unsupported or ambiguous PostgreSQL target`)
  return { target: `${normalizeHost(host)}:${port}/${database}`, database }
}

function effectiveScalar(url: URL, name: string): string | undefined {
  const values = url.searchParams.getAll(name)
  if (values.length > 1 || values.some((value) => !value)) throw new Error(`PostgreSQL URL has ambiguous ${name}`)
  return values[0]
}

function effectivePort(value: string, label: string): number {
  if (!/^\d+$/.test(value)) throw new Error(`${label} has an invalid PostgreSQL port`)
  const port = Number(value)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error(`${label} has an invalid PostgreSQL port`)
  return port
}

function normalizeHost(value: string): string {
  const host = value.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
  return ['localhost', '127.0.0.1', '::1'].includes(host) ? 'loopback' : host
}
