import type { AuthResponse, AuthUser, LoginInput, RegisterInput, UpdateUserInput } from '@hanzi/shared'

export type { AuthResponse, AuthUser, LoginInput, RegisterInput, UpdateUserInput }

export class AuthApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message)
  }
}
