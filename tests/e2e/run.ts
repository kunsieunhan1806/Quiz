import { spawn, spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { assertPlaywrightOutputSafe } from './output-safety.js'

export type ProcessOutcome = Readonly<{
  code: number | null
  signal: NodeJS.Signals | null
  error?: Error
}>

export type RunnerProcess = Readonly<{
  completion: Promise<ProcessOutcome>
  signal: (signal: NodeJS.Signals) => void
}>

export type SignalRegistrar = (signal: NodeJS.Signals, handler: () => void) => void

export type DockerCommandResult = Readonly<{
  status: number | null
  stdout: string
  stderr: string
  error?: Error
}>

export type DockerCommand = (args: readonly string[]) => DockerCommandResult

type HealthyWaitOptions = {
  attempts?: number
  delayMs?: number
  wait?: (milliseconds: number) => Promise<void>
}

type ManagedE2EOptions = {
  startStack: () => RunnerProcess
  waitHealthy: () => Promise<void>
  startPlaywright: () => RunnerProcess
  verifyOutput?: () => void
  registerSignal: SignalRegistrar
  reportFailure?: (message: string) => void
}

const projectFilter = 'label=com.docker.compose.project=hanzi-e2e'
const webFilter = 'label=com.docker.compose.service=web'

class SafeRunnerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SafeRunnerError'
  }
}

const systemDocker: DockerCommand = (args) => {
  const result = spawnSync('docker', [...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error ? { error: result.error } : {}),
  }
}

function output(result: DockerCommandResult, operation: string): string {
  if (result.error || result.status !== 0) throw new SafeRunnerError(`Could not ${operation} isolated E2E resources`)
  return result.stdout
}

function parseWebInspection(raw: string, expectedId: string): { state: string; health: string } {
  let value: unknown
  try { value = JSON.parse(raw) as unknown } catch {
    throw new SafeRunnerError('The isolated E2E web container identity was invalid')
  }
  if (!Array.isArray(value) || value.length !== 1 || !value[0] || typeof value[0] !== 'object') {
    throw new SafeRunnerError('The isolated E2E web container identity was invalid')
  }
  const inspected = value[0] as Record<string, unknown>
  const state = inspected.State
  const config = inspected.Config
  if (!state || typeof state !== 'object' || !config || typeof config !== 'object') {
    throw new SafeRunnerError('The isolated E2E web container identity was invalid')
  }
  const stateRecord = state as Record<string, unknown>
  const labels = (config as Record<string, unknown>).Labels
  if (
    inspected.Id !== expectedId
    || typeof stateRecord.Status !== 'string'
    || !labels
    || typeof labels !== 'object'
    || (labels as Record<string, unknown>)['com.docker.compose.project'] !== 'hanzi-e2e'
    || (labels as Record<string, unknown>)['com.docker.compose.service'] !== 'web'
  ) {
    throw new SafeRunnerError('The isolated E2E web container identity was invalid')
  }
  const healthValue = stateRecord.Health
  let health = 'none'
  if (healthValue !== undefined) {
    if (!healthValue || typeof healthValue !== 'object' || typeof (healthValue as Record<string, unknown>).Status !== 'string') {
      throw new SafeRunnerError('The isolated E2E web container identity was invalid')
    }
    health = (healthValue as Record<string, unknown>).Status as string
  }
  return { state: stateRecord.Status, health }
}

export function assertNoPreexistingE2EStack(docker: DockerCommand = systemDocker): void {
  const queries = [
    ['container', 'ls', '--all', '--quiet', '--no-trunc', '--filter', projectFilter],
    ['volume', 'ls', '--quiet', '--filter', projectFilter],
    ['network', 'ls', '--quiet', '--filter', projectFilter],
  ] as const
  for (const args of queries) {
    if (output(docker(args), 'inspect').trim()) {
      throw new SafeRunnerError('Refusing to reuse preexisting isolated resources for the E2E stack')
    }
  }
}

export async function waitForExactE2EWebHealthy(
  docker: DockerCommand = systemDocker,
  options: HealthyWaitOptions = {},
): Promise<string> {
  const attempts = options.attempts ?? 481
  const delayMs = options.delayMs ?? 500
  const wait = options.wait ?? ((milliseconds) => new Promise((resolveWait) => { setTimeout(resolveWait, milliseconds) }))
  if (!Number.isInteger(attempts) || attempts < 1) throw new SafeRunnerError('Isolated E2E web health attempts must be positive')
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new SafeRunnerError('Isolated E2E web health delay must be nonnegative')

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const listed = output(docker([
      'container', 'ls', '--all', '--quiet', '--no-trunc',
      '--filter', projectFilter,
      '--filter', webFilter,
    ]), 'locate')
    const ids = listed.split(/\r?\n/u).map((entry) => entry.trim()).filter(Boolean)
    if (ids.length > 1 || (ids.length === 1 && !/^[0-9a-f]{64}$/u.test(ids[0]!))) {
      throw new SafeRunnerError('The isolated E2E web container identity was not unique')
    }
    if (ids.length === 1) {
      const id = ids[0]!
      const { state, health } = parseWebInspection(
        output(docker(['container', 'inspect', id]), 'verify'),
        id,
      )
      if (state === 'running' && health === 'healthy') return id
      if (!(state === 'created' || (state === 'running' && (health === 'none' || health === 'starting')))) {
        throw new SafeRunnerError('The isolated E2E web container entered an invalid health state')
      }
    }
    if (attempt < attempts) await wait(delayMs)
  }
  throw new SafeRunnerError('The isolated E2E web container did not become healthy')
}

function exitCode(outcome: ProcessOutcome): number {
  if (outcome.code !== null) return outcome.code
  if (outcome.signal === 'SIGINT') return 130
  if (outcome.signal === 'SIGTERM') return 143
  return 1
}

function expectedStackStop(outcome: ProcessOutcome): boolean {
  return outcome.code === 0
    || outcome.code === 143
    || outcome.signal === 'SIGTERM'
}

export async function runManagedE2E(options: ManagedE2EOptions): Promise<number> {
  const stack = options.startStack()
  let playwright: RunnerProcess | null = null
  let firstExit = 0
  let interrupted: { signal: NodeJS.Signals; code: number } | null = null
  let stackStopRequested = false

  const stopStack = (signal: NodeJS.Signals): void => {
    if (stackStopRequested) return
    stackStopRequested = true
    stack.signal(signal)
  }
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    options.registerSignal(signal, () => {
      if (interrupted) return
      interrupted = { signal, code }
      playwright?.signal(signal)
      stopStack(signal)
    })
  }

  try {
    const startup = await Promise.race([
      options.waitHealthy().then(() => ({ kind: 'healthy' as const })),
      stack.completion.then((result) => ({ kind: 'exit' as const, result })),
    ])
    if (startup.kind === 'exit') {
      if (interrupted) firstExit = interrupted.code
      else if (exitCode(startup.result) === 0) {
        options.reportFailure?.('Isolated E2E stack exited before becoming healthy')
        firstExit = 1
      } else firstExit = exitCode(startup.result)
    }
    else if (interrupted) firstExit = interrupted.code
    else {
      playwright = options.startPlaywright()
      const result = await playwright.completion
      firstExit = interrupted?.code ?? exitCode(result)
      if (firstExit === 0 && options.verifyOutput) {
        try { options.verifyOutput() } catch {
          options.reportFailure?.('E2E output verification failed')
          firstExit = 1
        }
      }
    }
  } catch (cause) {
    options.reportFailure?.(cause instanceof SafeRunnerError ? cause.message : 'E2E orchestration failed')
    firstExit = interrupted?.code ?? 1
  } finally {
    stopStack(interrupted?.signal ?? 'SIGTERM')
    const stackResult = await stack.completion
    if (firstExit === 0 && !expectedStackStop(stackResult)) firstExit = exitCode(stackResult)
  }
  return firstExit
}

function childProcess(script: string, args: readonly string[], environment: NodeJS.ProcessEnv, ipc = false): RunnerProcess {
  const child = spawn(process.execPath, [script, ...args], {
    cwd: process.cwd(),
    env: environment,
    stdio: ipc ? ['ignore', 'inherit', 'inherit', 'ipc'] : 'inherit',
  })
  let settled = false
  let signalled = false
  let shutdownSignal: NodeJS.Signals | null = null
  let shutdownFallback: ReturnType<typeof setTimeout> | undefined
  const clearShutdownFallback = (): void => {
    if (shutdownFallback) clearTimeout(shutdownFallback)
    shutdownFallback = undefined
  }
  if (ipc) {
    child.on('message', (message: unknown) => {
      if (
        message
        && typeof message === 'object'
        && (message as { type?: unknown }).type === 'hanzi-e2e-stack-shutdown-ack'
        && (message as { signal?: unknown }).signal === shutdownSignal
      ) clearShutdownFallback()
    })
  }
  const completion = new Promise<ProcessOutcome>((resolveOutcome) => {
    child.once('error', (error) => {
      settled = true
      clearShutdownFallback()
      resolveOutcome({ code: null, signal: null, error })
    })
    child.once('exit', (code, signal) => {
      settled = true
      clearShutdownFallback()
      resolveOutcome({ code, signal })
    })
  })
  return {
    completion,
    signal: (signal) => {
      if (settled || signalled) return
      signalled = true
      if (ipc && child.connected) {
        shutdownSignal = signal
        shutdownFallback = setTimeout(() => {
          if (!settled) child.kill(signal)
        }, 5_000)
        shutdownFallback.unref()
        child.send({ type: 'hanzi-e2e-stack-shutdown', signal }, (error) => {
          if (error && !settled) child.kill(signal)
        })
      } else child.kill(signal)
    },
  }
}

async function main(): Promise<number> {
  try {
    assertNoPreexistingE2EStack()
  } catch {
    console.error('E2E orchestration refused preexisting or uninspectable isolated resources')
    return 1
  }
  const tsxCli = resolve('node_modules/tsx/dist/cli.mjs')
  const playwrightCli = resolve('node_modules/@playwright/test/cli.js')
  const stackEntry = resolve('tests/e2e/stack.ts')
  return runManagedE2E({
    startStack: () => childProcess(tsxCli, [stackEntry], process.env, true),
    waitHealthy: async () => { await waitForExactE2EWebHealthy() },
    startPlaywright: () => childProcess(playwrightCli, ['test', ...process.argv.slice(2)], {
      ...process.env,
      E2E_EXTERNAL_STACK: '1',
      E2E_BASE_URL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8080',
    }),
    verifyOutput: () => { assertPlaywrightOutputSafe(process.cwd()) },
    registerSignal: (signal, handler) => { process.once(signal, handler) },
    reportFailure: (message) => { console.error(message) },
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
