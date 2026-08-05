import { Type } from '@sinclair/typebox'
import type { FastifyInstance } from 'fastify'
import { Prisma } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'
import { AppError } from '../../errors.js'
import { AuthRepository } from '../auth/auth.repository.js'

const updateUserBody = Type.Partial(Type.Object({
  displayName: Type.String({ minLength: 2, maxLength: 50 }),
  timezone: Type.String({ minLength: 1, maxLength: 100 }),
}))

export async function registerUserRoutes(app: FastifyInstance): Promise<void> {
  const repository = new AuthRepository(prisma)

  app.get('/api/v1/users/me', { onRequest: [app.authenticate] }, async (request) => {
    const user = await repository.findPublicUserById(request.user.id)
    if (!user) {
      throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required')
    }
    return user
  })

  app.patch('/api/v1/users/me', {
    onRequest: [app.authenticate],
    schema: { body: updateUserBody },
  }, async (request) => {
    const input = request.body as { displayName?: string; timezone?: string }
    const displayName = input.displayName?.trim()
    if (displayName !== undefined && !isValidDisplayName(displayName)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Request validation failed')
    }
    if (input.timezone && !isIanaTimezone(input.timezone)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Request validation failed')
    }
    try {
      return await repository.updatePublicUser(request.user.id, {
        displayName,
        timezone: input.timezone,
      })
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required')
      }
      throw error
    }
  })
}

function isIanaTimezone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone })
    return true
  } catch {
    return false
  }
}

function isValidDisplayName(displayName: string): boolean {
  return displayName.length >= 2 && displayName.length <= 50
}
