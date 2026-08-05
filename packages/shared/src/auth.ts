import { type Static, Type } from '@sinclair/typebox'

export const RegisterInput = Type.Object({
  email: Type.String({ format: 'email', maxLength: 254 }),
  password: Type.String({ minLength: 8, maxLength: 72 }),
  displayName: Type.String({ minLength: 2, maxLength: 50 }),
})

export const LoginInput = Type.Object({
  email: Type.String({ format: 'email', maxLength: 254 }),
  password: Type.String({ minLength: 8, maxLength: 72 }),
})

export const AuthUser = Type.Object({
  id: Type.String({ format: 'uuid' }),
  email: Type.String({ format: 'email', maxLength: 254 }),
  displayName: Type.String({ minLength: 2, maxLength: 50 }),
  timezone: Type.String(),
})

export const AuthResponse = Type.Object({
  accessToken: Type.String(),
  user: AuthUser,
})

export type RegisterInput = Static<typeof RegisterInput>
export type LoginInput = Static<typeof LoginInput>
export type AuthUser = Static<typeof AuthUser>
export type AuthResponse = Static<typeof AuthResponse>
