import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { Value } from '@sinclair/typebox/value'
import type { TSchema } from '@sinclair/typebox'

import { type CourseContentAttestation, CourseContentAttestationSchema, type CourseDocument, CourseDocumentSchema, type CourseValidationReport, type MediaManifest, MediaManifestSchema, type OfficialDeckSeed, type PrivateCheckpoint, PrivateCheckpointSchema, type PrivateCourse, type PrivateLesson, PrivateLessonSchema, type SourceManifest, SourceManifestSchema } from './schema.js'

type ValidationResult = { course: PrivateCourse; report: CourseValidationReport }
type ValidationOptions = { allowAttestedSourceManifestOmission?: boolean; sourceRoot?: string }

const HSK1_SOURCE_LOCK = {
  aggregateSha256: 'e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca',
  verificationSnapshotSha256: '722f9808cd1fe1643c34e43ecdddbbdbbdf86824e27132f74dd5c8f62525ed55',
  inventory: { fileCount: 129, pdfCount: 5, mp3Count: 123, pageCount: 354, audioDuration: 'about 4h20m' },
} as const

const HSK1_CONTENT_INVENTORY_LOCK = {
  outOfLevelVocabulary: [
    '10000000-0000-4000-8201-000000000003\t您',
    '10000000-0000-4000-8205-000000000003\t口',
    '10000000-0000-4000-8206-000000000006\t好吃',
    '10000000-0000-4000-8207-000000000002\t问',
    '10000000-0000-4000-8212-000000000009\t身体',
    '10000000-0000-4000-8213-000000000002\t也',
    '10000000-0000-4000-8213-000000000008\t给',
    '10000000-0000-4000-8213-000000000010\t吧',
    '10000000-0000-4000-8214-000000000013\t啊',
    '10000000-0000-4000-8215-000000000006\t一起',
  ],
  canonicalAliases: [
    '10000000-0000-4000-8209-000000000008\t在\t在',
    '10000000-0000-4000-8209-000000000009\t哪儿\t哪儿',
    '10000000-0000-4000-8210-000000000009\t这儿\t这',
  ],
  writing: {
    characterIntroductions: [
      'hsk1-lesson-01\t一\0二\0三\0十\0八\0六', 'hsk1-lesson-02\t口\0见\0山\0小\0不',
      'hsk1-lesson-03\t月\0心\0中\0人', 'hsk1-lesson-04\t七\0儿\0几\0九',
      'hsk1-lesson-05\t水\0女\0了\0大', 'hsk1-lesson-06\t东\0我\0西',
      'hsk1-lesson-07\t四\0五\0书', 'hsk1-lesson-08\t少\0个', 'hsk1-lesson-09\t在\0子\0工',
      'hsk1-lesson-10\t上\0下\0本\0来', 'hsk1-lesson-11\t午\0电', 'hsk1-lesson-12\t天\0气\0雨',
      'hsk1-lesson-13\t日\0目\0习', 'hsk1-lesson-14\t开\0车\0回', 'hsk1-lesson-15\t年\0出\0飞',
    ],
    strokes: [
      'hsk1-lesson-01\t横\0竖\0撇\0点\0捺', 'hsk1-lesson-02\t横折\0竖折\0竖钩',
      'hsk1-lesson-03\t横折钩\0卧钩', 'hsk1-lesson-04\t竖弯钩\0横折弯钩',
      'hsk1-lesson-05\t横撇\0撇点', 'hsk1-lesson-06\t撇折\0斜钩\0提',
    ],
    strokeOrderRules: [
      'hsk1-lesson-03\t先横后竖\0先撇后捺', 'hsk1-lesson-04\t从上到下\0从左到右',
      'hsk1-lesson-05\t先外后内\0先中间后两边',
    ],
    structures: [
      'hsk1-lesson-06\t独体结构', 'hsk1-lesson-07\t左右结构\0左中右结构',
      'hsk1-lesson-08\t上下结构\0上中下结构', 'hsk1-lesson-09\t半包围结构',
      'hsk1-lesson-10\t全包围结构',
    ],
    components: [
      'hsk1-lesson-07\t氵\0讠', 'hsk1-lesson-08\t钅\0口', 'hsk1-lesson-09\t辶\0门',
      'hsk1-lesson-10\t囗\0木', 'hsk1-lesson-11\t阝\0亻', 'hsk1-lesson-12\t女\0夂',
      'hsk1-lesson-13\t日\0目', 'hsk1-lesson-14\t月\0扌', 'hsk1-lesson-15\t艹\0宀',
    ],
  },
  counts: { officialVocabulary: 150, outOfLevelVocabulary: 10, characterIntroductions: 52, strokes: 17, strokeOrderRules: 6, structures: 7, components: 18 },
} as const

const HSK1_CHECKPOINT_REGISTRATION_LOCK = [
  { id: 'hsk1-checkpoint-01', order: 1, path: 'checkpoints/checkpoint-01.json' },
  { id: 'hsk1-checkpoint-02', order: 2, path: 'checkpoints/checkpoint-02.json' },
  { id: 'hsk1-checkpoint-03', order: 3, path: 'checkpoints/checkpoint-03.json' },
] as const

const HSK1_CHECKPOINT_BANK_LOCK = [
  'hsk1-lesson-01\thsk1-lesson-01-checkpoint-question-listening\tLISTENING\thsk1-audio-course-01-03\t10000000-0000-4000-8201-000000000006',
  'hsk1-lesson-02\thsk1-lesson-02-checkpoint-question-listening\tLISTENING\thsk1-audio-course-02-02\t10000000-0000-4000-8202-000000000003',
  'hsk1-lesson-03\thsk1-lesson-03-checkpoint-question-listening\tLISTENING\thsk1-audio-course-03-01\t',
  'hsk1-lesson-04\thsk1-lesson-04-checkpoint-question-listening\tLISTENING\thsk1-audio-course-04-01\t10000000-0000-4000-8204-000000000003',
  'hsk1-lesson-05\thsk1-lesson-05-checkpoint-question-listening\tLISTENING\thsk1-audio-course-05-01\t10000000-0000-4000-8205-000000000003',
] as const

const HSK1_CHECKPOINT_THREE_LISTENING_LOCK = [
  'hsk1-checkpoint-03-question-01\thsk1-lesson-01\thsk1-lesson-01-checkpoint-question-listening\thsk1-audio-course-01-03\t10000000-0000-4000-8201-000000000006',
  'hsk1-checkpoint-03-question-04\thsk1-lesson-02\thsk1-lesson-02-checkpoint-question-listening\thsk1-audio-course-02-02\t10000000-0000-4000-8202-000000000003',
  'hsk1-checkpoint-03-question-07\thsk1-lesson-03\thsk1-lesson-03-checkpoint-question-listening\thsk1-audio-course-03-01\t',
  'hsk1-checkpoint-03-question-10\thsk1-lesson-04\thsk1-lesson-04-checkpoint-question-listening\thsk1-audio-course-04-01\t10000000-0000-4000-8204-000000000003',
  'hsk1-checkpoint-03-question-13\thsk1-lesson-05\thsk1-lesson-05-checkpoint-question-listening\thsk1-audio-course-05-01\t10000000-0000-4000-8205-000000000003',
  'hsk1-checkpoint-03-question-26\thsk1-lesson-11\thsk1-lesson-11-question-listening\thsk1-audio-course-11-02\t10000000-0000-4000-8211-000000000003',
  'hsk1-checkpoint-03-question-29\thsk1-lesson-12\thsk1-lesson-12-question-listening\thsk1-audio-course-12-01\t10000000-0000-4000-8212-000000000005',
  'hsk1-checkpoint-03-question-32\thsk1-lesson-13\thsk1-lesson-13-question-listening\thsk1-audio-course-13-01\t10000000-0000-4000-8213-000000000003',
  'hsk1-checkpoint-03-question-35\thsk1-lesson-14\thsk1-lesson-14-question-listening\thsk1-audio-course-14-01\t10000000-0000-4000-8214-000000000003',
  'hsk1-checkpoint-03-question-38\thsk1-lesson-15\thsk1-lesson-15-question-listening\thsk1-audio-course-15-03\t10000000-0000-4000-8215-000000000009',
] as const

class CourseValidationError extends Error {
  constructor(errors: string[]) {
    super(errors.join('; '))
    this.name = 'CourseValidationError'
  }
}

function isWithin(root: string, candidate: string) {
  const rel = relative(root, candidate)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

type ResolvedAsset = { path: string; root: string }

function assetPath(root: string, path: string, label: string, errors: string[], rootLabel = 'course root'): ResolvedAsset | null {
  if (isAbsolute(path) || /^[a-z]:[\\/]/i.test(path)) {
    errors.push(`${label} must be a relative path`)
    return null
  }
  const result = resolve(root, path)
  if (!isWithin(root, result)) {
    errors.push(`${label} escapes the ${rootLabel}`)
    return null
  }
  return { path: result, root }
}

function mediaAssetPath(courseRoot: string, runtimeMediaRoot: string, path: string, label: string, errors: string[]): ResolvedAsset | null {
  const publicPrefix = 'course-media/'
  if (!path.startsWith(publicPrefix)) return assetPath(courseRoot, path, label, errors)
  return assetPath(runtimeMediaRoot, path.slice(publicPrefix.length), label, errors, 'trusted runtime media root')
}

async function parseFile<T>(path: string, schema: TSchema, label: string, errors: string[]): Promise<T | null> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    errors.push(`${label} could not be read: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
  if (!Value.Check(schema, value)) {
    errors.push(`${label} does not match its schema (${[...Value.Errors(schema, value)].map((issue) => issue.path || '/').join(', ')})`)
    return null
  }
  return value as T
}

type OptionalFile<T> = { status: 'missing' } | { status: 'invalid' } | { status: 'valid'; value: T }

async function parseOptionalFile<T>(path: string, schema: TSchema, label: string, errors: string[]): Promise<OptionalFile<T>> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' }
    errors.push(`${label} could not be read: ${error instanceof Error ? error.message : String(error)}`)
    return { status: 'invalid' }
  }
  if (!Value.Check(schema, value)) {
    errors.push(`${label} does not match its schema (${[...Value.Errors(schema, value)].map((issue) => issue.path || '/').join(', ')})`)
    return { status: 'invalid' }
  }
  return { status: 'valid', value: value as T }
}

function addUnique(ids: Set<string>, id: string, label: string, errors: string[]) {
  if (ids.has(id)) errors.push(`duplicate ${label} id: ${id}`)
  ids.add(id)
}

async function verifyAsset(asset: ResolvedAsset, expectedHash: string, label: string, errors: string[]) {
  let bytes: Buffer
  try {
    const [resolvedRoot, resolvedAsset] = await Promise.all([realpath(asset.root), realpath(asset.path)])
    if (!isWithin(resolvedRoot, resolvedAsset)) {
      errors.push(`${label} escapes its trusted root through a symbolic link`)
      return
    }
    bytes = await readFile(resolvedAsset)
  } catch {
    errors.push(label.startsWith('runtime audio asset') ? `missing audio asset (runtime): ${label.slice('runtime audio asset '.length)}` : `missing ${label}`)
    return
  }
  if (createHash('sha256').update(bytes).digest('hex') !== expectedHash) errors.push(`SHA-256 mismatch for ${label}`)
}

function validateManifestPath(path: string, label: string, errors: string[]) {
  if (path.includes('\\')) errors.push(`${label} must use forward slashes`)
  assetPath(resolve('/course-source-manifest-root'), path, label, errors, 'source manifest root')
}

function selectedSourceMappingSha256(source: SourceManifest) {
  const hash = createHash('sha256')
  for (const selected of source.selectedAssets) hash.update(`${selected.sourcePath}\t${selected.runtimePath}\t${selected.sha256}\n`, 'utf8')
  return hash.digest('hex')
}

function validateSourceManifest(courseId: string, source: SourceManifest, media: MediaManifest, errors: string[]) {
  if (courseId === 'hsk1') {
    if (source.aggregateSha256 !== HSK1_SOURCE_LOCK.aggregateSha256) errors.push('source manifest canonical aggregate does not match the locked HSK1 declaration')
    if (source.verificationSnapshot.sha256 !== HSK1_SOURCE_LOCK.verificationSnapshotSha256) errors.push('source manifest verification snapshot does not match the locked HSK1 snapshot')
    for (const field of ['fileCount', 'pdfCount', 'mp3Count', 'pageCount', 'audioDuration'] as const) {
      if (source.inventory[field] !== HSK1_SOURCE_LOCK.inventory[field]) errors.push(`source manifest inventory ${field} does not match the locked HSK1 declaration`)
    }
  }

  const orderedPaths = new Set<string>()
  for (const path of source.verificationSnapshot.orderedPaths) {
    validateManifestPath(path, `source verification path ${path}`, errors)
    if (orderedPaths.has(path)) errors.push(`duplicate source verification path: ${path}`)
    orderedPaths.add(path)
  }
  if (source.verificationSnapshot.orderedPaths.length !== source.inventory.fileCount) errors.push('source manifest verification path count does not match inventory fileCount')
  const declaredPdfCount = source.verificationSnapshot.orderedPaths.filter((path) => extname(path).toLowerCase() === '.pdf').length
  const declaredMp3Count = source.verificationSnapshot.orderedPaths.filter((path) => extname(path).toLowerCase() === '.mp3').length
  if (declaredPdfCount !== source.inventory.pdfCount) errors.push('source manifest verification PDF paths do not match inventory pdfCount')
  if (declaredMp3Count !== source.inventory.mp3Count) errors.push('source manifest verification MP3 paths do not match inventory mp3Count')

  const sourcePaths = new Set<string>()
  const runtimePaths = new Set<string>()
  for (const selected of source.selectedAssets) {
    validateManifestPath(selected.sourcePath, `selected source path ${selected.sourcePath}`, errors)
    validateManifestPath(selected.runtimePath, `selected runtime path ${selected.runtimePath}`, errors)
    if (!orderedPaths.has(selected.sourcePath)) errors.push(`selected source path is absent from the verification inventory: ${selected.sourcePath}`)
    if (sourcePaths.has(selected.sourcePath)) errors.push(`duplicate selected source path: ${selected.sourcePath}`)
    if (runtimePaths.has(selected.runtimePath)) errors.push(`duplicate selected runtime path: ${selected.runtimePath}`)
    sourcePaths.add(selected.sourcePath)
    runtimePaths.add(selected.runtimePath)
  }
  if (selectedSourceMappingSha256(source) !== source.selectedAssetsSha256 || source.selectedAssetsSha256 !== media.sourceMappingSha256) {
    errors.push('selected source mapping SHA-256 does not match the media manifest')
  }

  for (const asset of media.assets) {
    const selected = source.selectedAssets.find((candidate) => candidate.runtimePath === asset.runtimePath && candidate.sha256 === asset.sha256)
    if (!selected) {
      errors.push(source.selectedAssets.length < media.assets.length
        ? `missing source mapping for media asset ${asset.id}`
        : `source mapping runtime path or hash does not match media asset ${asset.id}`)
    }
  }
  for (const selected of source.selectedAssets) {
    if (!media.assets.some((asset) => asset.runtimePath === selected.runtimePath && asset.sha256 === selected.sha256)) {
      errors.push(`source mapping does not resolve to a media manifest asset: ${selected.runtimePath}`)
    }
  }
}

async function fileSha256(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function registeredContentSha256(courseRoot: string, document: CourseDocument): Promise<string | null> {
  let resolvedRoot: string
  try { resolvedRoot = await realpath(courseRoot) } catch { return null }
  const hash = createHash('sha256')
  for (const [kind, registrations] of [['lesson', document.lessons], ['checkpoint', document.checkpoints]] as const) {
    for (const registration of registrations) {
      const candidate = resolve(courseRoot, registration.path)
      if (!isWithin(courseRoot, candidate)) return null
      try {
        const resolvedDocument = await realpath(candidate)
        if (!isWithin(resolvedRoot, resolvedDocument)) return null
        hash.update(`${kind}\t${registration.id}\t${registration.order}\t${await fileSha256(resolvedDocument)}\n`, 'utf8')
      } catch { return null }
    }
  }
  return hash.digest('hex')
}

async function validateCourseContentAttestation(courseRoot: string, courseId: string, document: CourseDocument, attestation: CourseContentAttestation, errors: string[]) {
  if (attestation.courseId !== courseId) errors.push('course content attestation course id does not match')
  if (attestation.courseVersion !== document.version) errors.push('course content attestation course version does not match')
  if (attestation.sourceAggregateSha256 !== HSK1_SOURCE_LOCK.aggregateSha256) errors.push('course content attestation canonical aggregate does not match the locked HSK1 declaration')
  if (attestation.sourceVerificationSnapshotSha256 !== HSK1_SOURCE_LOCK.verificationSnapshotSha256) errors.push('course content attestation verification snapshot does not match the locked HSK1 snapshot')
  if (attestation.courseDocumentSha256 !== await fileSha256(resolve(courseRoot, 'course.json'))) errors.push('course content attestation course document SHA-256 does not match')
  if (attestation.mediaManifestSha256 !== await fileSha256(resolve(courseRoot, 'media-manifest.json'))) errors.push('course content attestation media manifest SHA-256 does not match')
  if (attestation.registeredContentSha256 !== await registeredContentSha256(courseRoot, document)) errors.push('course content attestation registered content SHA-256 does not match')
}

async function listSourceFiles(root: string, directory = root): Promise<string[]> {
  const paths: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) paths.push(...await listSourceFiles(root, path))
    else if (entry.isFile()) paths.push(relative(root, path).split(sep).join('/'))
  }
  return paths
}

async function verifyExternalSourceRoot(sourceRoot: string, source: SourceManifest, errors: string[]) {
  let root: string
  let actualPaths: string[]
  try {
    root = await realpath(resolve(sourceRoot))
    actualPaths = await listSourceFiles(root)
  } catch {
    errors.push('external source root could not be read')
    return
  }

  const actualPdfCount = actualPaths.filter((path) => extname(path).toLowerCase() === '.pdf').length
  const actualMp3Count = actualPaths.filter((path) => extname(path).toLowerCase() === '.mp3').length
  if (actualPaths.length !== source.inventory.fileCount || actualPdfCount !== source.inventory.pdfCount || actualMp3Count !== source.inventory.mp3Count) {
    errors.push('external source inventory does not match the source manifest')
  }
  const expectedPaths = new Set(source.verificationSnapshot.orderedPaths)
  const actualPathSet = new Set(actualPaths)
  if (actualPaths.length !== expectedPaths.size || actualPaths.some((path) => !expectedPaths.has(path)) || source.verificationSnapshot.orderedPaths.some((path) => !actualPathSet.has(path))) {
    errors.push('external source file set does not match the ordered verification inventory')
  }

  for (const selected of source.selectedAssets) {
    const selectedPath = assetPath(root, selected.sourcePath, `selected source asset ${selected.sourcePath}`, errors, 'external source root')
    if (!selectedPath) continue
    try {
      const resolvedPath = await realpath(selectedPath.path)
      if (!isWithin(root, resolvedPath)) {
        errors.push(`selected source asset ${selected.sourcePath} escapes the external source root through a symbolic link`)
      } else if (await fileSha256(resolvedPath) !== selected.sha256) {
        errors.push(`selected source asset ${selected.sourcePath} SHA-256 mismatch`)
      }
    } catch {
      errors.push(`missing selected source asset ${selected.sourcePath}`)
    }
  }

  if (actualPaths.length === expectedPaths.size && actualPaths.every((path) => expectedPaths.has(path))) {
    const snapshot = createHash('sha256')
    for (const path of source.verificationSnapshot.orderedPaths) {
      const candidate = assetPath(root, path, `source verification path ${path}`, errors, 'external source root')
      if (!candidate) continue
      try {
        const resolvedPath = await realpath(candidate.path)
        if (!isWithin(root, resolvedPath)) {
          errors.push(`source verification path ${path} escapes the external source root through a symbolic link`)
          continue
        }
        snapshot.update(`${path}\t${await fileSha256(resolvedPath)}\r\n`, 'utf8')
      } catch {
        errors.push(`missing source verification path ${path}`)
      }
    }
    if (snapshot.digest('hex') !== source.verificationSnapshot.sha256) errors.push('external source verification snapshot SHA-256 mismatch')
  }
}

function inventoryRows(entries: Array<{ lessonId: string; items: string[] }>) {
  return entries.map((entry) => `${entry.lessonId}\t${entry.items.join('\0')}`)
}

function validateSourceInventory(document: CourseDocument, lessons: PrivateLesson[], errors: string[]) {
  const cards = lessons.flatMap((lesson) => lesson.deck.cards)
  const completeHsk1 = document.id === 'hsk1' && document.version >= 4
  if (!completeHsk1) {
    return { officialVocabularyCount: new Set(cards.map((card) => card.hanzi)).size, outOfLevelVocabularyCount: 0 }
  }
  const inventory = document.sourceInventory
  if (!inventory) {
    errors.push('complete HSK1 course requires an explicit private source inventory')
    return { officialVocabularyCount: 0, outOfLevelVocabularyCount: 0 }
  }

  const checkpointBankRows = lessons.flatMap((lesson) => (lesson.checkpointQuestionBank ?? []).map((question) => [
    lesson.id,
    question.id,
    question.kind,
    (question.audioAssetIds ?? []).join('\0'),
    question.sourceCardId ?? '',
  ].join('\t')))
  if (JSON.stringify(checkpointBankRows) !== JSON.stringify(HSK1_CHECKPOINT_BANK_LOCK)) {
    errors.push('checkpoint question bank must match exactly the five reviewed lessons and sources')
  }

  const actualOutOfLevel = inventory.vocabulary.outOfLevelVocabulary.map((entry) => `${entry.cardId}\t${entry.hanzi}`)
  if (JSON.stringify(actualOutOfLevel) !== JSON.stringify(HSK1_CONTENT_INVENTORY_LOCK.outOfLevelVocabulary)) {
    errors.push('out-of-level vocabulary inventory does not match the locked HSK1 source review')
  }
  const actualAliases = inventory.vocabulary.canonicalAliases.map((entry) => `${entry.cardId}\t${entry.sourceHanzi}\t${entry.canonicalHanzi}`)
  if (JSON.stringify(actualAliases) !== JSON.stringify(HSK1_CONTENT_INVENTORY_LOCK.canonicalAliases)) {
    errors.push('canonical alias inventory does not match the locked HSK1 source review')
  }
  for (const field of ['characterIntroductions', 'strokes', 'strokeOrderRules', 'structures', 'components'] as const) {
    const rows = inventoryRows(inventory.writing[field])
    if (JSON.stringify(rows) !== JSON.stringify(HSK1_CONTENT_INVENTORY_LOCK.writing[field])) {
      errors.push(`writing inventory ${field} does not match the locked HSK1 source review`)
    }
    const count = inventory.writing[field].reduce((total, entry) => total + entry.items.length, 0)
    if (count !== HSK1_CONTENT_INVENTORY_LOCK.counts[field]) {
      errors.push(`writing inventory ${field} must contain exactly ${HSK1_CONTENT_INVENTORY_LOCK.counts[field]} items`)
    }
  }

  const cardById = new Map(cards.map((card) => [card.id, card]))
  const outOfLevelIds = new Set<string>()
  for (const entry of inventory.vocabulary.outOfLevelVocabulary) {
    if (outOfLevelIds.has(entry.cardId)) errors.push(`duplicate out-of-level vocabulary card id: ${entry.cardId}`)
    outOfLevelIds.add(entry.cardId)
    const card = cardById.get(entry.cardId)
    if (!card) errors.push(`out-of-level vocabulary inventory references missing card ${entry.cardId}`)
    else if (card.hanzi !== entry.hanzi) errors.push(`out-of-level vocabulary inventory card ${entry.cardId} does not match source hanzi ${entry.hanzi}`)
  }
  const aliasById = new Map<string, string>()
  for (const entry of inventory.vocabulary.canonicalAliases) {
    if (aliasById.has(entry.cardId)) errors.push(`duplicate canonical alias card id: ${entry.cardId}`)
    aliasById.set(entry.cardId, entry.canonicalHanzi)
    const card = cardById.get(entry.cardId)
    if (!card) errors.push(`canonical alias inventory references missing card ${entry.cardId}`)
    else if (card.hanzi !== entry.sourceHanzi) errors.push(`canonical alias inventory card ${entry.cardId} does not match source hanzi ${entry.sourceHanzi}`)
  }
  const officialCards = cards.filter((card) => !outOfLevelIds.has(card.id))
  const officialSourceHanzi = new Set(officialCards.map((card) => card.hanzi))
  for (const entry of inventory.vocabulary.canonicalAliases) {
    if (!officialCards.some((card) => card.id !== entry.cardId && card.hanzi === entry.canonicalHanzi)) {
      errors.push(`canonical alias ${entry.cardId} does not resolve to another official source card for ${entry.canonicalHanzi}`)
    }
  }
  const canonicalVocabulary = new Set<string>()
  for (const card of officialCards) {
    const canonicalHanzi = aliasById.get(card.id) ?? card.hanzi
    if (canonicalVocabulary.has(canonicalHanzi) && !aliasById.has(card.id)) {
      errors.push(`undeclared duplicate official vocabulary identity: ${card.hanzi}`)
    }
    canonicalVocabulary.add(canonicalHanzi)
  }
  if (officialSourceHanzi.size < canonicalVocabulary.size) errors.push('canonical vocabulary projection cannot exceed source vocabulary identities')
  if (canonicalVocabulary.size !== HSK1_CONTENT_INVENTORY_LOCK.counts.officialVocabulary) {
    errors.push(`official vocabulary inventory must resolve to exactly ${HSK1_CONTENT_INVENTORY_LOCK.counts.officialVocabulary} canonical entries`)
  }
  if (outOfLevelIds.size !== HSK1_CONTENT_INVENTORY_LOCK.counts.outOfLevelVocabulary) {
    errors.push(`out-of-level vocabulary inventory must contain exactly ${HSK1_CONTENT_INVENTORY_LOCK.counts.outOfLevelVocabulary} cards`)
  }
  return { officialVocabularyCount: canonicalVocabulary.size, outOfLevelVocabularyCount: outOfLevelIds.size }
}

function validateAssessmentQuestion(
  question: PrivateLesson['assessment']['questions'][number],
  label: string,
  cards: Set<string>,
  mediaIds: Set<string>,
  publicRuntime: Set<string>,
  ids: Set<string>,
  referencedMediaIds: Set<string>,
  errors: string[],
) {
  addUnique(ids, question.id, 'question', errors)
  if ([question.prompt, question.explanation, ...question.options.map((option) => option.text)].some(containsPrivateOrSourcePath)) {
    errors.push(`${label} must not expose a private or source path`)
  }
  const options = new Set<string>()
  for (const option of question.options) {
    addUnique(ids, option.id, 'option', errors)
    options.add(option.id)
  }
  if (!options.has(question.correctOptionId)) errors.push(`${label} must have exactly one correct option`)
  if (question.sourceCardId !== null && !cards.has(question.sourceCardId)) errors.push(`${label} references missing source card ${question.sourceCardId}`)
  if (question.kind === 'LISTENING' && !question.audioAssetIds?.length) errors.push(`listening ${label} must reference at least one audio asset`)
  for (const audioId of question.audioAssetIds ?? []) {
    referencedMediaIds.add(audioId)
    if (!mediaIds.has(audioId)) errors.push(`${label} references missing audio asset ${audioId}`)
    else if (!publicRuntime.has(audioId)) errors.push(`${label} audio asset ${audioId} is not a public course-media MP3`)
  }
}

function validateLesson(lesson: PrivateLesson, registration: CourseDocument['lessons'][number], media: MediaManifest, ids: Set<string>, referencedMediaIds: Set<string>, errors: string[]) {
  if (lesson.id !== registration.id) errors.push(`lesson file id ${lesson.id} does not match registration ${registration.id}`)
  if (lesson.order !== registration.order) errors.push(`lesson ${lesson.id} order does not match registration`)
  addUnique(ids, lesson.id, 'lesson', errors)
  const cards = new Set<string>()
  for (const card of lesson.deck.cards) {
    addUnique(ids, card.id, 'card', errors)
    cards.add(card.id)
  }
  const mediaIds = new Set(media.assets.map((asset) => asset.id))
  const publicRuntime = new Set(media.assets.filter((asset) => /^course-media\/[a-z0-9][a-z0-9/_-]*\.mp3$/.test(asset.runtimePath)).map((asset) => asset.id))
  const questions = new Set<string>()
  for (const question of lesson.assessment.questions) {
    validateAssessmentQuestion(question, `question ${question.id}`, cards, mediaIds, publicRuntime, ids, referencedMediaIds, errors)
    questions.add(question.id)
  }
  for (const question of lesson.checkpointQuestionBank ?? []) {
    validateAssessmentQuestion(question, `checkpoint bank question ${question.id}`, cards, mediaIds, publicRuntime, ids, referencedMediaIds, errors)
  }
  for (const step of lesson.steps) {
    addUnique(ids, step.id, 'step', errors)
    for (const audioId of step.audioAssetIds ?? []) {
      referencedMediaIds.add(audioId)
      if (!mediaIds.has(audioId)) errors.push(`step ${step.id} references missing audio asset ${audioId}`)
      else if (!publicRuntime.has(audioId)) errors.push(`step ${step.id} audio asset ${audioId} is not a public course-media MP3`)
    }
    if (step.type === 'VOCABULARY') for (const cardId of step.cardIds) if (!cards.has(cardId)) errors.push(`step ${step.id} references missing card ${cardId}`)
    if (step.type === 'ASSESSMENT') for (const questionId of step.questionIds) if (!questions.has(questionId)) errors.push(`step ${step.id} references missing question ${questionId}`)
  }
}

function validateCheckpoint(
  checkpoint: PrivateCheckpoint,
  registration: CourseDocument['checkpoints'][number],
  plannedLessons: Map<string, number>,
  lessons: PrivateLesson[],
  media: MediaManifest,
  ids: Set<string>,
  referencedMediaIds: Set<string>,
  errors: string[],
) {
  if (checkpoint.id !== registration.id) errors.push(`checkpoint file id ${checkpoint.id} does not match registration ${registration.id}`)
  if (checkpoint.order !== registration.order) errors.push(`checkpoint ${checkpoint.id} order does not match registration`)
  const lessonById = new Map(lessons.map((lesson) => [lesson.id, lesson]))
  const expectedLessonOrder = checkpoint.lessonIds
    .flatMap((lessonId) => lessonById.get(lessonId) ? [lessonId] : [])
    .sort((left, right) => lessonById.get(left)!.order - lessonById.get(right)!.order)
  if (expectedLessonOrder.length === checkpoint.lessonIds.length && expectedLessonOrder.some((lessonId, index) => lessonId !== checkpoint.lessonIds[index])) {
    errors.push(`checkpoint ${checkpoint.id} lesson scope must use canonical lesson order`)
  }
  const cumulativeLessonOrder = Math.min(registration.order * 5, 15)
  const cumulativeLessonIds = [...plannedLessons.entries()]
    .filter(([, order]) => order <= cumulativeLessonOrder)
    .sort(([, leftOrder], [, rightOrder]) => leftOrder - rightOrder)
    .map(([lessonId]) => lessonId)
  if (JSON.stringify(checkpoint.lessonIds) !== JSON.stringify(cumulativeLessonIds)) {
    errors.push(`checkpoint ${checkpoint.id} must cover exactly the canonical lessons through order ${cumulativeLessonOrder}`)
  }
  for (const lessonId of checkpoint.lessonIds) {
    if (!lessonById.has(lessonId)) errors.push(`checkpoint ${checkpoint.id} references missing lesson ${lessonId}`)
  }
  if ([checkpoint.titleVi, checkpoint.description].some(containsPrivateOrSourcePath)) {
    errors.push(`checkpoint ${checkpoint.id} public metadata must not expose a private or source path`)
  }

  const mediaIds = new Set(media.assets.map((asset) => asset.id))
  const publicRuntime = new Set(media.assets.filter((asset) => /^course-media\/[a-z0-9][a-z0-9/_-]*\.mp3$/.test(asset.runtimePath)).map((asset) => asset.id))
  const kindCounts = new Map<string, number>()
  const lessonCounts = new Map<string, number>()
  const sourceReferences = new Set<string>()
  for (const question of checkpoint.questions) {
    addUnique(ids, question.id, 'question', errors)
    kindCounts.set(question.kind, (kindCounts.get(question.kind) ?? 0) + 1)
    lessonCounts.set(question.lessonId, (lessonCounts.get(question.lessonId) ?? 0) + 1)
    if (!checkpoint.lessonIds.includes(question.lessonId)) {
      errors.push(`checkpoint question ${question.id} references lesson ${question.lessonId} outside checkpoint scope`)
    }
    const lesson = lessonById.get(question.lessonId)
    if ([question.prompt, question.explanation, ...question.options.map((option) => option.text)].some(containsPrivateOrSourcePath)) {
      errors.push(`checkpoint question ${question.id} must not expose a private or source path`)
    }
    const sourceReference = `${question.lessonId}\0${question.sourceQuestionId}`
    if (sourceReferences.has(sourceReference)) errors.push(`duplicate checkpoint source question reference: ${question.sourceQuestionId}`)
    sourceReferences.add(sourceReference)
    const sourceQuestion = [
      ...(lesson?.assessment.questions ?? []),
      ...(lesson?.checkpointQuestionBank ?? []),
    ].find((candidate) => candidate.id === question.sourceQuestionId)
    if (!sourceQuestion) {
      errors.push(`checkpoint question ${question.id} references missing source question ${question.sourceQuestionId}`)
    } else {
      const sourceCorrectIndex = sourceQuestion.options.findIndex((option) => option.id === sourceQuestion.correctOptionId)
      const checkpointCorrectIndex = question.options.findIndex((option) => option.id === question.correctOptionId)
      if (
        question.kind !== sourceQuestion.kind
        || question.prompt !== sourceQuestion.prompt
        || question.explanation !== sourceQuestion.explanation
        || question.sourceCardId !== sourceQuestion.sourceCardId
        || JSON.stringify(question.audioAssetIds ?? []) !== JSON.stringify(sourceQuestion.audioAssetIds ?? [])
        || JSON.stringify(question.options.map((option) => option.text)) !== JSON.stringify(sourceQuestion.options.map((option) => option.text))
        || checkpointCorrectIndex !== sourceCorrectIndex
      ) errors.push(`checkpoint question ${question.id} does not match source question ${question.sourceQuestionId}`)
    }
    const cards = new Set(lesson?.deck.cards.map((card) => card.id) ?? [])
    if (question.sourceCardId !== null && !cards.has(question.sourceCardId)) {
      errors.push(`checkpoint question ${question.id} references missing source card ${question.sourceCardId}`)
    }
    const options = new Set<string>()
    for (const option of question.options) {
      addUnique(ids, option.id, 'option', errors)
      options.add(option.id)
    }
    if (!options.has(question.correctOptionId)) errors.push(`checkpoint question ${question.id} must have exactly one correct option`)
    if (question.kind === 'LISTENING' && !question.audioAssetIds?.length) errors.push(`listening checkpoint question ${question.id} must reference at least one audio asset`)
    if (registration.order === 3 && question.kind === 'LISTENING') {
      if (question.audioAssetIds?.length !== 1) errors.push(`checkpoint ${checkpoint.id} listening question ${question.id} must use exactly one short source`)
      else if (!question.audioAssetIds[0]?.startsWith('hsk1-audio-course-')) errors.push(`checkpoint ${checkpoint.id} listening question ${question.id} must use a canonical course dialogue source`)
    }
    for (const audioId of question.audioAssetIds ?? []) {
      referencedMediaIds.add(audioId)
      if (!mediaIds.has(audioId)) errors.push(`checkpoint question ${question.id} references missing audio asset ${audioId}`)
      else if (!publicRuntime.has(audioId)) errors.push(`checkpoint question ${question.id} audio asset ${audioId} is not a public course-media MP3`)
    }
  }
  if (checkpoint.id === 'hsk1-checkpoint-03') {
    const listeningRows = checkpoint.questions
      .filter((question) => question.kind === 'LISTENING')
      .map((question) => [question.id, question.lessonId, question.sourceQuestionId, (question.audioAssetIds ?? []).join('\0'), question.sourceCardId ?? ''].join('\t'))
    if (JSON.stringify(listeningRows) !== JSON.stringify(HSK1_CHECKPOINT_THREE_LISTENING_LOCK)) {
      errors.push('checkpoint 3 listening provenance must match the ten reviewed source questions and tracks')
    }
  }
  const expectedKindCount = registration.order === 3 ? 10 : 5
  for (const kind of ['LISTENING', 'VOCABULARY', 'GRAMMAR', 'READING']) {
    if (kindCounts.get(kind) !== expectedKindCount) errors.push(`checkpoint ${checkpoint.id} must contain exactly ${expectedKindCount} ${kind} questions`)
  }
  const previousCheckpointLessonOrder = (registration.order - 1) * 5
  const currentStageLessonIds = [...plannedLessons.entries()]
    .filter(([, order]) => order > previousCheckpointLessonOrder && order <= cumulativeLessonOrder)
    .sort(([, leftOrder], [, rightOrder]) => leftOrder - rightOrder)
    .map(([lessonId]) => lessonId)
  const requiredLessonIds = registration.order === 3 ? checkpoint.lessonIds : currentStageLessonIds
  for (const lessonId of requiredLessonIds) {
    if ((lessonCounts.get(lessonId) ?? 0) < 2) errors.push(`checkpoint ${checkpoint.id} lesson ${lessonId} must contribute at least two questions`)
  }
  if (registration.order === 3) {
    for (let firstLessonOrder = 1; firstLessonOrder <= 11; firstLessonOrder += 5) {
      const stageLessonIds = [...plannedLessons.entries()]
        .filter(([, order]) => order >= firstLessonOrder && order < firstLessonOrder + 5)
        .map(([lessonId]) => lessonId)
      const stageQuestionCount = stageLessonIds.reduce((count, lessonId) => count + (lessonCounts.get(lessonId) ?? 0), 0)
      if (stageQuestionCount < 10) errors.push(`checkpoint ${checkpoint.id} must contain at least 10 questions from stage ${Math.ceil(firstLessonOrder / 5)}`)
    }
  } else {
    const currentStageQuestionCount = currentStageLessonIds.reduce((count, lessonId) => count + (lessonCounts.get(lessonId) ?? 0), 0)
    if (currentStageQuestionCount < 12) errors.push(`checkpoint ${checkpoint.id} must contain at least 12 questions from its current five-lesson stage`)
  }
}

function containsPrivateOrSourcePath(value: string) {
  return /(?:[a-z]:[\\/]|\\\\|(?:^|[\s(])(?:content|lessons|checkpoints|media|source)[\\/]|\.(?:pdf|json|mp3)\b|(?:source\s+page|page)\s+\d+)/i.test(value)
}

async function validateCourse(root: string, courseId: string, options: ValidationOptions = {}): Promise<ValidationResult> {
  const errors: string[] = []
  const contentRoot = resolve(root)
  if (isAbsolute(courseId) || courseId.includes('/') || courseId.includes('\\') || /^[a-z]:/i.test(courseId)) {
    throw new CourseValidationError([`invalid course id: ${courseId}`])
  }
  const courseRoot = resolve(contentRoot, courseId)
  if (!isWithin(contentRoot, courseRoot)) throw new CourseValidationError([`invalid course id: ${courseId}`])
  const document = await parseFile<CourseDocument>(resolve(courseRoot, 'course.json'), CourseDocumentSchema, `course ${courseId}`, errors)
  const media = await parseFile<MediaManifest>(resolve(courseRoot, 'media-manifest.json'), MediaManifestSchema, `media manifest for ${courseId}`, errors)
  const sourceFile = await parseOptionalFile<SourceManifest>(resolve(courseRoot, 'source-manifest.json'), SourceManifestSchema, `source manifest for ${courseId}`, errors)
  const source = sourceFile.status === 'valid' ? sourceFile.value : null
  let attestation: CourseContentAttestation | null = null
  if (sourceFile.status === 'missing') {
    if (options.allowAttestedSourceManifestOmission) {
      attestation = await parseFile<CourseContentAttestation>(resolve(courseRoot, 'course-content-attestation.json'), CourseContentAttestationSchema, `course content attestation for ${courseId}`, errors)
      if (!attestation) errors.push(`source manifest for ${courseId} is omitted without a valid sanitized course content attestation`)
    } else {
      errors.push(`source manifest for ${courseId} could not be read: file is missing`)
    }
  }
  if (!document || !media || sourceFile.status === 'invalid' || (!source && !attestation)) throw new CourseValidationError(errors)
  if (source) validateSourceManifest(courseId, source, media, errors)
  if (attestation) await validateCourseContentAttestation(courseRoot, courseId, document, attestation, errors)
  if (
    document.id === 'hsk1'
    && document.version >= 4
    && JSON.stringify(document.checkpoints) !== JSON.stringify(HSK1_CHECKPOINT_REGISTRATION_LOCK)
  ) {
    errors.push('complete HSK1 course must register exactly checkpoints 01, 02, and 03')
  }
  const ids = new Set<string>()
  addUnique(ids, document.id, 'course', errors)
  if (document.id !== courseId) errors.push(`course id ${document.id} does not match directory ${courseId}`)
  const stageIds = new Set<string>(); const stageOrders = new Set<number>(); const plannedLessonIds = new Set<string>(); const plannedLessonOrders = new Set<number>(); const plannedLessons = new Map<string, number>()
  for (const stage of document.stages) {
    if (stageIds.has(stage.id)) errors.push(`duplicate stage id: ${stage.id}`)
    stageIds.add(stage.id)
    if (stageOrders.has(stage.order)) errors.push(`duplicate stage order: ${stage.order}`)
    stageOrders.add(stage.order)
    for (const lesson of stage.lessons) {
      if (plannedLessonIds.has(lesson.id)) errors.push(`duplicate planned lesson id: ${lesson.id}`)
      plannedLessonIds.add(lesson.id)
      plannedLessons.set(lesson.id, lesson.order)
      if (plannedLessonOrders.has(lesson.order)) errors.push(`duplicate planned lesson order: ${lesson.order}`)
      plannedLessonOrders.add(lesson.order)
    }
  }
  if (!plannedLessonIds.has(document.completionLessonId)) errors.push(`completion lesson ${document.completionLessonId} is not a planned lesson`)
  const assetIds = new Set<string>()
  for (const asset of media.assets) {
    if (assetIds.has(asset.id)) errors.push(`duplicate audio asset id: ${asset.id}`)
    assetIds.add(asset.id)
  }
  const lessons: PrivateLesson[] = []
  const referencedMediaIds = new Set<string>()
  const lessonPaths = new Set<string>()
  for (const registration of document.lessons) {
    const plannedOrder = plannedLessons.get(registration.id)
    if (plannedOrder === undefined) errors.push(`registered lesson ${registration.id} is not a planned lesson`)
    else if (plannedOrder !== registration.order) errors.push(`registered lesson ${registration.id} order does not match planned lesson`)
    if (lessonPaths.has(registration.path)) errors.push(`duplicate lesson path: ${registration.path}`)
    lessonPaths.add(registration.path)
    const lessonPath = assetPath(courseRoot, registration.path, `lesson ${registration.id} path`, errors)
    if (!lessonPath) continue
    const lesson = await parseFile<PrivateLesson>(lessonPath.path, PrivateLessonSchema, `lesson ${registration.id}`, errors)
    if (!lesson) continue
    validateLesson(lesson, registration, media, ids, referencedMediaIds, errors)
    lessons.push(lesson)
  }
  const vocabularyCounts = validateSourceInventory(document, lessons, errors)
  const runtimeMediaRoot = resolve(contentRoot, '..', '..', 'apps', 'web', 'public', 'course-media')
  for (const asset of media.assets) {
    const sourcePath = mediaAssetPath(courseRoot, runtimeMediaRoot, asset.sourcePath, `source audio asset ${asset.id}`, errors)
    const runtimePath = mediaAssetPath(courseRoot, runtimeMediaRoot, asset.runtimePath, `runtime audio asset ${asset.id}`, errors)
    if (sourcePath) await verifyAsset(sourcePath, asset.sha256, `source audio asset ${asset.id}`, errors)
    if (runtimePath) await verifyAsset(runtimePath, asset.sha256, `runtime audio asset ${asset.id}`, errors)
  }
  const checkpointIds = new Set<string>()
  const checkpointOrders = new Set<number>()
  const checkpointPaths = new Set<string>()
  const checkpoints: PrivateCheckpoint[] = []
  for (const checkpoint of document.checkpoints) {
    addUnique(ids, checkpoint.id, 'checkpoint', errors)
    if (checkpointIds.has(checkpoint.id)) errors.push(`duplicate checkpoint id: ${checkpoint.id}`)
    checkpointIds.add(checkpoint.id)
    if (checkpointOrders.has(checkpoint.order)) errors.push(`duplicate checkpoint order: ${checkpoint.order}`)
    checkpointOrders.add(checkpoint.order)
    if (checkpointPaths.has(checkpoint.path)) errors.push(`duplicate checkpoint path: ${checkpoint.path}`)
    checkpointPaths.add(checkpoint.path)
    const checkpointPath = assetPath(courseRoot, checkpoint.path, `checkpoint ${checkpoint.id} path`, errors)
    if (!checkpointPath) continue
    const parsed = await parseFile<PrivateCheckpoint>(checkpointPath.path, PrivateCheckpointSchema, `checkpoint ${checkpoint.id}`, errors)
    if (!parsed) continue
    validateCheckpoint(parsed, checkpoint, plannedLessons, lessons, media, ids, referencedMediaIds, errors)
    checkpoints.push(parsed)
  }
  for (const asset of media.assets) if (!referencedMediaIds.has(asset.id)) errors.push(`media asset ${asset.id} is not referenced by course content`)
  if (source && options.sourceRoot) await verifyExternalSourceRoot(options.sourceRoot, source, errors)
  if (errors.length) throw new CourseValidationError(errors)
  const projectedLessons = lessons
    .sort((a, b) => a.order - b.order)
    .map(({ checkpointQuestionBank: _privateCheckpointQuestionBank, ...lesson }) => lesson)
  const introAudioCount = media.assets.filter((asset) => asset.id === 'hsk1-audio-course-intro').length
  const course: PrivateCourse = { id: document.id, version: document.version, title: document.title, completionLessonId: document.completionLessonId, stages: document.stages.map((stage) => ({ ...stage, lessons: [...stage.lessons].sort((left, right) => left.order - right.order) })).sort((left, right) => left.order - right.order), lessons: projectedLessons, checkpoints: checkpoints.sort((a, b) => a.order - b.order), audio: media.assets.map(({ id, runtimePath }) => ({ id, runtimePath })) }
  return { course, report: { courseId: course.id, lessonCount: lessons.length, checkpointCount: document.checkpoints.length, officialVocabularyCount: vocabularyCounts.officialVocabularyCount, outOfLevelVocabularyCount: vocabularyCounts.outOfLevelVocabularyCount, lessonAudioCount: media.assets.length - introAudioCount, introAudioCount, sourceAudioCount: media.assets.filter((asset) => asset.sourcePath.length > 0).length, runtimeAudioCount: media.assets.filter((asset) => asset.runtimePath.length > 0).length, sourceAggregateSha256: source?.aggregateSha256 ?? attestation?.sourceAggregateSha256 ?? HSK1_SOURCE_LOCK.aggregateSha256, sourceVerificationSnapshotSha256: source?.verificationSnapshot.sha256 ?? attestation?.sourceVerificationSnapshotSha256 ?? HSK1_SOURCE_LOCK.verificationSnapshotSha256 } }
}

export async function loadCourse(root: string, courseId: string): Promise<PrivateCourse> {
  return (await validateCourse(root, courseId, { allowAttestedSourceManifestOmission: true })).course
}

export async function validateCourseRoot(root: string, options: { sourceRoot?: string } = {}): Promise<CourseValidationReport> {
  const courseIds = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
  if (courseIds.length === 0) throw new CourseValidationError(['no course directories found'])
  const results = await Promise.allSettled(courseIds.map((courseId) => validateCourse(root, courseId, options)))
  const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : [])
  if (errors.length) throw new CourseValidationError(errors)
  const reports = results.flatMap((result) => result.status === 'fulfilled' ? [result.value.report] : [])
  if (reports.length !== 1) throw new CourseValidationError(['validateCourseRoot requires exactly one course'])
  return reports[0] as CourseValidationReport
}

export async function writeCourseContentAttestation(root: string, courseId: string): Promise<CourseContentAttestation> {
  const { course, report } = await validateCourse(root, courseId)
  const courseRoot = resolve(root, courseId)
  const document = JSON.parse(await readFile(resolve(courseRoot, 'course.json'), 'utf8')) as CourseDocument
  const registeredContent = await registeredContentSha256(courseRoot, document)
  if (!registeredContent) throw new CourseValidationError(['registered course content could not be attested'])
  const attestation: CourseContentAttestation = {
    schema: 'hanzi-course-content-attestation/v2',
    courseId: course.id,
    courseVersion: course.version,
    sourceAggregateSha256: report.sourceAggregateSha256,
    sourceVerificationSnapshotSha256: report.sourceVerificationSnapshotSha256,
    courseDocumentSha256: await fileSha256(resolve(courseRoot, 'course.json')),
    mediaManifestSha256: await fileSha256(resolve(courseRoot, 'media-manifest.json')),
    registeredContentSha256: registeredContent,
  }
  await writeFile(resolve(courseRoot, 'course-content-attestation.json'), `${JSON.stringify(attestation, null, 2)}\n`, 'utf8')
  return attestation
}

export function officialDeckSeeds(course: PrivateCourse): OfficialDeckSeed[] {
  return course.lessons.map((lesson) => ({ id: lesson.deck.id, title: lesson.deck.title, description: lesson.deck.description, cards: lesson.deck.cards.map((card) => ({ ...card })) }))
}
