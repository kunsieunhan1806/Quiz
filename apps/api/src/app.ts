import Fastify, { type FastifyInstance } from 'fastify'

export async function buildApp(
  options: { logger?: boolean } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? true,
    genReqId: () => crypto.randomUUID(),
  })
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id)
    return payload
  })
  app.get('/api/health', async () => ({ status: 'ok' as const }))
  return app
}
