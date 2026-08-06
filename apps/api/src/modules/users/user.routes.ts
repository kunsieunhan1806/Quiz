import { AuthUser, UpdateUserInput } from '@hanzi/shared'
import type { FastifyInstance } from 'fastify'
import { Prisma } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'
import { AppError } from '../../errors.js'
import { AuthRepository } from '../auth/auth.repository.js'

export async function registerUserRoutes(app: FastifyInstance): Promise<void> {
  const repository = new AuthRepository(prisma)

  app.get('/api/v1/users/me', {
    onRequest: [app.authenticate],
    schema: { response: { 200: AuthUser } },
  }, async (request) => {
    const user = await repository.findPublicUserById(request.user.id)
    if (!user) {
      throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required')
    }
    return user
  })

  app.patch('/api/v1/users/me', {
    onRequest: [app.authenticate],
    schema: {
      body: UpdateUserInput,
      response: { 200: AuthUser },
    },
  }, async (request) => {
    const input = request.body as typeof UpdateUserInput.static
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
