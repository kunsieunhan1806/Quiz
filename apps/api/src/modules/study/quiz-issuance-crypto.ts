import { CreateDeckQuizResult, type CreateDeckQuizResult as CreateDeckQuizResultValue } from '@hanzi/shared'
import { FormatRegistry } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto'

export type QuizIssuanceCryptoContext = {
  jwtAccessSecret: string
  userId: string
  sessionId: string
  idempotencyKey: string
  requestHash: string
}

export type QuizIssuanceEncryptedResponse = {
  responseCiphertext: Buffer
  responseNonce: Buffer
  responseTag: Buffer
}

const salt = Buffer.from('hanzi-study-quiz-issuance-salt:v1', 'utf8')
const info = Buffer.from('hanzi-study-quiz-issuance-response:v1', 'utf8')
const nonceLength = 12
const authenticationTagLength = 16

if (!FormatRegistry.Has('uuid')) {
  FormatRegistry.Set('uuid', (value) => (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  ))
}

export function encryptQuizIssuanceResponse(
  response: CreateDeckQuizResultValue,
  context: QuizIssuanceCryptoContext,
): QuizIssuanceEncryptedResponse {
  if (!Value.Check(CreateDeckQuizResult, response)) throw new TypeError('Quiz issuance response is invalid')
  const responseNonce = randomBytes(nonceLength)
  const cipher = createCipheriv(
    'aes-256-gcm',
    deriveKey(context.jwtAccessSecret),
    responseNonce,
    { authTagLength: authenticationTagLength },
  )
  cipher.setAAD(buildAad(context))
  const responseCiphertext = Buffer.concat([
    cipher.update(JSON.stringify(response), 'utf8'),
    cipher.final(),
  ])
  return {
    responseCiphertext,
    responseNonce,
    responseTag: cipher.getAuthTag(),
  }
}

export function decryptQuizIssuanceResponse(
  encrypted: QuizIssuanceEncryptedResponse,
  context: QuizIssuanceCryptoContext,
): CreateDeckQuizResultValue {
  if (
    encrypted.responseNonce.length !== nonceLength
    || encrypted.responseTag.length !== authenticationTagLength
  ) {
    throw new TypeError(
      'Quiz issuance encryption parameters must use a 12-byte nonce and 16-byte authentication tag',
    )
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    deriveKey(context.jwtAccessSecret),
    encrypted.responseNonce,
    { authTagLength: authenticationTagLength },
  )
  decipher.setAAD(buildAad(context))
  decipher.setAuthTag(encrypted.responseTag)
  const plaintext = Buffer.concat([
    decipher.update(encrypted.responseCiphertext),
    decipher.final(),
  ]).toString('utf8')
  const parsed: unknown = JSON.parse(plaintext)
  if (!Value.Check(CreateDeckQuizResult, parsed)) throw new TypeError('Stored quiz issuance response is invalid')
  return parsed
}

function deriveKey(jwtAccessSecret: string): Buffer {
  return Buffer.from(hkdfSync(
    'sha256',
    Buffer.from(jwtAccessSecret, 'utf8'),
    salt,
    info,
    32,
  ))
}

function buildAad(context: QuizIssuanceCryptoContext): Buffer {
  return Buffer.from([
    'hanzi-study-quiz-issuance-aad:v1',
    context.userId,
    context.sessionId,
    context.idempotencyKey,
    context.requestHash,
  ].join('\0'), 'utf8')
}
