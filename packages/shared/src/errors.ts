export type ApiValidationField = 'email' | 'password' | 'displayName' | 'timezone'

export type ApiValidationDetail = {
  field: ApiValidationField
}

export type ApiErrorEnvelope = {
  error: {
    code: string
    message: string
    details: ApiValidationDetail[] | null
    requestId: string
  }
}
