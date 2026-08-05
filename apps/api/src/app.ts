import Fastify, { type FastifyInstance } from 'fastify'

type DatabaseHealthCheck = {
  $queryRaw(query: TemplateStringsArray): Promise<unknown>
}

export async function buildApp(
  options: { logger?: boolean; database?: DatabaseHealthCheck } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? true,
    genReqId: () => crypto.randomUUID(),
  })
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id)
    return payload
  })
  app.get('/api/health', async () => {
    const database = options.database ?? (await import('./db/prisma.js')).prisma
    await database.$queryRaw`SELECT 1`
    return { status: 'ok' as const, database: 'ok' as const }
  })
  return app
}
