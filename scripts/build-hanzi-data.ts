import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractCjkCharacters, isCjkIdeograph } from '../packages/shared/src/writing.js'
import { hsk1Starter } from '../prisma/seed/hsk1-starter.js'

export type HanziCharacterData = {
  strokes: string[]
  medians: [number, number][][]
  radStrokes?: number[]
}

type DataPaths = {
  dataRoot: string
  outputRoot: string
  publicRoot: string
}

type CharacterSource = {
  bytes: Buffer
  character: string
  filename: string
  sourcePath: string
}

type PhysicalPathKind = 'directory' | 'file'

const scriptPath = fileURLToPath(import.meta.url)
const repoRoot = path.resolve(path.dirname(scriptPath), '..')
const require = createRequire(import.meta.url)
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

export function assertPathInside(expectedRoot: string, candidate: string, label: string): string {
  const root = path.resolve(expectedRoot)
  const resolved = path.resolve(candidate)
  const relative = path.relative(root, resolved)

  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label} resolves outside ${root}: ${resolved}`)
  }

  return resolved
}

export async function assertPhysicalPathInside(
  expectedRoot: string,
  candidate: string,
  label: string,
  kind: PhysicalPathKind,
): Promise<string> {
  const root = path.resolve(expectedRoot)
  const rootStats = await lstat(root)
  if (rootStats.isSymbolicLink()) throw new Error(`${label} expected root must not be a symbolic link: ${root}`)
  if (!rootStats.isDirectory()) throw new Error(`${label} expected root is not a directory: ${root}`)

  const resolved = assertPathInside(root, candidate, label)
  const stats = await lstat(resolved)
  if (stats.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link: ${resolved}`)
  if (kind === 'directory' ? !stats.isDirectory() : !stats.isFile()) {
    throw new Error(`${label} is not a ${kind}: ${resolved}`)
  }

  const physicalRoot = await realpath(root)
  const physicalCandidate = await realpath(resolved)
  return assertPathInside(physicalRoot, physicalCandidate, label)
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
      Number.isInteger(strokeIndex) && strokeIndex >= 0 && strokeIndex < candidate.strokes.length
    ))) {
      invalidData(label, 'radStrokes must contain valid stroke indexes')
    }
  }

  return value as HanziCharacterData
}

function parseCharacterData(bytes: Buffer, label: string): HanziCharacterData {
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    invalidData(label, 'file is not valid JSON')
  }
  return validateHanziCharacterData(parsed, label)
}

async function resolveDataPaths(): Promise<DataPaths> {
  const nodeModulesRoot = await assertPhysicalPathInside(
    repoRoot,
    path.resolve(repoRoot, 'node_modules'),
    'node_modules root',
    'directory',
  )
  const packageJsonPath = await assertPhysicalPathInside(
    nodeModulesRoot,
    require.resolve('hanzi-writer-data/package.json'),
    'hanzi-writer-data package',
    'file',
  )
  const packageRoot = await assertPhysicalPathInside(
    nodeModulesRoot,
    path.dirname(packageJsonPath),
    'hanzi-writer-data package root',
    'directory',
  )

  const packageMetadata = JSON.parse(await readFile(packageJsonPath, 'utf8')) as Record<string, unknown>
  if (packageMetadata.name !== 'hanzi-writer-data' || packageMetadata.version !== '2.0.1') {
    throw new Error('Expected pinned hanzi-writer-data@2.0.1')
  }

  const publicRoot = await assertPhysicalPathInside(
    repoRoot,
    path.resolve(repoRoot, 'apps/web/public'),
    'Web public root',
    'directory',
  )
  const outputRoot = assertPathInside(publicRoot, path.resolve(publicRoot, 'hanzi-data'), 'Hanzi data output')
  return { dataRoot: packageRoot, outputRoot, publicRoot }
}

function starterCharacters(): string[] {
  const characters = extractCjkCharacters(hsk1Starter.map((card) => card.hanzi).join(''))
  if (characters.length === 0 || characters.some((character) => !isCjkIdeograph(character))) {
    throw new Error('Starter cards did not produce validated CJK ideographs')
  }
  return characters
}

async function readSources(dataRoot: string): Promise<CharacterSource[]> {
  const sources: CharacterSource[] = []
  for (const character of starterCharacters()) {
    const filename = `${character}.json`
    const lexicalSourcePath = assertPathInside(dataRoot, path.resolve(dataRoot, filename), `Source for ${character}`)
    const sourcePath = await assertPhysicalPathInside(dataRoot, lexicalSourcePath, `Source for ${character}`, 'file')
    const bytes = await readFile(sourcePath)
    parseCharacterData(bytes, sourcePath)
    sources.push({ bytes, character, filename, sourcePath })
  }
  return sources
}

async function validateDirectory(
  expectedParent: string,
  root: string,
  sources: CharacterSource[],
  compareBytes: boolean,
): Promise<void> {
  const physicalRoot = await assertPhysicalPathInside(expectedParent, root, 'Hanzi data directory', 'directory')
  const entries = await readdir(physicalRoot, { withFileTypes: true })
  const actualNames = entries.map((entry) => entry.name).sort()
  const expectedNames = sources.map((source) => source.filename).sort()
  const missing = expectedNames.filter((name) => !actualNames.includes(name))
  const extra = actualNames.filter((name) => !expectedNames.includes(name))
  if (missing.length || extra.length) {
    throw new Error(`Hanzi data file set mismatch (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'})`)
  }

  for (const source of sources) {
    const outputPath = await assertPhysicalPathInside(
      physicalRoot,
      path.resolve(physicalRoot, source.filename),
      `Output for ${source.character}`,
      'file',
    )
    const outputBytes = await readFile(outputPath)
    parseCharacterData(outputBytes, outputPath)
    if (compareBytes && !outputBytes.equals(source.bytes)) {
      throw new Error(`Hanzi data byte mismatch: ${source.filename}`)
    }
  }
}

async function assertExistingOutputIsReplaceable(paths: DataPaths): Promise<void> {
  try {
    await lstat(paths.outputRoot)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  await assertPhysicalPathInside(paths.publicRoot, paths.outputRoot, 'Existing Hanzi data output', 'directory')
}

export async function buildHanziData(): Promise<number> {
  const paths = await resolveDataPaths()
  const sources = await readSources(paths.dataRoot)
  const temporaryRoot = assertPathInside(
    paths.publicRoot,
    path.resolve(paths.publicRoot, `.hanzi-data-${process.pid}-${randomUUID()}`),
    'Temporary Hanzi data output',
  )

  await mkdir(paths.publicRoot, { recursive: true })
  await mkdir(temporaryRoot)
  try {
    for (const source of sources) {
      const destination = assertPathInside(
        temporaryRoot,
        path.resolve(temporaryRoot, source.filename),
        `Temporary output for ${source.character}`,
      )
      await writeFile(destination, source.bytes)
    }
    await validateDirectory(paths.publicRoot, temporaryRoot, sources, true)
    await assertExistingOutputIsReplaceable(paths)
    await rm(paths.outputRoot, { recursive: true, force: true })
    await rename(temporaryRoot, paths.outputRoot)
  } catch (error) {
    await rm(temporaryRoot, { recursive: true, force: true })
    throw error
  }

  return sources.length
}

export async function verifyHanziData(): Promise<number> {
  const paths = await resolveDataPaths()
  const sources = await readSources(paths.dataRoot)
  await validateDirectory(paths.publicRoot, paths.outputRoot, sources, true)
  return sources.length
}

async function main(): Promise<void> {
  const command = process.argv[2]
  if (command === 'build') {
    const count = await buildHanziData()
    console.log(`Built ${count} local Hanzi data files.`)
    return
  }
  if (command === 'verify') {
    const count = await verifyHanziData()
    console.log(`Verified ${count} local Hanzi data files.`)
    return
  }
  throw new Error('Usage: tsx scripts/build-hanzi-data.ts <build|verify>')
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
