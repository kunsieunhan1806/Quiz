import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import test from 'node:test'
import playwrightConfig from '../../playwright.config.js'

test('disables tracing for every Playwright project, including retries', () => {
  assert.equal(playwrightConfig.use?.trace, 'off')

  for (const project of playwrightConfig.projects ?? []) {
    const projectUse = typeof project === 'object' && 'use' in project ? project.use : undefined
    assert.equal(projectUse?.trace ?? playwrightConfig.use?.trace, 'off')
  }
})

test('uses an artifact-free reporter when CI enables retries', async () => {
  const previous = process.env.CI
  process.env.CI = '1'
  try {
    const { default: ciConfig } = await import(`../../playwright.config.js?ci-output-safety=${Date.now()}`)
    assert.equal(ciConfig.reporter, 'line')
  } finally {
    if (previous === undefined) delete process.env.CI
    else process.env.CI = previous
  }
})

test('finds trace files recursively without flagging safe failure artifacts', async () => {
  await withTaskLocalOutput(async (root) => {
    const nested = join(root, 'test-results', 'case')
    mkdirSync(nested, { recursive: true })
    for (const name of ['trace.zip', 'opaque-hash.zip', 'network.trace', 'failure.png', 'video.webm']) {
      writeFileSync(join(nested, name), name)
    }
    const { findTraceArtifacts } = await import('./output-safety.js')

    assert.deepEqual(
      findTraceArtifacts([join(root, 'test-results')]).map((path) => path.replaceAll('\\', '/')).sort(),
      [join(nested, 'network.trace'), join(nested, 'opaque-hash.zip'), join(nested, 'trace.zip')]
        .map((path) => path.replaceAll('\\', '/')).sort(),
    )
  })
})

test('rejects trace output without serializing artifact contents', async () => {
  await withTaskLocalOutput(async (root) => {
    mkdirSync(join(root, 'test-results'), { recursive: true })
    writeFileSync(join(root, 'test-results', 'trace.zip'), 'sensitive artifact contents')
    const { assertNoTraceArtifacts } = await import('./output-safety.js')

    assert.throws(
      () => assertNoTraceArtifacts([join(root, 'test-results')]),
      (cause: Error) => cause.message === 'Playwright trace artifacts are forbidden; found 1',
    )
  })
})

test('removes stale Playwright results and reports before a run', async () => {
  await withTaskLocalOutput(async (root) => {
    mkdirSync(join(root, 'test-results'), { recursive: true })
    mkdirSync(join(root, 'playwright-report'), { recursive: true })
    writeFileSync(join(root, 'keep.txt'), 'unrelated')
    const { clearPlaywrightOutputs } = await import('./output-safety.js')

    clearPlaywrightOutputs(root)

    const { existsSync } = await import('node:fs')
    assert.equal(existsSync(join(root, 'test-results')), false)
    assert.equal(existsSync(join(root, 'playwright-report')), false)
    assert.equal(existsSync(join(root, 'keep.txt')), true)
  })
})

async function withTaskLocalOutput<T>(run: (root: string) => Promise<T> | T): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'hanzi-task-9-output-'))
  const resolvedRoot = realpathSync(root)
  const relativeToTemp = relative(resolve(tmpdir()), resolvedRoot)
  assert.equal(isAbsolute(relativeToTemp) || relativeToTemp === '..' || relativeToTemp.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`), false)
  try {
    return await run(resolvedRoot)
  } finally {
    rmSync(resolvedRoot, { recursive: true, force: true })
  }
}

test('accepts exactly one passed Playwright status file and no report tree', async () => {
  await withTaskLocalOutput(async (root) => {
    mkdirSync(join(root, 'test-results'), { recursive: true })
    writeFileSync(join(root, 'test-results', '.last-run.json'), JSON.stringify({ status: 'passed', failedTests: [] }))
    const { assertPlaywrightOutputSafe } = await import('./output-safety.js')

    assert.doesNotThrow(() => assertPlaywrightOutputSafe(root))
  })
})

test('rejects every extra Playwright artifact classification without echoing names or contents', async () => {
  for (const fixture of [
    ['test-results/case/failure.png', 'screenshot secret'],
    ['test-results/case/video.webm', 'video secret'],
    ['test-results/case/trace.zip', 'trace secret'],
    ['test-results/arbitrary.txt', 'arbitrary secret'],
    ['playwright-report/index.html', 'report secret'],
  ] as const) {
    await withTaskLocalOutput(async (root) => {
      mkdirSync(join(root, 'test-results'), { recursive: true })
      writeFileSync(join(root, 'test-results', '.last-run.json'), JSON.stringify({ status: 'passed', failedTests: [] }))
      const fixturePath = join(root, ...fixture[0].split('/'))
      mkdirSync(resolve(fixturePath, '..'), { recursive: true })
      writeFileSync(fixturePath, fixture[1])
      const { assertPlaywrightOutputSafe } = await import('./output-safety.js')

      assert.throws(
        () => assertPlaywrightOutputSafe(root),
        (cause: Error) => cause.message === 'Playwright output safety audit rejected unexpected artifacts'
          && !cause.message.includes(fixture[0])
          && !cause.message.includes(fixture[1]),
      )
    })
  }
})

test('rejects missing, malformed, failed, or nonempty Playwright status without echoing serialized data', async () => {
  for (const contents of [
    null,
    'STUDY_TEST_CLOCK_SECRET=malformed',
    JSON.stringify({ status: 'failed', failedTests: [] }),
    JSON.stringify({ status: 'passed', failedTests: ['private-test-id'] }),
  ]) {
    await withTaskLocalOutput(async (root) => {
      mkdirSync(join(root, 'test-results'), { recursive: true })
      if (contents !== null) writeFileSync(join(root, 'test-results', '.last-run.json'), contents)
      const { assertPlaywrightOutputSafe } = await import('./output-safety.js')

      assert.throws(
        () => assertPlaywrightOutputSafe(root),
        (cause: Error) => cause.message === 'Playwright status file was not a clean passed run'
          && !cause.message.includes(contents ?? 'missing'),
      )
    })
  }
})
