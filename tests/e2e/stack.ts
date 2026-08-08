import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import {
  createBufferedSignalRelay,
  inspectDevPortOwner,
  runManagedStack,
  runWithPortOwner,
  startDockerContainerExact,
  stopDockerContainerExact,
  waitForDockerContainerHealthy,
} from './stack-lifecycle.js'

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

function docker(args: readonly string[]): string {
  const result = spawnSync('docker', args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Docker lifecycle command failed with exit code ${result.status ?? 'unknown'}`)
  }
  return result.stdout
}

async function devPortInUse(): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const server = createServer()
    server.once('error', (cause: NodeJS.ErrnoException) => {
      if (cause.code === 'EADDRINUSE') resolve(true)
      else reject(cause)
    })
    server.once('listening', () => {
      server.close((cause) => {
        if (cause) reject(cause)
        else resolve(false)
      })
    })
    server.listen({ host: '127.0.0.1', port: 8080, exclusive: true })
  })
}

const ipcSignalRelay = createBufferedSignalRelay()
const handleIpcMessage = (message: unknown): void => {
  if (!message || typeof message !== 'object') return
  const candidate = message as { type?: unknown; signal?: unknown }
  if (
    candidate.type !== 'hanzi-e2e-stack-shutdown'
    || (candidate.signal !== 'SIGINT' && candidate.signal !== 'SIGTERM')
  ) return
  ipcSignalRelay.receive(candidate.signal)
}
process.on('message', handleIpcMessage)

const owner = await inspectDevPortOwner({ portInUse: devPortInUse, docker })
let postRunCleaned = false
const cleanupAfterRun = (): void => {
  if (postRunCleaned) return
  postRunCleaned = true
  down()
}

const exitCode = await runWithPortOwner({
  owner,
  run: async () => {
    down()
    const stack = spawn('docker', [
      ...composePrefix,
      'up', '--build', '--force-recreate', '--abort-on-container-failure', 'web',
    ], { cwd: process.cwd(), stdio: 'inherit' })

    return runManagedStack({
      child: stack,
      cleanup: cleanupAfterRun,
      registerSignal: (signal, handler) => {
        process.once(signal, handler)
        ipcSignalRelay.register(signal, () => {
          if (process.connected) process.send({ type: 'hanzi-e2e-stack-shutdown-ack', signal })
          handler()
        })
      },
    })
  },
  cleanup: cleanupAfterRun,
  stopContainer: (id) => { stopDockerContainerExact(id, docker) },
  startContainer: (id) => { startDockerContainerExact(id, docker) },
  waitHealthy: async (id) => { await waitForDockerContainerHealthy({ id, docker }) },
})
ipcSignalRelay.clear()
process.removeListener('message', handleIpcMessage)
if (process.connected) process.disconnect()
process.exitCode = exitCode
