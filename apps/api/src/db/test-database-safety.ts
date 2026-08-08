import ipaddr from 'ipaddr.js'
import { Client } from 'pg'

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
  const lower = value.toLowerCase().replace(/\.$/, '')
  const opens = lower.startsWith('['); const closes = lower.endsWith(']')
  if (opens !== closes || lower.includes('%')) throw new Error('PostgreSQL URL has a noncanonical host')
  let host = opens ? lower.slice(1, -1) : lower
  let address: ipaddr.IPv4 | ipaddr.IPv6 | undefined
  try { address = ipaddr.parse(host) } catch {
    if (opens || host.includes(':')) throw new Error('PostgreSQL URL has a noncanonical host')
    try { host = new URL(`http://${host}`).hostname } catch { throw new Error('PostgreSQL URL has a noncanonical host') }
    try { address = ipaddr.parse(host) } catch {}
  }
  if (opens && !(address instanceof ipaddr.IPv6)) throw new Error('PostgreSQL URL has a noncanonical host')
  if (!address) return host === 'localhost' || host.endsWith('.localhost') ? 'loopback' : host
  if (address instanceof ipaddr.IPv6 && address.isIPv4MappedAddress()) address = address.toIPv4Address()
  if (address.range() === 'loopback') return 'loopback'
  return address instanceof ipaddr.IPv6 ? address.toRFC5952String() : address.toString()
}
