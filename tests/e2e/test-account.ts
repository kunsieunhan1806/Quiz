import { spawnSync } from 'node:child_process'

export type E2ETestAccount = Readonly<{
  id: string
  email: string
  password: string
  displayName: string
}>

export type DockerCommandResult = Readonly<{
  status: number | null
  stdout: string
  stderr: string
  error?: Error
}>

export type DockerCommand = (args: readonly string[], input?: string) => DockerCommandResult

const accounts = Object.freeze([
  Object.freeze({
    id: '73000000-0000-4000-8000-000000000001',
    email: 'exam-account-a@hanzi.e2e',
    password: 'Hanzi-e2e-exam-account-password-2026',
    displayName: 'Exam account A',
  }),
  Object.freeze({
    id: '73000000-0000-4000-8000-000000000002',
    email: 'exam-account-b@hanzi.e2e',
    password: 'Hanzi-e2e-exam-account-password-2026',
    displayName: 'Exam account B',
  }),
] satisfies E2ETestAccount[])

const liveLoginLimit = 5
const ciAttempts = 2
const otherSuiteLogins = 1

export function assertE2ELoginRetryBudget(realLoginsPerExamRun: number): number {
  if (!Number.isSafeInteger(realLoginsPerExamRun) || realLoginsPerExamRun < 0) {
    throw new Error('E2E login retry budget received an invalid login count')
  }
  const worstCaseLogins = realLoginsPerExamRun * ciAttempts + otherSuiteLogins
  if (worstCaseLogins > liveLoginLimit) {
    throw new Error('E2E login retry budget exceeds the live authentication limit')
  }
  return worstCaseLogins
}

const projectLabel = 'com.docker.compose.project=hanzi-e2e'
const serviceLabel = 'com.docker.compose.service=api'
const inspectFormat = '{{.Id}}|{{.State.Status}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}'

// This fixture is deliberately executed only inside the exact isolated E2E API
// container. The database is internal-only and its volume is removed by stack.ts.
const seedScript = `
import argon2 from 'argon2'
import { prisma } from './apps/api/dist/db/prisma.js'

const fixtures = ${JSON.stringify(accounts)}
const ids = fixtures.map((fixture) => fixture.id)
const emails = fixtures.map((fixture) => fixture.email)

try {
  const passwordHash = await argon2.hash(fixtures[0].password, { type: argon2.argon2id })
  await prisma.$transaction(async (transaction) => {
    const existing = await transaction.user.findMany({
      where: { OR: [{ id: { in: ids } }, { email: { in: emails } }] },
      select: { id: true, email: true },
    })
    for (const user of existing) {
      if (!fixtures.some((fixture) => fixture.id === user.id && fixture.email === user.email)) {
        throw new Error('E2E account fixture identity collision')
      }
    }
    await transaction.user.deleteMany({ where: { id: { in: ids } } })
    for (const fixture of fixtures) {
      await transaction.user.upsert({
        where: { id: fixture.id },
        update: {
          email: fixture.email,
          passwordHash,
          displayName: fixture.displayName,
          timezone: 'Asia/Bangkok',
        },
        create: {
          id: fixture.id,
          email: fixture.email,
          passwordHash,
          displayName: fixture.displayName,
          timezone: 'Asia/Bangkok',
        },
      })
    }
  })
} finally {
  await prisma.$disconnect()
}
`

function systemDocker(args: readonly string[], input?: string): DockerCommandResult {
  const result = spawnSync('docker', [...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 60_000,
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error ? { error: result.error } : {}),
  }
}

function successful(result: DockerCommandResult, operation: string): string {
  if (result.error || result.status !== 0) {
    throw new Error(`Isolated E2E account ${operation} failed`)
  }
  return result.stdout
}

export function resolveExactE2EApiContainer(docker: DockerCommand): string {
  const listed = successful(docker([
    'container', 'ls', '--quiet', '--no-trunc',
    '--filter', `label=${projectLabel}`,
    '--filter', `label=${serviceLabel}`,
  ]), 'container lookup')
  const ids = listed.split(/\r?\n/u).map((entry) => entry.trim()).filter(Boolean)
  if (ids.length !== 1 || !/^[0-9a-f]{64}$/u.test(ids[0]!)) {
    throw new Error('Isolated E2E account container lookup was not unique')
  }

  const id = ids[0]!
  const inspected = successful(docker([
    'container', 'inspect', '--format', inspectFormat, id,
  ]), 'container inspection').trim().split('|')
  if (
    inspected.length !== 4
    || inspected[0] !== id
    || inspected[1] !== 'running'
    || inspected[2] !== 'hanzi-e2e'
    || inspected[3] !== 'api'
  ) {
    throw new Error('Isolated E2E account container identity was invalid')
  }
  return id
}

export function provisionExamTestAccounts(docker: DockerCommand = systemDocker): readonly [E2ETestAccount, E2ETestAccount] {
  const id = resolveExactE2EApiContainer(docker)
  const seeded = docker(['container', 'exec', '-i', id, 'node', '--input-type=module'], seedScript)
  successful(seeded, 'fixture setup')
  if (seeded.stdout.trim()) throw new Error('Isolated E2E account fixture emitted unexpected output')
  return accounts
}
