import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import playwrightConfig from '../../playwright.config.js'

test('disables tracing for every Playwright project, including retries', () => {
  assert.equal(playwrightConfig.use?.trace, 'off')

  for (const project of playwrightConfig.projects ?? []) {
    const projectUse = typeof project === 'object' && 'use' in project ? project.use : undefined
    assert.equal(projectUse?.trace ?? playwrightConfig.use?.trace, 'off')
  }
})

test('finds trace files recursively without flagging safe failure artifacts', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'hanzi-e2e-output-'))
  context.after(() => import('node:fs').then(({ rmSync }) => rmSync(root, { recursive: true, force: true })))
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

test('rejects trace output without serializing artifact contents', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'hanzi-e2e-output-'))
  context.after(() => import('node:fs').then(({ rmSync }) => rmSync(root, { recursive: true, force: true })))
  mkdirSync(join(root, 'test-results'), { recursive: true })
  writeFileSync(join(root, 'test-results', 'trace.zip'), 'sensitive artifact contents')
  const { assertNoTraceArtifacts } = await import('./output-safety.js')

  assert.throws(
    () => assertNoTraceArtifacts([join(root, 'test-results')]),
    (cause: Error) => cause.message === 'Playwright trace artifacts are forbidden; found 1',
  )
})

test('removes stale Playwright results and reports before a run', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'hanzi-e2e-output-'))
  context.after(() => import('node:fs').then(({ rmSync }) => rmSync(root, { recursive: true, force: true })))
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
