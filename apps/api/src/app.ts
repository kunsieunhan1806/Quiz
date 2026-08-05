import Fastify, { type FastifyInstance } from 'fastify'
import { prisma } from './db/prisma.js'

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
  const database = options.database ?? prisma
  app.get('/api/health', async () => {
    await database.$queryRaw`SELECT 1`
    return { status: 'ok' as const, database: 'ok' as const }
  })
  return app
}
