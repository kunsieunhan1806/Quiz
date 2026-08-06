import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { assertNoTraceArtifacts } from './output-safety.js'

export default function globalTeardown(): void {
  let cleanupError: unknown
  try {
    execFileSync('docker', [
      'compose',
      '--project-name', 'hanzi-e2e',
      '--file', 'compose.test.yaml',
      'down', '--volumes', '--remove-orphans',
    ], { cwd: process.cwd(), stdio: 'inherit' })
  } catch (cause) {
    cleanupError = cause
  }

  assertNoTraceArtifacts([
    resolve('test-results'),
    resolve('playwright-report'),
  ])
  if (cleanupError) throw cleanupError
}
