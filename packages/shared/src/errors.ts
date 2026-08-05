export type ApiErrorEnvelope = {
  error: {
    code: string
    message: string
    details: unknown
    requestId: string
  }
}
