import Fastify, { type FastifyInstance } from 'fastify'
import { registerAuthentication } from './auth.js'
import { registerErrorHandler } from './errors.js'
import { SystemClock, type Clock } from './modules/study/clock.js'
import { registerSecurity } from './plugins/security.js'

type DatabaseHealthCheck = {
  $queryRaw(query: TemplateStringsArray): Promise<unknown>
}

type AppLoggerOptions = {
  stream?: { write(message: string): void }
}

export async function buildApp(
  options: {
    logger?: boolean | AppLoggerOptions
    database?: DatabaseHealthCheck
    jwtAccessSecret?: string
    nodeEnv?: string
    clock?: Clock
  } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: 1,
    ajv: { customOptions: { removeAdditional: false } },
    logger: options.logger === false ? false : {
      ...(typeof options.logger === 'object' ? options.logger : {}),
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.body.password',
          'req.body.token',
          'req.body.questionToken',
          '*.authorization',
          '*.cookie',
          '*.password',
          '*.token',
          '*.questionToken',
        ],
        censor: '[REDACTED]',
      },
    },
    genReqId: () => crypto.randomUUID(),
  })
  registerErrorHandler(app)
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id)
    return payload
  })
  app.get('/api/health', async () => {
    const database = options.database ?? (await import('./db/prisma.js')).prisma
    await database.$queryRaw`SELECT 1`
    return { status: 'ok' as const, database: 'ok' as const }
  })
  const jwtAccessSecret = options.jwtAccessSecret ?? process.env.JWT_ACCESS_SECRET
  if (jwtAccessSecret) {
    await registerSecurity(app, { jwtAccessSecret })
    registerAuthentication(app)
    const [{ registerAuthRoutes }, { registerUserRoutes }, { registerDeckRoutes }, { registerStudyRoutes }] = await Promise.all([
      import('./modules/auth/auth.routes.js'),
      import('./modules/users/user.routes.js'),
      import('./modules/decks/deck.routes.js'),
      import('./modules/study/study.routes.js'),
    ])
    await registerAuthRoutes(app, { nodeEnv: options.nodeEnv ?? process.env.NODE_ENV ?? 'development' })
    await registerUserRoutes(app)
    await registerDeckRoutes(app)
    await registerStudyRoutes(app, {
      clock: options.clock ?? new SystemClock(),
      jwtAccessSecret,
    })
  }
  return app
}
