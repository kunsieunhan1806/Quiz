import type { CreateDeckQuizResult } from '@hanzi/shared'
import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  decryptQuizIssuanceResponse,
  encryptQuizIssuanceResponse,
  type QuizIssuanceCryptoContext,
  type QuizIssuanceEncryptedResponse,
} from './quiz-issuance-crypto.js'

const knownToken = 'knownQuizTokenValueThatIsExactly43CharsABCD'
const response: CreateDeckQuizResult = {
  questions: [{
    questionId: '00000000-0000-4000-8000-000000000001',
    questionToken: knownToken,
    type: 'HANZI_TO_MEANING',
    prompt: '“你” có nghĩa là gì?',
    options: [
      { id: '00000000-0000-4000-8000-000000000002', label: 'bạn' },
      { id: '00000000-0000-4000-8000-000000000003', label: 'tôi' },
    ],
  }],
}
const context: QuizIssuanceCryptoContext = {
  jwtAccessSecret: 'test-secret-that-is-at-least-thirty-two-characters-long',
  userId: '00000000-0000-4000-8000-000000000011',
  sessionId: '00000000-0000-4000-8000-000000000012',
  idempotencyKey: '00000000-0000-4000-8000-000000000013',
  requestHash: 'a'.repeat(64),
}

describe('quiz issuance response encryption', () => {
  it('round-trips the exact public response with a 12-byte nonce and 16-byte tag', () => {
    const encrypted = encryptQuizIssuanceResponse(response, context)

    expect(decryptQuizIssuanceResponse(encrypted, context)).toEqual(response)
    expect(encrypted.responseNonce).toHaveLength(12)
    expect(encrypted.responseTag).toHaveLength(16)
  })

  it.each([
    ['11-byte nonce', 'responseNonce', 11],
    ['13-byte nonce', 'responseNonce', 13],
    ['4-byte tag', 'responseTag', 4],
    ['8-byte tag', 'responseTag', 8],
    ['12-byte tag', 'responseTag', 12],
    ['15-byte tag', 'responseTag', 15],
    ['17-byte tag', 'responseTag', 17],
  ] as const)('rejects a %s before decryption', (_description, field, length) => {
    const encrypted = resizeField(encryptQuizIssuanceResponse(response, context), field, length)

    expect(() => decryptQuizIssuanceResponse(encrypted, context)).toThrowError(
      new TypeError('Quiz issuance encryption parameters must use a 12-byte nonce and 16-byte authentication tag'),
    )
  })

  it('uses a fresh nonce and ciphertext for each encryption', () => {
    const first = encryptQuizIssuanceResponse(response, context)
    const second = encryptQuizIssuanceResponse(response, context)

    expect(first.responseNonce.equals(second.responseNonce)).toBe(false)
    expect(first.responseCiphertext.equals(second.responseCiphertext)).toBe(false)
  })

  it('does not persist the known plaintext question token in any encrypted field', () => {
    const encrypted = encryptQuizIssuanceResponse(response, context)
    const tokenBytes = Buffer.from(knownToken, 'utf8')

    expect(encrypted.responseCiphertext.includes(tokenBytes)).toBe(false)
    expect(encrypted.responseNonce.includes(tokenBytes)).toBe(false)
    expect(encrypted.responseTag.includes(tokenBytes)).toBe(false)
    expect(JSON.stringify(encrypted)).not.toContain(knownToken)
  })

  it.each([
    ['ciphertext', (encrypted: QuizIssuanceEncryptedResponse) => flipFirstBit(encrypted, 'responseCiphertext')],
    ['tag', (encrypted: QuizIssuanceEncryptedResponse) => flipFirstBit(encrypted, 'responseTag')],
  ] as const)('rejects a one-bit %s change', (_field, tamper) => {
    const encrypted = encryptQuizIssuanceResponse(response, context)

    expect(() => decryptQuizIssuanceResponse(tamper(encrypted), context)).toThrow()
  })

  it('rejects a different authenticated context', () => {
    const encrypted = encryptQuizIssuanceResponse(response, context)

    expect(() => decryptQuizIssuanceResponse(encrypted, {
      ...context,
      sessionId: '00000000-0000-4000-8000-000000000099',
    })).toThrow()
  })

  it('rejects a different JWT access secret', () => {
    const encrypted = encryptQuizIssuanceResponse(response, context)

    expect(() => decryptQuizIssuanceResponse(encrypted, {
      ...context,
      jwtAccessSecret: 'another-secret-that-is-at-least-thirty-two-characters',
    })).toThrow()
  })

  it('cannot decrypt ciphertext produced with another HKDF info domain', () => {
    const encryptedWithWrongDomain = independentlyEncrypt(
      response,
      context,
      'hanzi-study-quiz-token:v1',
    )

    expect(() => decryptQuizIssuanceResponse(encryptedWithWrongDomain, context)).toThrow()
  })

  it('rejects authenticated plaintext that does not satisfy CreateDeckQuizResult', () => {
    const encryptedInvalidDto = independentlyEncrypt(
      { questions: [{ ...response.questions[0], correctOptionId: response.questions[0].options[0].id }] },
      context,
      'hanzi-study-quiz-issuance-response:v1',
    )

    expect(() => decryptQuizIssuanceResponse(encryptedInvalidDto, context)).toThrow()
  })
})

function flipFirstBit(
  encrypted: QuizIssuanceEncryptedResponse,
  field: 'responseCiphertext' | 'responseTag',
): QuizIssuanceEncryptedResponse {
  const changed = Buffer.from(encrypted[field])
  changed[0] ^= 1
  return { ...encrypted, [field]: changed }
}

function resizeField(
  encrypted: QuizIssuanceEncryptedResponse,
  field: 'responseNonce' | 'responseTag',
  length: number,
): QuizIssuanceEncryptedResponse {
  const current = encrypted[field]
  const resized = length <= current.length
    ? Buffer.from(current.subarray(0, length))
    : Buffer.concat([current, Buffer.alloc(length - current.length)])
  return { ...encrypted, [field]: resized }
}

function independentlyEncrypt(
  value: unknown,
  input: QuizIssuanceCryptoContext,
  info: string,
): QuizIssuanceEncryptedResponse {
  const key = Buffer.from(hkdfSync(
    'sha256',
    Buffer.from(input.jwtAccessSecret, 'utf8'),
    Buffer.from('hanzi-study-quiz-issuance-salt:v1', 'utf8'),
    Buffer.from(info, 'utf8'),
    32,
  ))
  const responseNonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, responseNonce)
  cipher.setAAD(Buffer.from([
    'hanzi-study-quiz-issuance-aad:v1', input.userId, input.sessionId,
    input.idempotencyKey, input.requestHash,
  ].join('\0'), 'utf8'))
  const responseCiphertext = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ])
  return { responseCiphertext, responseNonce, responseTag: cipher.getAuthTag() }
}
