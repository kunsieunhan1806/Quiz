import { Type } from '@sinclair/typebox'
import type { FastifyInstance } from 'fastify'
import { AppError } from '../../errors.js'
import { prisma } from '../../db/prisma.js'
import { AuthRepository } from './auth.repository.js'
import { AuthService } from './auth.service.js'

const registerBody = Type.Object({
  email: Type.String({ format: 'email', maxLength: 254 }),
  password: Type.String({ minLength: 8, maxLength: 72 }),
  displayName: Type.String({ minLength: 2, maxLength: 50 }),
})

const loginBody = Type.Object({
  email: Type.String({ format: 'email', maxLength: 254 }),
  password: Type.String({ minLength: 8, maxLength: 72 }),
})

const cookieMaxAge = 30 * 24 * 60 * 60

export async function registerAuthRoutes(
  app: FastifyInstance,
  options: { nodeEnv: string; registerRateLimitMax: number; refreshRateLimitMax: number },
): Promise<void> {
  const service = new AuthService(
    new AuthRepository(prisma),
    (user) => app.jwt.sign(user, { expiresIn: '15m' }),
  )
  const refreshCookie = {
    path: '/api/v1/auth',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: options.nodeEnv === 'production',
    maxAge: cookieMaxAge,
  }

  app.post('/api/v1/auth/register', {
    schema: { body: registerBody },
    config: { rateLimit: { max: options.registerRateLimitMax, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    const result = await service.register(request.body as typeof registerBody.static)
    reply.setCookie('hanzi_refresh', result.refreshToken, refreshCookie)
    return reply.code(201).send({ accessToken: result.accessToken, user: result.user })
  })

  app.post('/api/v1/auth/login', {
    schema: { body: loginBody },
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    const result = await service.login(request.body as typeof loginBody.static)
    reply.setCookie('hanzi_refresh', result.refreshToken, refreshCookie)
    return { accessToken: result.accessToken, user: result.user }
  })

  app.post('/api/v1/auth/refresh', {
    config: { rateLimit: { max: options.refreshRateLimitMax, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const refreshToken = request.cookies.hanzi_refresh
    if (!refreshToken) {
      throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required')
    }
    const result = await service.refresh(refreshToken)
    reply.setCookie('hanzi_refresh', result.refreshToken, refreshCookie)
    return { accessToken: result.accessToken, user: result.user }
  })

  app.post('/api/v1/auth/logout', async (request, reply) => {
    await service.logout(request.cookies.hanzi_refresh)
    reply.clearCookie('hanzi_refresh', refreshCookie)
    return reply.code(204).send()
  })
}
