import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  assertE2ELoginRetryBudget,
  provisionExamTestAccounts,
  resolveExactE2EApiContainer,
  type DockerCommand,
  type DockerCommandResult,
} from './test-account.js'

const apiId = 'a'.repeat(64)

test('accepts bridge sessions only inside exactly two validated UI login journeys', () => {
  const source = readFileSync(new URL('./exams.spec.ts', import.meta.url), 'utf8')
  const helperStart = source.indexOf('async function loginThroughPage(')
  const helperEnd = source.indexOf('async function seedStartOperation(', helperStart)
  assert.notEqual(helperStart, -1)
  assert.notEqual(helperEnd, -1)

  const helper = source.slice(helperStart, helperEnd)
  assert.match(helper, /bridge\.acceptValidatedLogin\(session, account\)/u)
  assert.equal([...source.matchAll(/\.acceptValidatedLogin\(/gu)].length, 1)
  assert.equal([...source.matchAll(/await loginThroughPage\(/gu)].length, 2)
  assert.doesNotMatch(source, /loginThroughApi/u)
})

test('keeps one CI retry plus the other suite login within the live five-login limit', () => {
  assert.equal(assertE2ELoginRetryBudget(2), 5)
  assert.throws(() => assertE2ELoginRetryBudget(3), /login retry budget/u)
})

function result(stdout = '', status = 0, stderr = ''): DockerCommandResult {
  return { status, stdout, stderr }
}

test('resolves and verifies exactly one running hanzi-e2e api container', () => {
  const calls: readonly string[][] = []
  const docker: DockerCommand = (args) => {
    ;(calls as string[][]).push([...args])
    if (args[1] === 'ls') return result(`${apiId}\n`)
    return result(`${apiId}|running|hanzi-e2e|api\n`)
  }

  assert.equal(resolveExactE2EApiContainer(docker), apiId)
  assert.deepEqual(calls, [
    [
      'container', 'ls', '--quiet', '--no-trunc',
      '--filter', 'label=com.docker.compose.project=hanzi-e2e',
      '--filter', 'label=com.docker.compose.service=api',
    ],
    [
      'container', 'inspect', '--format',
      '{{.Id}}|{{.State.Status}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}',
      apiId,
    ],
  ])
})

for (const fixture of [
  { name: 'missing', listed: '' },
  { name: 'duplicate', listed: `${apiId}\n${'b'.repeat(64)}\n` },
  { name: 'malformed', listed: 'short-id\n' },
] as const) {
  test(`fails closed when the exact api container is ${fixture.name}`, () => {
    let calls = 0
    assert.throws(
      () => resolveExactE2EApiContainer(() => { calls += 1; return result(fixture.listed) }),
      /container lookup was not unique/u,
    )
    assert.equal(calls, 1)
  })
}

test('fails closed when inspected identity or state differs', () => {
  for (const inspection of [
    `${apiId}|exited|hanzi-e2e|api`,
    `${apiId}|running|foreign|api`,
    `${apiId}|running|hanzi-e2e|web`,
    `${'b'.repeat(64)}|running|hanzi-e2e|api`,
  ]) {
    let calls = 0
    assert.throws(() => resolveExactE2EApiContainer(() => {
      calls += 1
      return result(calls === 1 ? apiId : inspection)
    }), /container identity was invalid/u)
    assert.equal(calls, 2)
  }
})

test('executes a fixed stdin seed only in the verified container and returns two accounts', () => {
  const calls: Array<{ args: readonly string[]; input?: string }> = []
  const accounts = provisionExamTestAccounts((args, input) => {
    calls.push({ args: [...args], ...(input === undefined ? {} : { input }) })
    if (args[1] === 'ls') return result(apiId)
    if (args[1] === 'inspect') return result(`${apiId}|running|hanzi-e2e|api`)
    return result()
  })

  assert.equal(accounts.length, 2)
  assert.deepEqual(calls[2]!.args, ['container', 'exec', '-i', apiId, 'node', '--input-type=module'])
  assert.match(calls[2]!.input ?? '', /prisma\.\$transaction/u)
  assert.doesNotMatch(calls[2]!.args.join(' '), /password|exam-account-/u)
})

test('never includes container stderr, credentials, or fixture output in setup failures', () => {
  const leaked = 'Hanzi-e2e-exam-account-password-2026 exam-account-a@hanzi.e2e'
  const docker: DockerCommand = (args) => {
    if (args[1] === 'ls') return result(apiId)
    if (args[1] === 'inspect') return result(`${apiId}|running|hanzi-e2e|api`)
    return result(leaked, 1, leaked)
  }
  assert.throws(
    () => provisionExamTestAccounts(docker),
    (cause: Error) => !cause.message.includes(leaked) && /fixture setup failed/u.test(cause.message),
  )
})
