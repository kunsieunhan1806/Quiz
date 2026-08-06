import { FormatRegistry, type Static, Type } from '@sinclair/typebox'
import { Uuid } from './study.js'

const unifiedIdeograph = /^\p{Unified_Ideograph}$/u
export const cjkIdeographFormat = 'cjk-ideograph'

if (!FormatRegistry.Has(cjkIdeographFormat)) {
  FormatRegistry.Set(cjkIdeographFormat, isCjkIdeograph)
}

const svgPathCommands = new Set('AaCcHhLlMmQqSsTtVvZz')
const svgPathArities: Readonly<Record<string, number>> = {
  A: 7,
  C: 6,
  H: 1,
  L: 2,
  M: 2,
  Q: 4,
  S: 4,
  T: 2,
  V: 1,
  Z: 0,
}
const svgPathNumber = /[-+]?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?/y

export type HanziCharacterData = {
  strokes: string[]
  medians: [number, number][][]
  radStrokes?: number[]
}

const writingAttemptIdentity = {
  sessionId: Uuid,
  deckId: Uuid,
  cardId: Uuid,
  character: Type.String({
    format: cjkIdeographFormat,
    minLength: 1,
    maxLength: 2,
  }),
  mistakes: Type.Integer({ minimum: 0, maximum: 200 }),
  hints: Type.Integer({ minimum: 0, maximum: 50 }),
}

export const RecordWritingAttemptInput = Type.Union([
  Type.Object({
    ...writingAttemptIdentity,
    strokeCount: Type.Integer({ minimum: 1, maximum: 64 }),
    completed: Type.Literal(true),
  }, { additionalProperties: false }),
  Type.Object({
    ...writingAttemptIdentity,
    strokeCount: Type.Integer({ minimum: 0, maximum: 64 }),
    completed: Type.Literal(false),
  }, { additionalProperties: false }),
])

export type RecordWritingAttemptInput = Static<typeof RecordWritingAttemptInput>

type SvgPathToken =
  | { kind: 'command'; value: string }
  | { kind: 'number'; value: number }

function invalidData(label: string, detail: string): never {
  throw new Error(`Invalid Hanzi character data (${label}): ${detail}`)
}

function tokenizeSvgPathData(value: string): SvgPathToken[] | null {
  const tokens: SvgPathToken[] = []
  let index = 0

  while (index < value.length) {
    while (index < value.length && /[\t\n\f\r ]/.test(value[index])) index += 1
    if (index >= value.length) break

    if (value[index] === ',') {
      if (tokens.at(-1)?.kind !== 'number') return null
      index += 1
      while (index < value.length && /[\t\n\f\r ]/.test(value[index])) index += 1
      if (index >= value.length || value[index] === ',' || svgPathCommands.has(value[index])) return null
    }

    const current = value[index]
    if (svgPathCommands.has(current)) {
      tokens.push({ kind: 'command', value: current })
      index += 1
      continue
    }

    svgPathNumber.lastIndex = index
    const match = svgPathNumber.exec(value)
    if (!match) return null
    const number = Number(match[0])
    if (!Number.isFinite(number)) return null
    tokens.push({ kind: 'number', value: number })
    index = svgPathNumber.lastIndex
  }

  return tokens
}

function isSvgPathData(value: string): boolean {
  const tokens = tokenizeSvgPathData(value)
  if (!tokens?.length || tokens[0].kind !== 'command' || tokens[0].value.toUpperCase() !== 'M') return false

  let index = 0
  while (index < tokens.length) {
    const commandToken = tokens[index]
    if (commandToken.kind !== 'command') return false
    const command = commandToken.value.toUpperCase()
    const arity = svgPathArities[command]
    index += 1
    if (arity === 0) continue

    const values: number[] = []
    while (index < tokens.length && tokens[index].kind === 'number') {
      values.push(tokens[index].value as number)
      index += 1
    }
    if (values.length < arity || values.length % arity !== 0) return false

    if (command === 'A') {
      for (let group = 0; group < values.length; group += arity) {
        if (values[group] < 0 || values[group + 1] < 0) return false
        if (![0, 1].includes(values[group + 3]) || ![0, 1].includes(values[group + 4])) return false
      }
    }
  }

  return true
}

export function isCjkIdeograph(value: string): boolean {
  return [...value].length === 1 && unifiedIdeograph.test(value)
}

export function extractCjkCharacters(text: string): string[] {
  const characters: string[] = []
  const seen = new Set<string>()

  for (const character of text) {
    if (!isCjkIdeograph(character) || seen.has(character)) continue
    seen.add(character)
    characters.push(character)
  }

  return characters
}

export function validateHanziCharacterData(value: unknown, label: string): HanziCharacterData {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalidData(label, 'expected an object')
  }

  const candidate = value as Record<string, unknown>
  if (!Array.isArray(candidate.strokes) || candidate.strokes.length === 0) {
    invalidData(label, 'strokes must be a non-empty array')
  }
  if (!candidate.strokes.every((stroke) => typeof stroke === 'string' && isSvgPathData(stroke))) {
    invalidData(label, 'every stroke must contain valid, non-empty SVG path data')
  }
  const strokeCount = candidate.strokes.length
  if (!Array.isArray(candidate.medians) || candidate.medians.length !== candidate.strokes.length) {
    invalidData(label, 'medians must contain one entry per stroke')
  }

  for (const [medianIndex, median] of candidate.medians.entries()) {
    if (!Array.isArray(median) || median.length < 2) {
      invalidData(label, `median ${medianIndex} must contain at least two points`)
    }
    for (const [pointIndex, point] of median.entries()) {
      if (!Array.isArray(point) || point.length !== 2) {
        invalidData(label, `median ${medianIndex} point ${pointIndex} must be an [x, y] pair`)
      }
      const [x, y] = point
      if (
        typeof x !== 'number' || !Number.isFinite(x)
        || typeof y !== 'number' || !Number.isFinite(y)
        || x < 0 || x > 1024
        || y < -124 || y > 900
      ) {
        invalidData(label, `median ${medianIndex} point ${pointIndex} is outside the 1024-unit box`)
      }
    }
  }

  if (candidate.radStrokes !== undefined) {
    if (!Array.isArray(candidate.radStrokes) || !candidate.radStrokes.every((strokeIndex) => (
      Number.isInteger(strokeIndex) && strokeIndex >= 0 && strokeIndex < strokeCount
    ))) {
      invalidData(label, 'radStrokes must contain valid stroke indexes')
    }
  }

  return value as HanziCharacterData
}
