import { Value } from '@sinclair/typebox/value'
import { describe, expect, it } from 'vitest'
import { UpdateUserInput } from '../src/auth.js'

describe('user update contract', () => {
  it('accepts a partial profile update and rejects undeclared properties', () => {
    expect(Value.Check(UpdateUserInput, {})).toBe(true)
    expect(Value.Check(UpdateUserInput, { displayName: 'Mai Anh' })).toBe(true)
    expect(Value.Check(UpdateUserInput, { timezone: 'Asia/Bangkok' })).toBe(true)
    expect(Value.Check(UpdateUserInput, { displayName: 'Mai Anh', timezone: 'Asia/Tokyo' })).toBe(true)
    expect(Value.Check(UpdateUserInput, { timezone: 'Asia/Bangkok', hskLevel: 'HSK1' })).toBe(false)
  })

  it('enforces the landed display-name and timezone bounds', () => {
    expect(Value.Check(UpdateUserInput, { displayName: 'M' })).toBe(false)
    expect(Value.Check(UpdateUserInput, { displayName: 'M'.repeat(51) })).toBe(false)
    expect(Value.Check(UpdateUserInput, { timezone: '' })).toBe(false)
    expect(Value.Check(UpdateUserInput, { timezone: 'A'.repeat(101) })).toBe(false)
  })
})
