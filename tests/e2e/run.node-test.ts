import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  assertNoPreexistingE2EStack,
  runManagedE2E,
  waitForExactE2EWebHealthy,
  type DockerCommand,
  type ProcessOutcome,
  type RunnerProcess,
  type SignalRegistrar,
} from './run.js'

test('production build validates the private source manifest before omitting it from runtime images', () => {
  const packageJson = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { scripts: Record<string, string> }
  const apiDockerfile = readFileSync(resolve('Dockerfile.api'), 'utf8')
  const webDockerfile = readFileSync(resolve('Dockerfile.web'), 'utf8')
  const runner = readFileSync(resolve('tests/e2e/run.ts'), 'utf8')

  assert.match(packageJson.scripts.build, /^npm run validate:course-content && /u)
  assert.match(apiDockerfile, /COPY packages\/course-content\/package\.json packages\/course-content\/package\.json/u)
  assert.match(apiDockerfile, /npm run build -w @hanzi\/course-content/u)
  assert.match(apiDockerfile, /npm run validate:course-content -- --write-attestation/u)
  assert.match(apiDockerfile, /rm \/app\/content\/courses\/hsk1\/source-manifest\.json/u)
  assert.match(apiDockerfile, /packages\/course-content\/dist/u)
  assert.match(apiDockerfile, /content\/courses/u)
  assert.doesNotMatch(readFileSync(resolve('apps/api/src/app.ts'), 'utf8'), /sourceManifestPolicy/u)
  assert.match(webDockerfile, /apps\/web\/public\/course-media/u)
  assert.match(runner, /playwrightCli, \['test', \.\.\.process\.argv\.slice\(2\)\]/u)
})

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve = (_value: T): void => undefined
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function outcome(code: number | null, signal: NodeJS.Signals | null = null): ProcessOutcome {
  return { code, signal }
}

function webInspection(
  id: string,
  state: string,
  health?: string,
  project = 'hanzi-e2e',
  service = 'web',
): string {
  return JSON.stringify([{
    Id: id,
    State: { Status: state, ...(health === undefined ? {} : { Health: { Status: health } }) },
    Config: {
      Labels: {
        'com.docker.compose.project': project,
        'com.docker.compose.service': service,
      },
    },
  }])
}

function controllableProcess(events: string[], name: string, stopOutcome: ProcessOutcome): RunnerProcess {
  const completion = deferred<ProcessOutcome>()
  let stopped = false
  return {
    completion: completion.promise,
    signal: (signal) => {
      events.push(`${name}:signal:${signal}`)
      if (!stopped) {
        stopped = true
        completion.resolve(stopOutcome)
      }
    },
  }
}

test('starts the guarded stack, waits for exact health, runs Playwright, then stops and awaits restoration', async () => {
  const events: string[] = []
  const stack = controllableProcess(events, 'stack', outcome(143))
  const result = await runManagedE2E({
    startStack: () => { events.push('stack:start'); return stack },
    waitHealthy: async () => { events.push('stack:healthy') },
    startPlaywright: () => {
      events.push('playwright:start')
      return { completion: Promise.resolve(outcome(0)), signal: () => { events.push('playwright:signal') } }
    },
    verifyOutput: () => { events.push('playwright:output-safe') },
    registerSignal: () => undefined,
  })

  assert.equal(result, 0)
  assert.deepEqual(events, ['stack:start', 'stack:healthy', 'playwright:start', 'playwright:output-safe', 'stack:signal:SIGTERM'])
})

test('fails with a bounded message when a successful Playwright child leaves unsafe output, then awaits cleanup', async () => {
  const events: string[] = []
  const reports: string[] = []
  const stack = controllableProcess(events, 'stack', outcome(143))
  const result = await runManagedE2E({
    startStack: () => stack,
    waitHealthy: async () => undefined,
    startPlaywright: () => ({ completion: Promise.resolve(outcome(0)), signal: () => undefined }),
    verifyOutput: () => { throw new Error('STUDY_TEST_CLOCK_SECRET=must-not-leak') },
    registerSignal: () => undefined,
    reportFailure: (message) => { reports.push(message) },
  })

  assert.equal(result, 1)
  assert.deepEqual(reports, ['E2E output verification failed'])
  assert.deepEqual(events, ['stack:signal:SIGTERM'])
})

test('preserves a Playwright failure without running the success-only output verifier', async () => {
  let verifications = 0
  const stack = controllableProcess([], 'stack', outcome(143))
  const result = await runManagedE2E({
    startStack: () => stack,
    waitHealthy: async () => undefined,
    startPlaywright: () => ({ completion: Promise.resolve(outcome(7)), signal: () => undefined }),
    verifyOutput: () => { verifications += 1 },
    registerSignal: () => undefined,
  })

  assert.equal(result, 7)
  assert.equal(verifications, 0)
})

test('returns an early stack startup failure and never starts Playwright', async () => {
  let playwrightStarts = 0
  const result = await runManagedE2E({
    startStack: () => ({ completion: Promise.resolve(outcome(9)), signal: () => undefined }),
    waitHealthy: () => new Promise<void>(() => undefined),
    startPlaywright: () => { playwrightStarts += 1; throw new Error('must not start') },
    registerSignal: () => undefined,
  })

  assert.equal(result, 9)
  assert.equal(playwrightStarts, 0)
})

test('fails closed when the stack exits successfully before verified health', async () => {
  let playwrightStarts = 0
  const reports: string[] = []
  const result = await runManagedE2E({
    startStack: () => ({ completion: Promise.resolve(outcome(0)), signal: () => undefined }),
    waitHealthy: () => new Promise<void>(() => undefined),
    startPlaywright: () => { playwrightStarts += 1; throw new Error('must not start') },
    registerSignal: () => undefined,
    reportFailure: (message) => { reports.push(message) },
  })

  assert.equal(result, 1)
  assert.equal(playwrightStarts, 0)
  assert.deepEqual(reports, ['Isolated E2E stack exited before becoming healthy'])
})

test('preserves a Playwright failure after exact stack cleanup', async () => {
  const events: string[] = []
  const stack = controllableProcess(events, 'stack', outcome(143))
  const result = await runManagedE2E({
    startStack: () => stack,
    waitHealthy: async () => undefined,
    startPlaywright: () => ({ completion: Promise.resolve(outcome(7)), signal: () => undefined }),
    registerSignal: () => undefined,
  })

  assert.equal(result, 7)
  assert.deepEqual(events, ['stack:signal:SIGTERM'])
})

test('reports only bounded runner errors and redacts an arbitrary rejected cause', async () => {
  const reports: string[] = []
  const stack = controllableProcess([], 'stack', outcome(143))
  const result = await runManagedE2E({
    startStack: () => stack,
    waitHealthy: async () => { throw new Error('STUDY_TEST_CLOCK_SECRET=must-not-leak') },
    startPlaywright: () => { throw new Error('must not start') },
    registerSignal: () => undefined,
    reportFailure: (message) => { reports.push(message) },
  })

  assert.equal(result, 1)
  assert.deepEqual(reports, ['E2E orchestration failed'])
})

test('reports cleanup/restoration failure only when it is the first failing exit', async () => {
  for (const [playwrightCode, expected] of [[0, 5], [7, 7]] as const) {
    const stack = controllableProcess([], 'stack', outcome(5))
    const result = await runManagedE2E({
      startStack: () => stack,
      waitHealthy: async () => undefined,
      startPlaywright: () => ({ completion: Promise.resolve(outcome(playwrightCode)), signal: () => undefined }),
      registerSignal: () => undefined,
    })
    assert.equal(result, expected)
  }
})

test('forwards the first signal once to Playwright and the guarded stack, then returns its conventional exit', async () => {
  const events: string[] = []
  const handlers = new Map<NodeJS.Signals, () => void>()
  const registerSignal: SignalRegistrar = (signal, handler) => { handlers.set(signal, handler) }
  const stack = controllableProcess(events, 'stack', outcome(130))
  const playwright = controllableProcess(events, 'playwright', outcome(null, 'SIGINT'))
  const started = deferred<void>()
  const running = runManagedE2E({
    startStack: () => stack,
    waitHealthy: async () => undefined,
    startPlaywright: () => { started.resolve(); return playwright },
    registerSignal,
  })

  await started.promise
  handlers.get('SIGINT')!()
  handlers.get('SIGTERM')!()
  assert.equal(await running, 130)
  assert.deepEqual(events, ['playwright:signal:SIGINT', 'stack:signal:SIGINT'])
})

test('refuses any preexisting exact isolated container, volume, or network without echoing output', () => {
  for (const resource of ['container', 'volume', 'network'] as const) {
    const calls: readonly string[][] = []
    const docker: DockerCommand = (args) => {
      ;(calls as string[][]).push([...args])
      return { status: 0, stdout: args[0] === resource ? 'secret-resource-id\n' : '', stderr: '' }
    }
    assert.throws(
      () => assertNoPreexistingE2EStack(docker),
      (cause: Error) => /preexisting isolated resources/u.test(cause.message)
        && !cause.message.includes('secret-resource-id'),
    )
    assert.equal(calls.length, resource === 'container' ? 1 : resource === 'volume' ? 2 : 3)
  }
})

test('waits for exactly one label-verified running healthy hanzi-e2e web container', async () => {
  const webId = 'c'.repeat(64)
  const calls: readonly string[][] = []
  let listings = 0
  const docker: DockerCommand = (args) => {
    ;(calls as string[][]).push([...args])
    if (args[1] === 'ls') {
      listings += 1
      return { status: 0, stdout: listings === 1 ? '' : webId, stderr: '' }
    }
    return {
      status: 0,
      stdout: webInspection(webId, 'running', 'healthy'),
      stderr: '',
    }
  }
  const waits: number[] = []

  assert.equal(await waitForExactE2EWebHealthy(docker, {
    attempts: 2,
    delayMs: 25,
    wait: async (milliseconds) => { waits.push(milliseconds) },
  }), webId)
  assert.deepEqual(waits, [25])
  assert.deepEqual(calls[0], [
    'container', 'ls', '--all', '--quiet', '--no-trunc',
    '--filter', 'label=com.docker.compose.project=hanzi-e2e',
    '--filter', 'label=com.docker.compose.service=web',
  ])
  assert.deepEqual(calls[2], ['container', 'inspect', webId])
})

test('treats every created-container health label as transitional until the web container starts', async () => {
  const webId = 'f'.repeat(64)
  let inspections = 0
  const waits: number[] = []
  const docker: DockerCommand = (args) => {
    if (args[1] === 'ls') return { status: 0, stdout: webId, stderr: '' }
    inspections += 1
    return {
      status: 0,
      stdout: inspections === 1
        ? webInspection(webId, 'created')
        : webInspection(webId, 'running', 'healthy'),
      stderr: '',
    }
  }

  assert.equal(await waitForExactE2EWebHealthy(docker, {
    attempts: 2,
    delayMs: 15,
    wait: async (milliseconds) => { waits.push(milliseconds) },
  }), webId)
  assert.deepEqual(waits, [15])
})

test('fails closed on duplicate, unhealthy, or untrusted web identity without leaking Docker output', async () => {
  const webId = 'd'.repeat(64)
  const fixtures = [
    { listed: `${webId}\n${'e'.repeat(64)}`, inspected: '' },
    { listed: webId, inspected: webInspection(webId, 'running', 'unhealthy') },
    { listed: webId, inspected: webInspection(webId, 'running', 'healthy', 'foreign') },
    { listed: webId, inspected: '{not-json STUDY_TEST_CLOCK_SECRET=leak}' },
  ]
  for (const fixture of fixtures) {
    const docker: DockerCommand = (args) => ({
      status: 0,
      stdout: args[1] === 'ls' ? fixture.listed : fixture.inspected,
      stderr: '',
    })
    await assert.rejects(
      waitForExactE2EWebHealthy(docker, { attempts: 1, delayMs: 0, wait: async () => undefined }),
      (cause: Error) => /isolated E2E web/u.test(cause.message)
        && !cause.message.includes('STUDY_TEST_CLOCK_SECRET'),
    )
  }
})
