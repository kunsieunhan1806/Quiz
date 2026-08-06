import { FormatRegistry } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { describe, expect, it } from 'vitest'
import {
  RecordWritingAttemptInput,
  extractCjkCharacters,
  isCjkIdeograph,
} from '../src/writing.js'

FormatRegistry.Set('uuid', (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))

const writingAttempt = {
  sessionId: '00000000-0000-4000-8000-000000000001',
  deckId: '00000000-0000-4000-8000-000000000002',
  cardId: '00000000-0000-4000-8000-000000000003',
  character: '你',
  strokeCount: 7,
  mistakes: 2,
  hints: 1,
  completed: true,
} as const

function writingAttemptSchema() {
  expect(RecordWritingAttemptInput).toBeDefined()
  return RecordWritingAttemptInput
}

describe('writing attempt request contract', () => {
  it('accepts exact completed and zero-stroke incomplete attempt bodies', () => {
    expect(Value.Check(writingAttemptSchema(), writingAttempt)).toBe(true)
    expect(Value.Check(writingAttemptSchema(), {
      ...writingAttempt,
      strokeCount: 0,
      mistakes: 0,
      hints: 0,
      completed: false,
    })).toBe(true)
  })

  it('requires every field and rejects undeclared properties', () => {
    const missingHints = {
      sessionId: writingAttempt.sessionId,
      deckId: writingAttempt.deckId,
      cardId: writingAttempt.cardId,
      character: writingAttempt.character,
      strokeCount: writingAttempt.strokeCount,
      mistakes: writingAttempt.mistakes,
      completed: writingAttempt.completed,
    }
    expect(Value.Check(writingAttemptSchema(), missingHints)).toBe(false)
    expect(Value.Check(writingAttemptSchema(), { ...writingAttempt, clientTime: 'secret' })).toBe(false)
  })

  it('enforces conditional stroke and bounded integer counters', () => {
    for (const value of [
      { ...writingAttempt, strokeCount: 0 },
      { ...writingAttempt, strokeCount: 65 },
      { ...writingAttempt, strokeCount: 1.5 },
      { ...writingAttempt, mistakes: -1 },
      { ...writingAttempt, mistakes: 201 },
      { ...writingAttempt, hints: -1 },
      { ...writingAttempt, hints: 51 },
    ]) expect(Value.Check(writingAttemptSchema(), value)).toBe(false)
  })

  it('accepts one CJK ideograph and rejects other code-point sequences', () => {
    for (const character of ['\u4F60', '\u{20000}', '\uFA11']) {
      expect(Value.Check(writingAttemptSchema(), { ...writingAttempt, character })).toBe(true)
    }
    for (const character of [
      '',
      'A',
      '\u4F60\u597D',
      '\u4F60\uFE00',
      '\u4F60\u{E0100}',
      '\uD840',
      '\uDC00',
    ]) {
      expect(Value.Check(writingAttemptSchema(), { ...writingAttempt, character })).toBe(false)
    }
  })
})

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
