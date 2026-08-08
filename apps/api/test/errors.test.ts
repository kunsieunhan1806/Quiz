import { describe, expect, it } from 'vitest'
import { safeValidationDetails } from '../src/errors.js'
import { buildApp } from '../src/app.js'

describe('safeValidationDetails', () => {
  it('keeps only allowlisted field identifiers from Fastify validation errors', () => {
    expect(safeValidationDetails([
      { instancePath: '/password', message: 'must NOT have fewer than 8 characters', params: { limit: 8 } },
      { instancePath: '/unknown', message: 'must match schema', params: { value: 'secret' } },
      { instancePath: '', message: 'must have required property', params: { missingProperty: 'email' } },
      { instancePath: '/deckId', message: 'must match format', params: { format: 'uuid' } },
      { instancePath: '/cardId', message: 'must match format', params: { format: 'uuid' } },
      { instancePath: '/sessionId', message: 'must match format', params: { format: 'uuid' } },
      { instancePath: '/mode', message: 'must equal constant', params: { allowedValue: 'secret' } },
      { instancePath: '/rating', message: 'must equal constant', params: { allowedValue: 'secret' } },
      { instancePath: '/completedItems', message: 'must be integer', params: { type: 'integer' } },
      { instancePath: '/limit', message: 'must be <= 100', params: { limit: 100 } },
      { instancePath: '/questionCount', message: 'must be integer', params: { type: 'integer' } },
      { instancePath: '/questionToken', message: 'must be string', params: { type: 'string' } },
      { instancePath: '/selectedOptionId', message: 'must match format', params: { format: 'uuid' } },
      { instancePath: '/idempotency-key', message: 'must match format', params: { format: 'uuid' } },
      { instancePath: '/character', message: 'must match secret pattern', params: { pattern: 'secret-pattern' } },
      { instancePath: '/strokeCount', message: 'must be <= secret limit', params: { limit: 64 } },
      { instancePath: '/mistakes', message: 'must be <= secret limit', params: { limit: 200 } },
      { instancePath: '/hints', message: 'must be <= secret limit', params: { limit: 50 } },
      { instancePath: '', message: 'must have required property', params: { missingProperty: 'completed', value: 'secret-value' } },
    ])).toEqual([
      { field: 'password' }, { field: 'email' }, { field: 'deckId' }, { field: 'cardId' },
      { field: 'sessionId' }, { field: 'mode' }, { field: 'rating' }, { field: 'completedItems' },
      { field: 'limit' }, { field: 'questionCount' }, { field: 'questionToken' },
      { field: 'selectedOptionId' }, { field: 'idempotency-key' },
      { field: 'character' }, { field: 'strokeCount' }, { field: 'mistakes' },
      { field: 'hints' }, { field: 'completed' },
    ])
  })

  it('never returns validation messages, values, or schema parameters', () => {
    const details = safeValidationDetails([
      {
        instancePath: '/character',
        message: 'must equal private value',
        params: { allowedValue: 'private-value', pattern: 'private-pattern' },
      },
    ])

    expect(details).toEqual([{ field: 'character' }])
    expect(JSON.stringify(details)).not.toMatch(/private|pattern|message|value/i)
  })
})

describe('safe Fastify client errors', () => {
  it('maps malformed JSON without echoing parser or body details', async () => {
    const app = await buildApp({ logger: false, database: { $queryRaw: async () => [] } })
    app.post('/test-body', async () => ({ ok: true }))
    const response = await app.inject({ method: 'POST', url: '/test-body', headers: { 'content-type': 'application/json' }, payload: '{"password":"secret",' })
    await app.close()

    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({ code: 'MALFORMED_JSON', message: 'Malformed JSON body', details: null, requestId: expect.any(String) })
    expect(response.body).not.toContain('secret')
    expect(response.body).not.toContain('Unexpected')
  })

  it('maps an oversized body to a stable 413 envelope', async () => {
    const app = await buildApp({ logger: false, database: { $queryRaw: async () => [] } })
    app.post('/test-body', async () => ({ ok: true }))
    const response = await app.inject({ method: 'POST', url: '/test-body', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ value: 'x'.repeat(1_048_576) }) })
    await app.close()

    expect(response.statusCode).toBe(413)
    expect(response.json().error).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', message: 'Request payload is too large', details: null, requestId: expect.any(String) })
  })

  it('maps unsupported media types and unknown routes to safe envelopes', async () => {
    const app = await buildApp({ logger: false, database: { $queryRaw: async () => [] } })
    app.post('/test-body', async () => ({ ok: true }))
    const unsupported = await app.inject({ method: 'POST', url: '/test-body', headers: { 'content-type': 'application/xml' }, payload: '<secret>value</secret>' })
    const missing = await app.inject({ method: 'GET', url: '/api/not-real' })
    await app.close()

    expect(unsupported.statusCode).toBe(415)
    expect(unsupported.json().error).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE', details: null })
    expect(unsupported.body).not.toContain('secret')
    expect(missing.statusCode).toBe(404)
    expect(missing.json().error).toMatchObject({ code: 'ROUTE_NOT_FOUND', details: null, requestId: expect.any(String) })
  })
})
