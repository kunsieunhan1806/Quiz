import { describe, expect, it } from 'vitest'
import { safeValidationDetails } from '../src/errors.js'

describe('safeValidationDetails', () => {
  it('keeps only allowlisted field identifiers from Fastify validation errors', () => {
    expect(safeValidationDetails([
      { instancePath: '/password', message: 'must NOT have fewer than 8 characters', params: { limit: 8 } },
      { instancePath: '/unknown', message: 'must match schema', params: { value: 'secret' } },
      { instancePath: '', message: 'must have required property', params: { missingProperty: 'email' } },
    ])).toEqual([{ field: 'password' }, { field: 'email' }])
  })
})
