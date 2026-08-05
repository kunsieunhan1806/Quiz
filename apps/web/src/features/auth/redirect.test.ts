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
    ['/%25zz'],
    ['https://evil.example/app'],
    ['/app%0Aevil'],
    ['/%E0%A4%A'],
  ])('falls back for an unsafe redirect value %s', (value) => {
    expect(sanitizeRedirect(value, 'https://hanzi.local')).toBe('/app')
  })

  it('preserves a canonical internal path with its query and hash', () => {
    expect(sanitizeRedirect('/app/decks?level=2#today', 'https://hanzi.local')).toBe('/app/decks?level=2#today')
  })

  it.each([
    ['/app?next=%23section', '/app?next=%23section'],
    ['/app?q=a%26b#today', '/app?q=a%26b#today'],
    ['/app/%E6%BC%A2%E5%AD%97?tag=%E5%AD%97#%E7%AB%A0', '/app/%E6%BC%A2%E5%AD%97?tag=%E5%AD%97#%E7%AB%A0'],
  ])('preserves valid encoded query and hash semantics for %s', (value, expected) => {
    expect(sanitizeRedirect(value, 'https://hanzi.local')).toBe(expected)
  })
})
