import { buildApp } from './app.js'
import { loadEnv } from './config/env.js'
import { prisma } from './db/prisma.js'
import { createShutdownHandler } from './shutdown.js'

const env = loadEnv()
const app = await buildApp({
  jwtAccessSecret: env.jwtAccessSecret,
  nodeEnv: env.nodeEnv,
  authRegisterRateLimitMax: env.authRegisterRateLimitMax,
  authRefreshRateLimitMax: env.authRefreshRateLimitMax,
})
const shutdown = createShutdownHandler({
  close: () => app.close(),
  disconnect: () => prisma.$disconnect(),
  setExitCode: (code) => {
    process.exitCode = code
  },
  onError: (error, signal) => {
    app.log.error({ error, signal }, 'Graceful shutdown failed')
  },
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shutdown(signal)
  })
}

await app.listen({ host: '0.0.0.0', port: env.port })
