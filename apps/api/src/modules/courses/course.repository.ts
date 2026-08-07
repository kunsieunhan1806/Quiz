import type { PrismaClient } from '../../generated/prisma/client.js'

export class CourseRepository {
  constructor(private readonly client: PrismaClient) {}

  findUser(userId: string): Promise<{ id: string } | null> {
    return this.client.user.findUnique({
      where: { id: userId },
      select: { id: true },
    })
  }
}
