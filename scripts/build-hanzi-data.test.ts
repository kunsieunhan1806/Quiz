import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { assertPathInside, validateHanziCharacterData, verifyHanziData } from './build-hanzi-data.js'

const validCharacterData = {
  strokes: ['M 0 0 L 1024 1024'],
  medians: [[[0, -124], [512, 512], [1024, 900]]],
  radStrokes: [0],
}

describe('Hanzi character data validation', () => {
  it('accepts the documented shape at the character-box boundaries', () => {
    expect(validateHanziCharacterData(validCharacterData, 'fixture')).toEqual(validCharacterData)
  })

  it('accepts compact standard SVG path syntax with commas, decimals, and signed values', () => {
    const value = { ...validCharacterData, strokes: ['M0,0 C10-10 20.5 30 40 50z'] }
    expect(validateHanziCharacterData(value, 'fixture')).toEqual(value)
  })

  it.each([
    ['a character with no strokes', { strokes: [], medians: [] }],
    ['an empty SVG path', { ...validCharacterData, strokes: ['   '] }],
    ['plain text instead of path data', { ...validCharacterData, strokes: ['not path data'] }],
    ['a path without an initial move command', { ...validCharacterData, strokes: ['L 0 0'] }],
    ['a truncated path command', { ...validCharacterData, strokes: ['M 0 0 Q 1 1 2'] }],
    ['an unknown path command', { ...validCharacterData, strokes: ['M 0 0 X 1 1'] }],
    ['an invalid arc flag', { ...validCharacterData, strokes: ['M 0 0 A 2 2 0 2 0 1 1'] }],
    ['a stroke/median count mismatch', { ...validCharacterData, medians: [] }],
    ['a one-point median', { ...validCharacterData, medians: [[[0, 0]]] }],
    ['a non-finite coordinate', { ...validCharacterData, medians: [[[0, 0], [Number.NaN, 1]]] }],
    ['an x-coordinate below the box', { ...validCharacterData, medians: [[[0, 0], [-1, 1]]] }],
    ['an x-coordinate beyond the box', { ...validCharacterData, medians: [[[0, 0], [1025, 1]]] }],
    ['a y-coordinate below the box', { ...validCharacterData, medians: [[[0, 0], [1, -125]]] }],
    ['a y-coordinate beyond the box', { ...validCharacterData, medians: [[[0, 0], [1, 901]]] }],
    ['a non-index radical stroke', { ...validCharacterData, radStrokes: [0.5] }],
    ['an out-of-range radical stroke', { ...validCharacterData, radStrokes: [1] }],
  ])('rejects %s', (_label, value) => {
    expect(() => validateHanziCharacterData(value, 'fixture')).toThrow(/fixture/)
  })
})

describe('stroke-data path guard', () => {
  const root = path.resolve('/safe/root')

  it('returns a normalized path within the expected root', () => {
    expect(assertPathInside(root, path.join(root, '你.json'), 'fixture')).toBe(path.join(root, '你.json'))
  })

  it.each([
    path.resolve('/safe/root-escape/你.json'),
    path.resolve('/safe/你.json'),
  ])('rejects a resolved path outside the expected root', (candidate) => {
    expect(() => assertPathInside(root, candidate, 'fixture')).toThrow(/fixture/)
  })
})

describe('Hanzi data verification', () => {
  it('reports malformed output JSON through verification without rewriting it', async () => {
    const scriptsRoot = path.dirname(fileURLToPath(import.meta.url))
    const outputPath = path.resolve(scriptsRoot, '../apps/web/public/hanzi-data/你.json')
    const originalBytes = await readFile(outputPath)
    const malformedBytes = Buffer.from('{"strokes": [', 'utf8')

    try {
      await writeFile(outputPath, malformedBytes)

      await expect(verifyHanziData()).rejects.toThrow(/Invalid Hanzi character data .*file is not valid JSON/)
      await expect(readFile(outputPath)).resolves.toEqual(malformedBytes)
    } finally {
      await writeFile(outputPath, originalBytes)
    }
  })
})
