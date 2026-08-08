import {
  extractCjkCharacters as sharedExtractCjkCharacters,
  isCjkIdeograph as sharedIsCjkIdeograph,
} from '@hanzi/shared'
import { describe, expect, it } from 'vitest'
import { extractCjkCharacters, isCjkIdeograph } from './characters'

describe('web CJK character contract', () => {
  it('re-exports the canonical shared functions', () => {
    expect(isCjkIdeograph).toBe(sharedIsCjkIdeograph)
    expect(extractCjkCharacters).toBe(sharedExtractCjkCharacters)
  })

  it('preserves unique display order across all required Unicode planes', () => {
    expect(extractCjkCharacters('谢谢你\u3400\u{20000}\u{30000}\u{31350}\uFA11\uFE00\u{E0100}谢谢')).toEqual([
      '谢',
      '你',
      '\u3400',
      '\u{20000}',
      '\u{30000}',
      '\u{31350}',
      '\uFA11',
    ])
  })

  it.each(['\uD840', '\uDC00', '/', '\\', '\u{2A6E0}', '\u{2EBE1}', '\u{3134B}'])(
    'rejects unsafe or unassigned input %j',
    (value) => expect(isCjkIdeograph(value)).toBe(false),
  )
})
