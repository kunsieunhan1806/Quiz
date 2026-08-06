import { describe, expect, it } from 'vitest'
import { extractCjkCharacters, isCjkIdeograph } from '../src/writing.js'

describe('CJK ideograph contract', () => {
  it.each([
    ['basic unified ideograph', '谢'],
    ['Extension A ideograph', '\u3400'],
    ['astral Extension B ideograph', '\u{20000}'],
    ['Extension G ideograph', '\u{30000}'],
    ['Extension H ideograph', '\u{31350}'],
    ['compatibility ideograph with Unified_Ideograph', '\uFA11'],
  ])('accepts one %s', (_label, value) => {
    expect(isCjkIdeograph(value)).toBe(true)
  })

  it.each([
    ['empty input', ''],
    ['two ideographs', '你好'],
    ['isolated high surrogate', '\uD840'],
    ['isolated low surrogate', '\uDC00'],
    ['forward path separator', '/'],
    ['backward path separator', '\\'],
    ['Extension B range gap', '\u{2A6E0}'],
    ['Extension F/I range gap', '\u{2EBE1}'],
    ['Extension G/H range gap', '\u{3134B}'],
  ])('rejects %s', (_label, value) => {
    expect(isCjkIdeograph(value)).toBe(false)
  })

  it('keeps each ideograph once in first-display order', () => {
    expect(extractCjkCharacters('谢谢你，Alice！谢谢')).toEqual(['谢', '你'])
  })

  it('iterates astral ideographs as complete code points', () => {
    expect(extractCjkCharacters('\u{20000}你\u{30000}\u{31350}\u{20000}')).toEqual([
      '\u{20000}',
      '你',
      '\u{30000}',
      '\u{31350}',
    ])
  })

  it('drops BMP and supplementary variation selectors', () => {
    expect(extractCjkCharacters('你\uFE00好\u{E0100}你')).toEqual(['你', '好'])
  })
})
