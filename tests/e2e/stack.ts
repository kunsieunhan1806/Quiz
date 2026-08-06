import { spawn, spawnSync } from 'node:child_process'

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

let forwardedSignal: NodeJS.Signals | undefined
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    forwardedSignal = signal
    stack.kill(signal)
  })
}

let exitCode: number | null = null
try {
  exitCode = await new Promise<number | null>((resolve, reject) => {
    stack.once('error', reject)
    stack.once('exit', resolve)
  })
  process.exitCode = forwardedSignal ? 0 : exitCode ?? 1
} finally {
  if (forwardedSignal || exitCode !== 0) down()
}
