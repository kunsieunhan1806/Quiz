import { type Static, Type } from '@sinclair/typebox'

export const authConstraints = {
  emailMaxLength: 254,
  passwordMinLength: 8,
  passwordMaxLength: 72,
  displayNameMinLength: 2,
  displayNameMaxLength: 50,
} as const

export const RegisterInput = Type.Object({
  email: Type.String({ format: 'email', maxLength: authConstraints.emailMaxLength }),
  password: Type.String({ minLength: authConstraints.passwordMinLength, maxLength: authConstraints.passwordMaxLength }),
  displayName: Type.String({ minLength: authConstraints.displayNameMinLength, maxLength: authConstraints.displayNameMaxLength }),
})

export const LoginInput = Type.Object({
  email: Type.String({ format: 'email', maxLength: authConstraints.emailMaxLength }),
  password: Type.String({ minLength: authConstraints.passwordMinLength, maxLength: authConstraints.passwordMaxLength }),
})

export const AuthUser = Type.Object({
  id: Type.String({ format: 'uuid' }),
  email: Type.String({ format: 'email', maxLength: authConstraints.emailMaxLength }),
  displayName: Type.String({ minLength: authConstraints.displayNameMinLength, maxLength: authConstraints.displayNameMaxLength }),
  timezone: Type.String(),
})

export const AuthResponse = Type.Object({
  accessToken: Type.String(),
  user: AuthUser,
})

export const UpdateUserInput = Type.Partial(Type.Object({
  displayName: Type.String({
    minLength: authConstraints.displayNameMinLength,
    maxLength: authConstraints.displayNameMaxLength,
  }),
  timezone: Type.String({ minLength: 1, maxLength: 100 }),
}, { additionalProperties: false }))

export type RegisterInput = Static<typeof RegisterInput>
export type LoginInput = Static<typeof LoginInput>
export type AuthUser = Static<typeof AuthUser>
export type AuthResponse = Static<typeof AuthResponse>
export type UpdateUserInput = Static<typeof UpdateUserInput>
