import assert from 'node:assert/strict'
import test from 'node:test'
import { runGlobalTeardown } from './global-teardown.js'
import {
  assertRequiredStackHealthy,
  inspectE2EStack,
  parseComposePs,
  type ComposeProcess,
} from './stack-health.js'

const healthy: ComposeProcess[] = [
  { Service: 'db', State: 'running', Health: 'healthy', ExitCode: 0 },
  { Service: 'api', State: 'running', Health: 'healthy', ExitCode: 0 },
  { Service: 'web', State: 'running', Health: 'healthy', ExitCode: 0 },
  { Service: 'migrate', State: 'exited', Health: '', ExitCode: 0 },
]

test('parses Compose JSON arrays and ignores an unrelated unhealthy db-test service', () => {
  const processes = parseComposePs(JSON.stringify([
    ...healthy,
    { Service: 'db-test', State: 'exited', Health: 'unhealthy', ExitCode: 23 },
  ]))

  assert.doesNotThrow(() => assertRequiredStackHealthy(processes))
  assert.equal(processes.length, 5)
})

test('parses Compose JSON-lines output', () => {
  const processes = parseComposePs(healthy.map((service) => JSON.stringify(service)).join('\n'))

  assert.deepEqual(processes, healthy)
  assert.doesNotThrow(() => assertRequiredStackHealthy(processes))
})

for (const fixture of [
  {
    name: 'unhealthy required service',
    rows: healthy.map((row) => row.Service === 'api' ? { ...row, Health: 'unhealthy' } : row),
    message: 'service=api state=running health=unhealthy',
  },
  {
    name: 'missing required service',
    rows: healthy.filter((row) => row.Service !== 'web'),
    message: 'service=web state=missing health=missing',
  },
  {
    name: 'nonzero migration',
    rows: healthy.map((row) => row.Service === 'migrate' ? { ...row, ExitCode: 7 } : row),
    message: 'service=migrate state=exited health=none exitCode=7',
  },
] as const) {
  test(`rejects ${fixture.name} with only service status detail`, () => {
    assert.throws(
      () => assertRequiredStackHealthy(fixture.rows),
      (cause: Error) => cause.message.includes(fixture.message)
        && !cause.message.includes('POSTGRES_PASSWORD')
        && !cause.message.includes('STUDY_TEST_CLOCK_SECRET'),
    )
  })
}

test('rejects parser errors without echoing raw output', () => {
  const raw = '{not-json STUDY_TEST_CLOCK_SECRET=must-not-leak}'

  assert.throws(
    () => parseComposePs(raw),
    (cause: Error) => cause.message === 'Could not parse E2E Compose service status'
      && !cause.message.includes(raw)
      && !cause.message.includes('must-not-leak'),
  )
})

test('runs the exact project/file Compose health command and validates its output', () => {
  const calls: Array<{ command: string; args: readonly string[]; cwd: string | undefined }> = []

  inspectE2EStack((command, args, options) => {
    calls.push({ command, args, cwd: options.cwd })
    return JSON.stringify(healthy)
  }, 'C:/workspace/hanzi')

  assert.deepEqual(calls, [{
    command: 'docker',
    args: [
      'compose',
      '--project-name', 'hanzi-e2e',
      '--file', 'compose.test.yaml',
      'ps', '--all', '--format', 'json',
    ],
    cwd: 'C:/workspace/hanzi',
  }])
})

test('retries a transient starting health state before teardown', () => {
  const starting = healthy.map((row) => row.Service === 'web' ? { ...row, Health: 'starting' } : row)
  const outputs = [JSON.stringify(starting), JSON.stringify(healthy)]
  const waits: number[] = []
  let calls = 0

  inspectE2EStack(() => outputs[calls++]!, 'C:/workspace/hanzi', {
    attempts: 2,
    delayMs: 25,
    wait: (milliseconds) => { waits.push(milliseconds) },
  })

  assert.equal(calls, 2)
  assert.deepEqual(waits, [25])
})

test('inspects first and always runs cleanup after inspection failure', () => {
  const events: string[] = []
  const inspectionFailure = new Error('inspection failed')

  assert.throws(
    () => runGlobalTeardown({
      inspect: () => { events.push('inspect'); throw inspectionFailure },
      verifyOutput: () => { events.push('verify-output') },
      cleanup: () => { events.push('cleanup') },
    }),
    (cause) => cause === inspectionFailure,
  )
  assert.deepEqual(events, ['inspect', 'cleanup'])
})

test('preserves the first failure while reporting a later cleanup failure', () => {
  const inspectionFailure = new Error('inspection failed first')
  const cleanupFailure = new Error('cleanup failed second')

  assert.throws(
    () => runGlobalTeardown({
      inspect: () => { throw inspectionFailure },
      verifyOutput: () => undefined,
      cleanup: () => { throw cleanupFailure },
    }),
    (cause: AggregateError) => cause.cause === inspectionFailure
      && cause.errors[0] === inspectionFailure
      && cause.errors[1] === cleanupFailure,
  )
})

test('reports cleanup as the sole failure after a successful inspection', () => {
  const cleanupFailure = new Error('cleanup failed')

  assert.throws(
    () => runGlobalTeardown({
      inspect: () => undefined,
      verifyOutput: () => undefined,
      cleanup: () => { throw cleanupFailure },
    }),
    (cause) => cause === cleanupFailure,
  )
})
