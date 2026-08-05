import { describe, expect, it } from 'vitest'
import { sanitizeRedirect } from './redirect'

describe('sanitizeRedirect', () => {
  it.each([
    ['/\\evil.example'],
    ['//evil.example'],
    ['/%5Cevil.example'],
    ['/%255Cevil.example'],
    ['/app%5c..%5cevil.example'],
    ['/%2e%2e//evil.example'],
    ['/%252e%252e//evil.example'],
    ['/%252Fevil.example'],
    ['https://evil.example/app'],
    ['/app%0Aevil'],
    ['/%E0%A4%A'],
  ])('falls back for an unsafe redirect value %s', (value) => {
    expect(sanitizeRedirect(value, 'https://hanzi.local')).toBe('/app')
  })

  it('preserves a canonical internal path with its query and hash', () => {
    expect(sanitizeRedirect('/app/decks?level=2#today', 'https://hanzi.local')).toBe('/app/decks?level=2#today')
  })
})
