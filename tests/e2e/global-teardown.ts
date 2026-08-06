import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { assertNoTraceArtifacts } from './output-safety.js'
import { inspectE2EStack } from './stack-health.js'

export type GlobalTeardownSteps = {
  inspect: () => void
  verifyOutput: () => void
  cleanup: () => void
}

export function cleanupE2EStack(): void {
  execFileSync('docker', [
    'compose',
    '--project-name', 'hanzi-e2e',
    '--file', 'compose.test.yaml',
    'down', '--volumes', '--remove-orphans',
  ], { cwd: process.cwd(), stdio: 'inherit' })
}

export function runGlobalTeardown(overrides: Partial<GlobalTeardownSteps> = {}): void {
  const steps: GlobalTeardownSteps = {
    inspect: inspectE2EStack,
    verifyOutput: () => assertNoTraceArtifacts([
      resolve('test-results'),
      resolve('playwright-report'),
    ]),
    cleanup: cleanupE2EStack,
    ...overrides,
  }
  let firstFailure: unknown
  let hasFirstFailure = false
  let cleanupFailure: unknown
  let hasCleanupFailure = false
  try {
    steps.inspect()
    steps.verifyOutput()
  } catch (cause) {
    firstFailure = cause
    hasFirstFailure = true
  } finally {
    try {
      steps.cleanup()
    } catch (cause) {
      cleanupFailure = cause
      hasCleanupFailure = true
    }
  }

  if (hasFirstFailure && hasCleanupFailure) {
    throw new AggregateError(
      [firstFailure, cleanupFailure],
      'E2E teardown inspection and cleanup both failed',
      { cause: firstFailure },
    )
  }
  if (hasFirstFailure) throw firstFailure
  if (hasCleanupFailure) throw cleanupFailure
}

export default function globalTeardown(): void {
  runGlobalTeardown()
}
