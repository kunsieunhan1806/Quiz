import cookie from '@fastify/cookie'
import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import type { FastifyInstance } from 'fastify'
import { AppError } from '../errors.js'

export async function registerSecurity(
  app: FastifyInstance,
  options: { jwtAccessSecret: string },
): Promise<void> {
  await app.register(cookie)
  await app.register(cors, { origin: false })
  await app.register(helmet)
  await app.register(jwt, { secret: options.jwtAccessSecret })
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => new AppError(429, 'RATE_LIMITED', 'Too many requests'),
  })
}
