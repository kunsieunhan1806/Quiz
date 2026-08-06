import { execFileSync } from 'node:child_process'

export type ComposeProcess = {
  Service: string
  State: string
  Health: string
  ExitCode: number
}

type ComposeExec = (
  command: string,
  args: readonly string[],
  options: { cwd: string; encoding: 'utf8'; stdio: readonly ['ignore', 'pipe', 'pipe'] },
) => string

type InspectionRetryOptions = {
  attempts?: number
  delayMs?: number
  wait?: (milliseconds: number) => void
}

const composePsArgs = [
  'compose',
  '--project-name', 'hanzi-e2e',
  '--file', 'compose.test.yaml',
  'ps', '--all', '--format', 'json',
] as const

const defaultExec: ComposeExec = (command, args, options) => execFileSync(
  command,
  [...args],
  { ...options, stdio: [...options.stdio] },
)

const sleepBuffer = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
const defaultWait = (milliseconds: number): void => {
  Atomics.wait(sleepBuffer, 0, 0, milliseconds)
}

export function parseComposePs(output: string): ComposeProcess[] {
  const trimmed = output.trim()
  if (!trimmed) parseFailure()

  let values: unknown[]
  try {
    const parsed = JSON.parse(trimmed) as unknown
    values = Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    try {
      values = trimmed.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as unknown)
    } catch {
      parseFailure()
    }
  }

  try {
    return values.map(toComposeProcess)
  } catch {
    parseFailure()
  }
}

export function assertRequiredStackHealthy(processes: readonly ComposeProcess[]): void {
  const byService = new Map(processes.map((process) => [process.Service, process]))
  for (const service of ['db', 'api', 'web'] as const) {
    const process = byService.get(service)
    if (!process) healthFailure(service, 'missing', 'missing')
    const state = normalized(process.State)
    const health = healthLabel(process.Health)
    if (state !== 'running' || health !== 'healthy') healthFailure(service, state, health)
  }

  const migrate = byService.get('migrate')
  if (!migrate) healthFailure('migrate', 'missing', 'missing')
  const migrateState = normalized(migrate.State)
  const migrateHealth = healthLabel(migrate.Health)
  if (migrateState !== 'exited' || migrate.ExitCode !== 0) {
    throw new Error(
      `E2E Compose health check failed: service=migrate state=${migrateState} health=${migrateHealth} exitCode=${migrate.ExitCode}`,
    )
  }
}

export function inspectE2EStack(
  run: ComposeExec = defaultExec,
  cwd = process.cwd(),
  retry: InspectionRetryOptions = {},
): void {
  const attempts = retry.attempts ?? 21
  const delayMs = retry.delayMs ?? 500
  const wait = retry.wait ?? defaultWait
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error('E2E health inspection attempts must be a positive integer')
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error('E2E health inspection delay must be nonnegative')

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let output: string
    try {
      output = run('docker', composePsArgs, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      throw new Error('Could not inspect E2E Compose service status')
    }

    try {
      assertRequiredStackHealthy(parseComposePs(output))
      console.log('E2E pre-teardown inspection passed: project=hanzi-e2e file=compose.test.yaml db/api/web=running+healthy migrate=exited(0)')
      return
    } catch (cause) {
      if (!(cause instanceof StackHealthError) || !cause.retryable || attempt === attempts) throw cause
      wait(delayMs)
    }
  }
}

class StackHealthError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message)
    this.name = 'StackHealthError'
  }
}

function toComposeProcess(value: unknown): ComposeProcess {
  if (!value || Array.isArray(value) || typeof value !== 'object') parseFailure()
  const record = value as Record<string, unknown>
  if (typeof record.Service !== 'string' || typeof record.State !== 'string') parseFailure()
  const health = record.Health === undefined || record.Health === null ? '' : record.Health
  const exitCode = typeof record.ExitCode === 'string' && /^-?\d+$/.test(record.ExitCode)
    ? Number(record.ExitCode)
    : record.ExitCode
  if (typeof health !== 'string' || !Number.isInteger(exitCode)) parseFailure()
  return { Service: record.Service, State: record.State, Health: health, ExitCode: exitCode as number }
}

function normalized(value: string): string {
  return value.trim().toLowerCase() || 'none'
}

function healthLabel(value: string): string {
  return normalized(value)
}

function healthFailure(service: string, state: string, health: string): never {
  throw new StackHealthError(
    `E2E Compose health check failed: service=${service} state=${state} health=${health}`,
    state === 'running' && health === 'starting',
  )
}

function parseFailure(): never {
  throw new Error('Could not parse E2E Compose service status')
}
