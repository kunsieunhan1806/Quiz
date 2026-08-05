import type { FastifyInstance, FastifyRequest } from 'fastify'
import { AppError } from './errors.js'

declare module '@fastify/jwt' {
  interface FastifyJWT {
    user: { id: string; email: string }
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate(request: FastifyRequest): Promise<void>
  }
}

export function registerAuthentication(app: FastifyInstance): void {
  app.decorate('authenticate', async (request: FastifyRequest) => {
    try {
      await request.jwtVerify()
    } catch {
      throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required')
    }
  })
}
