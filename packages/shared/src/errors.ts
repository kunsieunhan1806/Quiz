export type ApiValidationField =
  | 'email' | 'password' | 'displayName' | 'timezone'
  | 'title' | 'description' | 'visibility' | 'hskLevel' | 'tags' | 'cards' | 'id' | 'version'
  | 'hanzi' | 'pinyin' | 'meaningVi' | 'exampleZh' | 'examplePinyin' | 'exampleVi'
  | 'deckId' | 'cardId' | 'sessionId' | 'mode' | 'rating' | 'completedItems' | 'limit'
  | 'questionCount' | 'questionToken' | 'selectedOptionId' | 'revision' | 'attemptId' | 'questionIndex' | 'idempotency-key'
  | 'character' | 'strokeCount' | 'mistakes' | 'hints' | 'completed'
  | 'courseId' | 'lessonId' | 'stepId' | 'checkpointId' | 'expectedRevision' | 'score' | 'state'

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
