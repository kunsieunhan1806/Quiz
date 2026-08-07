export type SupportedSignal = 'SIGINT' | 'SIGTERM'

export type LifecycleChild = {
  kill: (signal: NodeJS.Signals) => boolean
  once: (
    event: 'exit' | 'error',
    listener: ((code: number | null) => void) | ((cause: Error) => void),
  ) => unknown
}

export type SignalRegistrar = (signal: SupportedSignal, handler: () => void) => void

export type BufferedSignalRelay = Readonly<{
  clear: () => void
  receive: (signal: SupportedSignal) => void
  register: SignalRegistrar
}>

export function createBufferedSignalRelay(): BufferedSignalRelay {
  const handlers = new Map<SupportedSignal, () => void>()
  let pending: SupportedSignal | undefined
  let active = true

  return {
    clear: () => {
      active = false
      pending = undefined
      handlers.clear()
    },
    receive: (signal) => {
      if (!active) return
      const handler = handlers.get(signal)
      if (handler) handler()
      else pending ??= signal
    },
    register: (signal, handler) => {
      if (!active) return
      handlers.set(signal, handler)
      if (pending === signal) {
        pending = undefined
        queueMicrotask(() => {
          if (active) handlers.get(signal)?.()
        })
      }
    },
  }
}

export type DockerPortContainer = {
  id: string
  name: string
  state: string
  health: string
  project: string
  service: string
  hostIp: string
  hostPort: number
}

export type PortOwner =
  | { kind: 'absent' }
  | { kind: 'expected'; container: DockerPortContainer; initiallyRunning: boolean }
  | { kind: 'unknown-docker'; container: DockerPortContainer }
  | { kind: 'non-docker' }

const DEV_HOST = '127.0.0.1'
const DEV_PORT = 8080
const DEV_PROJECT = 'hanzi-app'
const DEV_SERVICE = 'web'
const EXPECTED_LIST_ARGS = [
  'container', 'ls', '--all', '--quiet',
  '--filter', `label=com.docker.compose.project=${DEV_PROJECT}`,
  '--filter', `label=com.docker.compose.service=${DEV_SERVICE}`,
] as const
const RUNNING_LIST_ARGS = ['container', 'ls', '--quiet'] as const
const HEALTH_FORMAT = '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}'

type DockerInspect = {
  Id?: unknown
  Name?: unknown
  State?: { Status?: unknown; Health?: { Status?: unknown } }
  Config?: { Labels?: Record<string, unknown> }
  HostConfig?: {
    PortBindings?: Record<string, Array<{ HostIp?: unknown; HostPort?: unknown }> | null>
  }
}

type DockerRunner = (args: readonly string[]) => string

function dockerIds(output: string): string[] {
  return output.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
}

function inspectContainers(output: string): DockerPortContainer[] {
  let inspected: unknown
  try {
    inspected = JSON.parse(output)
  } catch {
    throw new Error('Could not parse Docker container inspection output')
  }
  if (!Array.isArray(inspected)) throw new Error('Docker container inspection output was not an array')

  return inspected.flatMap((raw): DockerPortContainer[] => {
    const item = raw as DockerInspect
    const id = typeof item.Id === 'string' ? item.Id : ''
    const name = typeof item.Name === 'string' ? item.Name.replace(/^\//u, '') : ''
    const state = typeof item.State?.Status === 'string' ? item.State.Status : ''
    const health = typeof item.State?.Health?.Status === 'string' ? item.State.Health.Status : ''
    const labels = item.Config?.Labels ?? {}
    const project = typeof labels['com.docker.compose.project'] === 'string'
      ? labels['com.docker.compose.project']
      : ''
    const service = typeof labels['com.docker.compose.service'] === 'string'
      ? labels['com.docker.compose.service']
      : ''
    const bindings = Object.values(item.HostConfig?.PortBindings ?? {}).flatMap((value) => value ?? [])

    if (!id || !name || !state || !Array.isArray(bindings)) return []
    return bindings.flatMap((binding): DockerPortContainer[] => {
      const hostIp = typeof binding.HostIp === 'string'
        ? (binding.HostIp || '0.0.0.0')
        : ''
      const hostPort = typeof binding.HostPort === 'string' ? Number(binding.HostPort) : Number.NaN
      if (!hostIp || !Number.isSafeInteger(hostPort)) return []
      return [{ id, name, state, health, project, service, hostIp, hostPort }]
    })
  })
}

export async function inspectDevPortOwner(options: {
  portInUse: () => Promise<boolean>
  docker: DockerRunner
}): Promise<PortOwner> {
  const portInUse = await options.portInUse()
  const ids = new Set([
    ...dockerIds(options.docker(EXPECTED_LIST_ARGS)),
    ...dockerIds(options.docker(RUNNING_LIST_ARGS)),
  ])
  const containers = ids.size === 0
    ? []
    : inspectContainers(options.docker(['container', 'inspect', ...ids]))
  return classifyPortOwner({ portInUse, containers })
}

export function stopDockerContainerExact(id: string, docker: DockerRunner): void {
  docker(['container', 'stop', id])
}

export function startDockerContainerExact(id: string, docker: DockerRunner): void {
  docker(['container', 'start', id])
}

export async function waitForDockerContainerHealthy(options: {
  id: string
  docker: DockerRunner
  sleep?: (milliseconds: number) => Promise<void>
  timeoutMs?: number
}): Promise<void> {
  const sleep = options.sleep ?? (async (milliseconds: number) => {
    await new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
  })
  const timeoutMs = options.timeoutMs ?? 60_000
  const deadline = Date.now() + timeoutMs

  do {
    const status = options.docker([
      'container', 'inspect', '--format', HEALTH_FORMAT, options.id,
    ]).trim()
    if (status === 'running|healthy') return
    if (Date.now() < deadline) await sleep(500)
  } while (Date.now() < deadline)

  throw new Error(`Docker container ${options.id} did not return to running and healthy`)
}

export function signalExitCode(signal: SupportedSignal): 130 | 143 {
  return signal === 'SIGINT' ? 130 : 143
}

export function classifyPortOwner(input: {
  portInUse: boolean
  containers: DockerPortContainer[]
}): PortOwner {
  const bound = input.containers.filter((candidate) => (
    ['0.0.0.0', '::', DEV_HOST].includes(candidate.hostIp) && candidate.hostPort === DEV_PORT
  ))
  const expected = bound.filter((candidate) => (
    candidate.project === DEV_PROJECT &&
    candidate.service === DEV_SERVICE
  ))
  const running = bound.filter((candidate) => candidate.state === 'running')

  if (running.length > 0) {
    if (running.length === 1 && expected.length === 1 && running[0] === expected[0]) {
      return { kind: 'expected', container: expected[0], initiallyRunning: true }
    }
    return { kind: 'unknown-docker', container: running[0] }
  }

  if (input.portInUse) return { kind: 'non-docker' }

  if (expected.length === 1 && expected[0].state !== 'running') {
    return { kind: 'expected', container: expected[0], initiallyRunning: false }
  }
  if (expected.length > 0) return { kind: 'unknown-docker', container: expected[0] }
  return { kind: 'absent' }
}

function combineFailures(primary: unknown, later: unknown[]): never {
  if (later.length === 0) throw primary
  throw new AggregateError([primary, ...later], 'E2E stack lifecycle failed and cleanup or restoration also failed', {
    cause: primary,
  })
}

export async function runWithPortOwner(options: {
  owner: PortOwner
  run: () => Promise<number>
  cleanup: () => Promise<void> | void
  stopContainer: (id: string) => Promise<void> | void
  startContainer: (id: string) => Promise<void> | void
  waitHealthy: (id: string) => Promise<void> | void
}): Promise<number> {
  if (options.owner.kind === 'unknown-docker') {
    throw new Error('E2E port 127.0.0.1:8080 is occupied by an unexpected Docker container')
  }
  if (options.owner.kind === 'non-docker') {
    throw new Error('E2E port 127.0.0.1:8080 is occupied by a non-Docker process')
  }

  const restore = options.owner.kind === 'expected' && options.owner.initiallyRunning
    ? options.owner.container
    : null

  let result: number | undefined
  let primaryFailure: unknown
  const laterFailures: unknown[] = []
  try {
    if (restore) await options.stopContainer(restore.id)
    result = await options.run()
  } catch (cause) {
    primaryFailure = cause
  } finally {
    try { await options.cleanup() } catch (cause) {
      if (primaryFailure === undefined) primaryFailure = cause
      else laterFailures.push(cause)
    }
    if (restore) {
      try {
        await options.startContainer(restore.id)
        await options.waitHealthy(restore.id)
      } catch (cause) {
        if (primaryFailure === undefined) primaryFailure = cause
        else laterFailures.push(cause)
      }
    }
  }

  if (primaryFailure !== undefined) combineFailures(primaryFailure, laterFailures)
  return result ?? 1
}

export async function runManagedStack(options: {
  child: LifecycleChild
  cleanup: () => void
  registerSignal: SignalRegistrar
}): Promise<number> {
  let forwardedSignal: SupportedSignal | undefined
  let cleaned = false
  let shutdownError: unknown
  const cleanupOnce = (): void => {
    if (cleaned) return
    cleaned = true
    options.cleanup()
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    options.registerSignal(signal, () => {
      if (forwardedSignal) return
      forwardedSignal = signal
      options.child.kill(signal)
      try { cleanupOnce() } catch (cause) { shutdownError = cause }
    })
  }

  let exitCode: number | null
  try {
    exitCode = await new Promise<number | null>((resolve, reject) => {
      options.child.once('error', reject)
      options.child.once('exit', resolve)
    })
  } catch (cause) {
    cleanupOnce()
    throw cause
  }

  if (shutdownError) throw shutdownError
  if (forwardedSignal) return signalExitCode(forwardedSignal)
  if (exitCode !== 0) cleanupOnce()
  return exitCode ?? 1
}
