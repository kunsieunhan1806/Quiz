import { describe, expect, it } from 'vitest'
import { safeValidationDetails } from '../src/errors.js'
import { buildApp } from '../src/app.js'

describe('safeValidationDetails', () => {
  it('keeps only allowlisted field identifiers from Fastify validation errors', () => {
    expect(safeValidationDetails([
      { instancePath: '/password', message: 'must NOT have fewer than 8 characters', params: { limit: 8 } },
      { instancePath: '/unknown', message: 'must match schema', params: { value: 'secret' } },
      { instancePath: '', message: 'must have required property', params: { missingProperty: 'email' } },
    ])).toEqual([{ field: 'password' }, { field: 'email' }])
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
