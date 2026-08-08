import argon2 from 'argon2'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Prisma } from '../../generated/prisma/client.js'
import { AppError } from '../../errors.js'
import { AuthRepository, type PublicUser } from './auth.repository.js'

const refreshSessionLifetimeMs = 30 * 24 * 60 * 60 * 1000
const dummyPasswordHash = '$argon2id$v=19$m=65536,p=4,t=3$6lNhub8FY4EPGo4MANEbyA$HvI6ZzhylJNSZnesppgugLtA7uG2o9KtrdCssGgAXBc'

export type AuthResult = {
  accessToken: string
  refreshToken: string
  user: PublicUser
}

export class AuthService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly signAccessToken: (user: Pick<PublicUser, 'id' | 'email'>) => string,
  ) {}

  async register(input: { email: string; password: string; displayName: string }): Promise<AuthResult> {
    const email = input.email.trim().toLowerCase()
    const displayName = input.displayName.trim()
    if (!isValidDisplayName(displayName)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Request validation failed', [{ field: 'displayName' }])
    }
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id })
    const refreshToken = generateRefreshToken()
    try {
      const user = await this.repository.createUserWithRefreshSession({
        email,
        passwordHash,
        displayName,
      }, {
        familyId: randomUUID(),
        tokenHash: hashRefreshToken(refreshToken),
        expiresAt: refreshSessionExpiry(),
      })
      const publicUser = toPublicUser(user)
      return { accessToken: this.signAccessToken(principal(publicUser)), refreshToken, user: publicUser }
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError(409, 'EMAIL_TAKEN', 'Email is already registered')
      }
      throw error
    }
  }

  async login(input: { email: string; password: string }): Promise<AuthResult> {
    const user = await this.repository.findUserByEmail(input.email.trim().toLowerCase())
    const passwordMatches = await argon2.verify(user?.passwordHash ?? dummyPasswordHash, input.password)
    if (!user || !passwordMatches) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password')
    }
    return this.createSession(user)
  }

  async refresh(refreshToken: string): Promise<AuthResult> {
    const newRefreshToken = generateRefreshToken()
    const user = await this.repository.rotateRefreshSession({
      oldTokenHash: hashRefreshToken(refreshToken),
      newTokenHash: hashRefreshToken(newRefreshToken),
      expiresAt: refreshSessionExpiry(),
    })
    if (!user) {
      throw new AppError(401, 'REFRESH_REUSED', 'Refresh session is no longer valid')
    }
    const publicUser = toPublicUser(user)
    return { accessToken: this.signAccessToken(principal(publicUser)), refreshToken: newRefreshToken, user: publicUser }
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (refreshToken) {
      await this.repository.revokeRefreshSession(hashRefreshToken(refreshToken))
    }
  }

  private async createSession(user: PublicUser): Promise<AuthResult> {
    const publicUser = toPublicUser(user)
    const refreshToken = generateRefreshToken()
    await this.repository.createRefreshSession({
      userId: publicUser.id,
      familyId: randomUUID(),
      tokenHash: hashRefreshToken(refreshToken),
      expiresAt: refreshSessionExpiry(),
    })
    return { accessToken: this.signAccessToken(principal(publicUser)), refreshToken, user: publicUser }
  }
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url')
}

function refreshSessionExpiry(): Date {
  return new Date(Date.now() + refreshSessionLifetimeMs)
}

function isValidDisplayName(displayName: string): boolean {
  return displayName.length >= 2 && displayName.length <= 50
}

function principal(user: PublicUser): Pick<PublicUser, 'id' | 'email'> {
  return { id: user.id, email: user.email }
}

function toPublicUser(user: PublicUser): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    timezone: user.timezone,
  }
}
