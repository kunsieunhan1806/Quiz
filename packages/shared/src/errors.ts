export type ApiValidationField = 'email' | 'password' | 'displayName' | 'timezone' | 'title' | 'description' | 'visibility' | 'hskLevel' | 'tags' | 'cards' | 'id' | 'version' | 'hanzi' | 'pinyin' | 'meaningVi' | 'exampleZh' | 'examplePinyin' | 'exampleVi'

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
