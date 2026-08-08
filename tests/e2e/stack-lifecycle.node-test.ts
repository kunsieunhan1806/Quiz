import assert from 'node:assert/strict'
import test from 'node:test'
import * as lifecycleModule from './stack-lifecycle.js'
import {
  createBufferedSignalRelay,
  runManagedStack,
  signalExitCode,
  type LifecycleChild,
  type SignalRegistrar,
} from './stack-lifecycle.js'

type DockerPortContainer = {
  id: string
  name: string
  state: string
  health: string
  project: string
  service: string
  hostIp: string
  hostPort: number
}

type PortOwner =
  | { kind: 'absent' }
  | { kind: 'expected'; container: DockerPortContainer; initiallyRunning: boolean }
  | { kind: 'unknown-docker'; container: DockerPortContainer }
  | { kind: 'non-docker' }

type PortLifecycle = {
  classifyPortOwner: (input: { portInUse: boolean; containers: DockerPortContainer[] }) => PortOwner
  inspectDevPortOwner: (options: {
    portInUse: () => Promise<boolean>
    docker: (args: readonly string[]) => string
  }) => Promise<PortOwner>
  stopDockerContainerExact: (id: string, docker: (args: readonly string[]) => string) => void
  startDockerContainerExact: (id: string, docker: (args: readonly string[]) => string) => void
  waitForDockerContainerHealthy: (options: {
    id: string
    docker: (args: readonly string[]) => string
    sleep?: (milliseconds: number) => Promise<void>
    timeoutMs?: number
  }) => Promise<void>
  runWithPortOwner: (options: {
    owner: PortOwner
    run: () => Promise<number>
    cleanup: () => Promise<void> | void
    stopContainer: (id: string) => Promise<void> | void
    startContainer: (id: string) => Promise<void> | void
    waitHealthy: (id: string) => Promise<void> | void
  }) => Promise<number>
}

const portLifecycle = lifecycleModule as unknown as PortLifecycle

const expectedListArgs = [
  'container', 'ls', '--all', '--quiet',
  '--filter', 'label=com.docker.compose.project=hanzi-app',
  '--filter', 'label=com.docker.compose.service=web',
]
const runningListArgs = ['container', 'ls', '--quiet']

function dockerInspectJson(containers: DockerPortContainer[]): string {
  return JSON.stringify(containers.map((candidate) => ({
    Id: candidate.id,
    Name: `/${candidate.name}`,
    State: {
      Status: candidate.state,
      Health: candidate.health ? { Status: candidate.health } : undefined,
    },
    Config: {
      Labels: {
        'com.docker.compose.project': candidate.project,
        'com.docker.compose.service': candidate.service,
      },
    },
    HostConfig: {
      PortBindings: {
        '8080/tcp': [{ HostIp: candidate.hostIp, HostPort: String(candidate.hostPort) }],
      },
    },
  })))
}

function container(overrides: Partial<DockerPortContainer> = {}): DockerPortContainer {
  return {
    id: 'expected-id',
    name: 'hanzi-app-web-1',
    state: 'running',
    health: 'healthy',
    project: 'hanzi-app',
    service: 'web',
    hostIp: '127.0.0.1',
    hostPort: 8080,
    ...overrides,
  }
}

class FakeChild implements LifecycleChild {
  killedWith: NodeJS.Signals[] = []
  private exitListener: ((code: number | null) => void) | undefined
  private errorListener: ((cause: Error) => void) | undefined

  kill(signal: NodeJS.Signals): boolean {
    this.killedWith.push(signal)
    return true
  }

  once(event: 'exit' | 'error', listener: ((code: number | null) => void) | ((cause: Error) => void)): this {
    if (event === 'exit') this.exitListener = listener as (code: number | null) => void
    else this.errorListener = listener as (cause: Error) => void
    return this
  }

  exit(code: number | null): void { this.exitListener?.(code) }
  fail(cause: Error): void { this.errorListener?.(cause) }
}

test('maps supported shutdown signals to conventional nonzero exit codes', () => {
  assert.equal(signalExitCode('SIGINT'), 130)
  assert.equal(signalExitCode('SIGTERM'), 143)
})

for (const [signal, expectedExit] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
  test(`cleans once, forwards ${signal}, and returns ${expectedExit} after the child exits`, async () => {
    const child = new FakeChild()
    const handlers = new Map<NodeJS.Signals, () => void>()
    const registerSignal: SignalRegistrar = (registeredSignal, handler) => { handlers.set(registeredSignal, handler) }
    let cleanups = 0
    const result = runManagedStack({ child, cleanup: () => { cleanups += 1 }, registerSignal })

    handlers.get(signal)?.()
    handlers.get(signal)?.()
    assert.equal(cleanups, 1)
    assert.deepEqual(child.killedWith, [signal])
    child.exit(null)

    assert.equal(await result, expectedExit)
    assert.equal(cleanups, 1)
  })
}

test('buffers an IPC shutdown until both stack signal handlers can be registered', async () => {
  const relay = createBufferedSignalRelay()
  const events: string[] = []

  relay.receive('SIGTERM')
  relay.register('SIGINT', () => { events.push('SIGINT') })
  relay.register('SIGTERM', () => { events.push('SIGTERM') })

  assert.deepEqual(events, [])
  await Promise.resolve()
  assert.deepEqual(events, ['SIGTERM'])

  relay.receive('SIGINT')
  assert.deepEqual(events, ['SIGTERM', 'SIGINT'])
})

for (const [childExit, expectedCleanups] of [[0, 0], [7, 1]] as const) {
  test(`preserves child exit ${childExit} and performs ${expectedCleanups} fallback cleanups`, async () => {
    const child = new FakeChild()
    let cleanups = 0
    const result = runManagedStack({ child, cleanup: () => { cleanups += 1 }, registerSignal: () => undefined })

    child.exit(childExit)

    assert.equal(await result, childExit)
    assert.equal(cleanups, expectedCleanups)
  })
}

test('classifies the exact running hanzi-app web port owner with its immutable snapshot', () => {
  const expected = container()

  assert.deepEqual(
    portLifecycle.classifyPortOwner({ portInUse: true, containers: [expected] }),
    { kind: 'expected', container: expected, initiallyRunning: true },
  )
})

test('recognizes an expected wildcard binding as the Docker owner of queried 127.0.0.1:8080', () => {
  const expected = container({ hostIp: '0.0.0.0' })

  assert.deepEqual(
    portLifecycle.classifyPortOwner({ portInUse: true, containers: [expected] }),
    { kind: 'expected', container: expected, initiallyRunning: true },
  )
})

test('trusts the exact running Docker publication when the host bind probe is transparent', () => {
  const expected = container({ id: 'docker-desktop-transparent-owner', hostIp: '0.0.0.0' })

  assert.deepEqual(
    portLifecycle.classifyPortOwner({ portInUse: false, containers: [expected] }),
    { kind: 'expected', container: expected, initiallyRunning: true },
  )
})

test('classifies an exact stopped hanzi-app web container without treating it as a running owner', () => {
  const expected = container({ state: 'exited', health: '' })

  assert.deepEqual(
    portLifecycle.classifyPortOwner({ portInUse: false, containers: [expected] }),
    { kind: 'expected', container: expected, initiallyRunning: false },
  )
})

test('classifies a free port with no expected container as absent', () => {
  assert.deepEqual(portLifecycle.classifyPortOwner({ portInUse: false, containers: [] }), { kind: 'absent' })
})

test('classifies an unexpected Docker owner without mutating it', () => {
  const unexpected = container({ id: 'other-id', name: 'other-web', project: 'other-project' })

  assert.deepEqual(
    portLifecycle.classifyPortOwner({ portInUse: true, containers: [unexpected] }),
    { kind: 'unknown-docker', container: unexpected },
  )
})

test('classifies an occupied port with no Docker binding as non-Docker', () => {
  assert.deepEqual(portLifecycle.classifyPortOwner({ portInUse: true, containers: [] }), { kind: 'non-docker' })
})

test('inspects expected compose labels and all running candidates before snapshotting the exact owner', async () => {
  const calls: string[][] = []
  const expected = container({ id: 'sha256:expected-running-id' })
  const docker = (args: readonly string[]): string => {
    calls.push([...args])
    if (JSON.stringify(args) === JSON.stringify(expectedListArgs)) return `${expected.id}\n`
    if (JSON.stringify(args) === JSON.stringify(runningListArgs)) return `${expected.id}\n`
    if (args[0] === 'container' && args[1] === 'inspect') return dockerInspectJson([expected])
    throw new Error(`unexpected Docker call: ${args.join(' ')}`)
  }

  assert.deepEqual(await portLifecycle.inspectDevPortOwner({
    portInUse: async () => true,
    docker,
  }), { kind: 'expected', container: expected, initiallyRunning: true })
  assert.deepEqual(calls, [expectedListArgs, runningListArgs, ['container', 'inspect', expected.id]])
})

test('deduplicates inspect IDs while preserving an unexpected running Docker owner', async () => {
  const expectedStopped = container({ id: 'stopped-id', state: 'exited', health: '' })
  const unexpected = container({ id: 'other-running-id', project: 'other-project', service: 'other-service' })
  const inspectCalls: string[][] = []
  const docker = (args: readonly string[]): string => {
    if (JSON.stringify(args) === JSON.stringify(expectedListArgs)) return `${expectedStopped.id}\n`
    if (JSON.stringify(args) === JSON.stringify(runningListArgs)) return `${unexpected.id}\n${unexpected.id}\n`
    inspectCalls.push([...args])
    return dockerInspectJson([expectedStopped, unexpected])
  }

  assert.deepEqual(await portLifecycle.inspectDevPortOwner({
    portInUse: async () => true,
    docker,
  }), { kind: 'unknown-docker', container: unexpected })
  assert.deepEqual(inspectCalls, [['container', 'inspect', expectedStopped.id, unexpected.id]])
})

test('normalizes Docker Desktop empty HostIp as a wildcard binding without losing the exact owner snapshot', async () => {
  const expected = container({ hostIp: '0.0.0.0' })
  const raw = JSON.parse(dockerInspectJson([expected])) as Array<{
    HostConfig: { PortBindings: Record<string, Array<{ HostIp: string; HostPort: string }>> }
  }>
  raw[0].HostConfig.PortBindings['8080/tcp'][0].HostIp = ''
  const docker = (args: readonly string[]): string => {
    if (JSON.stringify(args) === JSON.stringify(expectedListArgs)) return `${expected.id}\n`
    if (JSON.stringify(args) === JSON.stringify(runningListArgs)) return `${expected.id}\n`
    return JSON.stringify(raw)
  }

  assert.deepEqual(await portLifecycle.inspectDevPortOwner({
    portInUse: async () => true,
    docker,
  }), { kind: 'expected', container: expected, initiallyRunning: true })
})

test('finds an unknown Docker owner that maps host 8080 from a different container port', async () => {
  const unexpected = container({
    id: 'foreign-container-id',
    name: 'foreign-web',
    project: 'foreign-project',
    service: 'foreign-service',
  })
  const raw = JSON.parse(dockerInspectJson([unexpected])) as Array<{
    HostConfig: { PortBindings: Record<string, Array<{ HostIp: string; HostPort: string }>> }
  }>
  raw[0].HostConfig.PortBindings['80/tcp'] = raw[0].HostConfig.PortBindings['8080/tcp']
  delete raw[0].HostConfig.PortBindings['8080/tcp']
  const docker = (args: readonly string[]): string => {
    if (JSON.stringify(args) === JSON.stringify(expectedListArgs)) return ''
    if (JSON.stringify(args) === JSON.stringify(runningListArgs)) return `${unexpected.id}\n`
    return JSON.stringify(raw)
  }

  assert.deepEqual(await portLifecycle.inspectDevPortOwner({
    portInUse: async () => false,
    docker,
  }), { kind: 'unknown-docker', container: unexpected })
})

test('uses only exact container IDs for stop, start, and healthy restoration checks', async () => {
  const calls: string[][] = []
  const healthStates = ['running|starting', 'running|healthy']
  const docker = (args: readonly string[]): string => {
    calls.push([...args])
    if (args[0] === 'container' && args[1] === 'inspect') return healthStates.shift() ?? 'running|healthy'
    return ''
  }

  portLifecycle.stopDockerContainerExact('exact-dev-id', docker)
  portLifecycle.startDockerContainerExact('exact-dev-id', docker)
  await portLifecycle.waitForDockerContainerHealthy({
    id: 'exact-dev-id',
    docker,
    sleep: async () => undefined,
    timeoutMs: 1_000,
  })

  assert.deepEqual(calls, [
    ['container', 'stop', 'exact-dev-id'],
    ['container', 'start', 'exact-dev-id'],
    ['container', 'inspect', '--format', '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}', 'exact-dev-id'],
    ['container', 'inspect', '--format', '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}', 'exact-dev-id'],
  ])
})

test('fails restoration when the exact container never returns healthy', async () => {
  await assert.rejects(portLifecycle.waitForDockerContainerHealthy({
    id: 'exact-dev-id',
    docker: () => 'running|unhealthy',
    sleep: async () => undefined,
    timeoutMs: 0,
  }), /exact-dev-id.*healthy/)
})

test('stops and restores only the exact initially-running dev container around a successful isolated run', async () => {
  const events: string[] = []
  const owner: PortOwner = { kind: 'expected', container: container(), initiallyRunning: true }

  const exitCode = await portLifecycle.runWithPortOwner({
    owner,
    run: async () => { events.push('run'); return 0 },
    cleanup: () => { events.push('cleanup:hanzi-e2e') },
    stopContainer: (id) => { events.push(`stop:${id}`) },
    startContainer: (id) => { events.push(`start:${id}`) },
    waitHealthy: (id) => { events.push(`healthy:${id}`) },
  })

  assert.equal(exitCode, 0)
  assert.deepEqual(events, [
    'stop:expected-id',
    'run',
    'cleanup:hanzi-e2e',
    'start:expected-id',
    'healthy:expected-id',
  ])
})

for (const [name, run] of [
  ['startup failure', async (): Promise<number> => { throw new Error('startup failed') }],
  ['signal exit', async (): Promise<number> => 143],
] as const) {
  test(`restores the exact initially-running container after ${name}`, async () => {
    const events: string[] = []
    const owner: PortOwner = { kind: 'expected', container: container(), initiallyRunning: true }
    const task = portLifecycle.runWithPortOwner({
      owner,
      run: async () => { events.push('run'); return run() },
      cleanup: () => { events.push('cleanup:hanzi-e2e') },
      stopContainer: (id) => { events.push(`stop:${id}`) },
      startContainer: (id) => { events.push(`start:${id}`) },
      waitHealthy: (id) => { events.push(`healthy:${id}`) },
    })

    if (name === 'startup failure') await assert.rejects(task, /startup failed/)
    else assert.equal(await task, 143)
    assert.deepEqual(events, [
      'stop:expected-id',
      'run',
      'cleanup:hanzi-e2e',
      'start:expected-id',
      'healthy:expected-id',
    ])
  })
}

test('reports restoration failure after cleanup and never starts a replacement container', async () => {
  const events: string[] = []
  const restoreFailure = new Error('restore failed')

  await assert.rejects(
    portLifecycle.runWithPortOwner({
      owner: { kind: 'expected', container: container(), initiallyRunning: true },
      run: async () => 0,
      cleanup: () => { events.push('cleanup:hanzi-e2e') },
      stopContainer: (id) => { events.push(`stop:${id}`) },
      startContainer: (id) => { events.push(`start:${id}`); throw restoreFailure },
      waitHealthy: (id) => { events.push(`healthy:${id}`) },
    }),
    (cause) => cause === restoreFailure,
  )
  assert.deepEqual(events, ['stop:expected-id', 'cleanup:hanzi-e2e', 'start:expected-id'])
})

test('restores the exact initially-running snapshot in finally even when stopping reports a failure', async () => {
  const events: string[] = []

  await assert.rejects(portLifecycle.runWithPortOwner({
    owner: { kind: 'expected', container: container(), initiallyRunning: true },
    run: async () => { events.push('run'); return 0 },
    cleanup: () => { events.push('cleanup:hanzi-e2e') },
    stopContainer: (id) => { events.push(`stop:${id}`); throw new Error('stop failed') },
    startContainer: (id) => { events.push(`start:${id}`) },
    waitHealthy: (id) => { events.push(`healthy:${id}`) },
  }), /stop failed/)
  assert.deepEqual(events, [
    'stop:expected-id',
    'cleanup:hanzi-e2e',
    'start:expected-id',
    'healthy:expected-id',
  ])
})

for (const owner of [
  { kind: 'unknown-docker', container: container({ id: 'other-id', project: 'other-project' }) },
  { kind: 'non-docker' },
] satisfies PortOwner[]) {
  test(`fails fast and leaves ${owner.kind} ownership untouched`, async () => {
    const events: string[] = []

    await assert.rejects(portLifecycle.runWithPortOwner({
      owner,
      run: async () => { events.push('run'); return 0 },
      cleanup: () => { events.push('cleanup') },
      stopContainer: (id) => { events.push(`stop:${id}`) },
      startContainer: (id) => { events.push(`start:${id}`) },
      waitHealthy: (id) => { events.push(`healthy:${id}`) },
    }), /127\.0\.0\.1:8080/)
    assert.deepEqual(events, [])
  })
}

test('keeps an initially-stopped expected container stopped and untouched', async () => {
  const events: string[] = []
  const expected = container({ state: 'exited', health: '' })

  assert.equal(await portLifecycle.runWithPortOwner({
    owner: { kind: 'expected', container: expected, initiallyRunning: false },
    run: async () => { events.push('run'); return 0 },
    cleanup: () => { events.push('cleanup:hanzi-e2e') },
    stopContainer: (id) => { events.push(`stop:${id}`) },
    startContainer: (id) => { events.push(`start:${id}`) },
    waitHealthy: (id) => { events.push(`healthy:${id}`) },
  }), 0)
  assert.deepEqual(events, ['run', 'cleanup:hanzi-e2e'])
})
