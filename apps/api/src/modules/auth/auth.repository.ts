import type { Prisma, PrismaClient } from '../../generated/prisma/client.js'

export type PublicUser = {
  id: string
  email: string
  displayName: string
  timezone: string
}

type StoredUser = PublicUser & { passwordHash: string }

export class AuthRepository {
  constructor(private readonly database: PrismaClient) {}

  async createUserWithRefreshSession(data: {
    email: string
    passwordHash: string
    displayName: string
  }, session: {
    familyId: string
    tokenHash: string
    expiresAt: Date
  }): Promise<PublicUser> {
    return this.database.$transaction(async (transaction) => {
      const user = await transaction.user.create({ data, select: publicUserSelect })
      await transaction.refreshSession.create({ data: { ...session, userId: user.id } })
      return user
    })
  }

  async findUserByEmail(email: string): Promise<StoredUser | null> {
    return this.database.user.findUnique({
      where: { email },
      select: { ...publicUserSelect, passwordHash: true },
    })
  }

  async findPublicUserById(id: string): Promise<PublicUser | null> {
    return this.database.user.findUnique({ where: { id }, select: publicUserSelect })
  }

  async updatePublicUser(
    id: string,
    data: { displayName?: string; timezone?: string },
  ): Promise<PublicUser> {
    return this.database.user.update({ where: { id }, data, select: publicUserSelect })
  }

  async createRefreshSession(data: {
    userId: string
    familyId: string
    tokenHash: string
    expiresAt: Date
  }): Promise<void> {
    await this.database.refreshSession.create({ data })
  }

  async rotateRefreshSession(data: {
    oldTokenHash: string
    newTokenHash: string
    expiresAt: Date
  }): Promise<PublicUser | null> {
    return this.database.$transaction(async (transaction) => {
      const session = await transaction.refreshSession.findUnique({
        where: { tokenHash: data.oldTokenHash },
        include: { user: { select: publicUserSelect } },
      })
      if (!session) {
        return null
      }

      const revokedAt = new Date()
      if (session.revokedAt || session.expiresAt <= revokedAt) {
        await revokeActiveFamily(transaction, session.familyId, revokedAt)
        return null
      }

      const revoked = await transaction.refreshSession.updateMany({
        where: { id: session.id, revokedAt: null },
        data: { revokedAt },
      })
      if (revoked.count !== 1) {
        await revokeActiveFamily(transaction, session.familyId, revokedAt)
        return null
      }

      await transaction.refreshSession.create({
        data: {
          userId: session.userId,
          familyId: session.familyId,
          tokenHash: data.newTokenHash,
          expiresAt: data.expiresAt,
        },
      })
      return session.user
    })
  }

  async revokeRefreshSession(tokenHash: string): Promise<void> {
    await this.database.refreshSession.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    })
  }
}

const publicUserSelect = {
  id: true,
  email: true,
  displayName: true,
  timezone: true,
} as const

async function revokeActiveFamily(
  transaction: Prisma.TransactionClient,
  familyId: string,
  revokedAt: Date,
): Promise<void> {
  await transaction.refreshSession.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt },
  })
}
