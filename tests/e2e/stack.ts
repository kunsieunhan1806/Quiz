import { spawn, spawnSync } from 'node:child_process'
import { runManagedStack } from './stack-lifecycle.js'

const composePrefix = [
  'compose',
  '--project-name', 'hanzi-e2e',
  '--file', 'compose.test.yaml',
]
const downArgs = [...composePrefix, 'down', '--volumes', '--remove-orphans']

function down(): void {
  const result = spawnSync('docker', downArgs, { cwd: process.cwd(), stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`E2E Compose cleanup failed with exit code ${result.status ?? 'unknown'}`)
}

down()

const stack = spawn('docker', [
  ...composePrefix,
  'up', '--build', '--force-recreate', '--abort-on-container-failure', 'web',
], { cwd: process.cwd(), stdio: 'inherit' })

process.exitCode = await runManagedStack({
  child: stack,
  cleanup: down,
  registerSignal: (signal, handler) => { process.once(signal, handler) },
})
