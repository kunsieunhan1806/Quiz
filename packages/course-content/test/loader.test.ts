import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Value } from '@sinclair/typebox/value'

import {
  loadCourse,
  officialDeckSeeds,
  validateCourseRoot,
  writeCourseContentAttestation,
} from '../src/index.js'
import { PrivateLessonSchema } from '../src/schema.js'

const fixtureRoots: string[] = []
const fixtureSourceVerificationPaths = [
  '.DS_Store',
  ...Array.from({ length: 5 }, (_, index) => `documents/source-${String(index + 1).padStart(2, '0')}.pdf`),
  'media/source.mp3',
  ...Array.from({ length: 122 }, (_, index) => `media/source-${String(index + 2).padStart(3, '0')}.mp3`),
]

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function sourceMappingSha256(assets: Array<{ sourcePath: string; runtimePath: string; sha256: string }>) {
  const hash = createHash('sha256')
  assets.forEach((asset) => hash.update(`${asset.sourcePath}\t${asset.runtimePath}\t${asset.sha256}\n`, 'utf8'))
  return hash.digest('hex')
}

async function writeJson(path: string, value: unknown) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

async function writeFixtureAttestation(root: string, overrides: Record<string, unknown> = {}) {
  const courseRoot = join(root, 'hsk1')
  const attestation = { ...await writeCourseContentAttestation(root, 'hsk1'), ...overrides }
  await writeJson(join(courseRoot, 'course-content-attestation.json'), attestation)
  return attestation
}

async function createFixture({ invalid = false, corruptRuntime = false, checkpointPath, documentCourseId = 'hsk1', publicRuntime = true, configuredRuntimePath }: { invalid?: boolean; corruptRuntime?: boolean; checkpointPath?: string; documentCourseId?: string; publicRuntime?: boolean; configuredRuntimePath?: string } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'hanzi-course-content-'))
  fixtureRoots.push(workspace)
  const root = join(workspace, 'content', 'courses')
  const courseRoot = join(root, 'hsk1')
  const mediaRoot = join(courseRoot, 'media')
  await mkdir(mediaRoot, { recursive: true })

  const audio = 'fixture audio'
  await writeFile(join(mediaRoot, 'source.mp3'), audio)
  const runtimePath = configuredRuntimePath ?? (publicRuntime ? 'course-media/hsk1/course/01-01.mp3' : 'media/runtime.mp3')
  const runtimeFile = publicRuntime
    ? join(workspace, 'apps', 'web', 'public', ...runtimePath.split('/'))
    : join(courseRoot, runtimePath)
  await mkdir(dirname(runtimeFile), { recursive: true })
  await writeFile(runtimeFile, corruptRuntime ? 'changed audio' : audio)

  const cards = [{ id: 'hsk1-lesson-01-card-01', hanzi: '你', pinyin: 'nǐ', meaningVi: 'bạn', exampleZh: '你好', examplePinyin: 'nǐ hǎo', exampleVi: 'xin chào' }]
  const questions = [{
    id: 'hsk1-lesson-01-question-01', kind: 'VOCABULARY', prompt: 'Bạn nói “bạn” thế nào?',
    options: [{ id: 'hsk1-lesson-01-option-01', text: '你' }, { id: 'hsk1-lesson-01-option-02', text: '好' }],
    correctOptionId: 'hsk1-lesson-01-option-01', explanation: '你 means bạn.', sourceCardId: 'hsk1-lesson-01-card-01',
  }]
  const steps = [
    { id: 'hsk1-lesson-01-step-overview', type: 'OVERVIEW', title: 'Overview', body: 'Welcome.' },
    { id: 'hsk1-lesson-01-step-vocabulary', type: 'VOCABULARY', title: 'Vocabulary', cardIds: [cards[0].id] },
    { id: 'hsk1-lesson-01-step-dialogue', type: 'DIALOGUE', title: 'Dialogue', lines: [{ speaker: 'A', hanzi: '你好', pinyin: 'nǐ hǎo', vietnamese: 'Xin chào' }], audioAssetIds: ['hsk1-audio-01'] },
    { id: 'hsk1-lesson-01-step-grammar', type: 'GRAMMAR', title: 'Grammar', explanation: 'A greeting.' },
    { id: 'hsk1-lesson-01-step-pronunciation', type: 'PRONUNCIATION_WRITING', title: 'Pronunciation', prompts: ['Say nǐ.'], writingTargets: ['你'] },
    { id: invalid ? 'hsk1-lesson-01-step-overview' : 'hsk1-lesson-01-step-assessment', type: 'ASSESSMENT', title: 'Assessment', questionIds: [questions[0].id] },
  ]

  await writeJson(join(courseRoot, 'course.json'), { id: documentCourseId, version: 1, title: 'HSK 1', completionLessonId: 'hsk1-lesson-01', stages: [{ id: 'foundation', order: 1, titleVi: 'Nền tảng', lessons: [{ id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào' }] }], lessons: [{ id: 'hsk1-lesson-01', order: 1, path: 'lessons/01-ni-hao.json' }], checkpoints: checkpointPath ? [{ id: 'hsk1-checkpoint-01', order: 1, path: checkpointPath }] : [] })
  await mkdir(join(courseRoot, 'lessons'))
  await writeJson(join(courseRoot, 'lessons', '01-ni-hao.json'), { id: 'hsk1-lesson-01', version: 1, order: 1, titleZh: '你好', titleVi: 'Xin chào', description: 'A first HSK lesson.', deck: { id: 'hsk1-deck-01', title: 'Lesson 1', description: 'Official Lesson 1 deck.', cards }, steps, assessment: { questions } })
  const selectedAssets = [{ sourcePath: 'media/source.mp3', runtimePath: invalid ? 'media/missing.mp3' : runtimePath, sha256: sha256(audio) }]
  const selectedAssetsSha256 = sourceMappingSha256(selectedAssets)
  await writeJson(join(courseRoot, 'media-manifest.json'), { sourceMappingSha256: selectedAssetsSha256, assets: [{ id: 'hsk1-audio-01', sourcePath: 'media/source.mp3', runtimePath: invalid ? 'media/missing.mp3' : runtimePath, sha256: sha256(audio) }] })
  await writeJson(join(courseRoot, 'source-manifest.json'), {
    sourceRoot: 'external HSK1 corpus (verification only)',
    aggregateSha256: 'e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca',
    selectedAssetsSha256,
    verificationSnapshot: {
      algorithm: 'ordered-relative-path-tab-sha256-utf8-crlf-v1',
      sha256: '722f9808cd1fe1643c34e43ecdddbbdbbdf86824e27132f74dd5c8f62525ed55',
      orderedPaths: fixtureSourceVerificationPaths,
    },
    inventory: { fileCount: 129, pdfCount: 5, mp3Count: 123, pageCount: 354, audioDuration: 'about 4h20m' },
    selectedAssets,
  })
  return root
}

afterEach(async () => {
  await Promise.all(fixtureRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('course content loader', () => {
  it('requires an explicit positive content version on every lesson document', async () => {
    const fixtureRoot = await createFixture()
    const lessonPath = join(fixtureRoot, 'hsk1', 'lessons', '01-ni-hao.json')
    const lesson = JSON.parse(await readFile(lessonPath, 'utf8')) as Record<string, unknown>
    const withoutVersion = { ...lesson }
    delete withoutVersion.version

    expect(Value.Check(PrivateLessonSchema, lesson)).toBe(true)
    expect(Value.Check(PrivateLessonSchema, withoutVersion)).toBe(false)
  })

  it('keeps the production HSK 1 roadmap at exactly three stages and fifteen ordered slots', async () => {
    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')
    const plannedLessons = course.stages.flatMap((stage) => stage.lessons)

    expect(course.version).toBe(2)
    expect(course.stages).toHaveLength(3)
    expect(course.stages.map((stage) => stage.titleVi)).toEqual(['Nền tảng', 'Giao tiếp hằng ngày', 'Vận dụng'])
    expect(plannedLessons.map((lesson) => lesson.order)).toEqual(Array.from({ length: 15 }, (_, index) => index + 1))
    expect(plannedLessons.map((lesson) => lesson.id)).toEqual(Array.from({ length: 15 }, (_, index) => `hsk1-lesson-${String(index + 1).padStart(2, '0')}`))
    expect(plannedLessons.map((lesson) => lesson.titleZh)).toEqual([
      '你好', '谢谢你', '你叫什么名字', '她是我的汉语老师', '她女儿今年二十岁',
      '我会说汉语', '今天几号', '我想喝茶', '你儿子在哪儿工作', '我能坐这儿吗',
      '现在几点', '明天天气怎么样', '他在学做中国菜呢', '她买了不少衣服', '我是坐飞机来的',
    ])
    expect(course.lessons.map((lesson) => (lesson as typeof lesson & { version?: number }).version)).toEqual([1, 1, 1, 1, 1])
  })

  it('loads the exact first five canonical lessons and their complete public audio inventory', async () => {
    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')

    expect(course.lessons.map((lesson) => [lesson.order, lesson.titleZh])).toEqual([
      [1, '你好'],
      [2, '谢谢你'],
      [3, '你叫什么名字'],
      [4, '她是我的汉语老师'],
      [5, '她女儿今年二十岁'],
    ])
    expect(course.lessons.every((lesson) => lesson.steps.map((step) => step.type).join(',') === 'OVERVIEW,VOCABULARY,DIALOGUE,GRAMMAR,PRONUNCIATION_WRITING,ASSESSMENT')).toBe(true)
    expect(course.lessons.map((lesson) => lesson.deck.cards.length)).toEqual([6, 4, 9, 10, 10])
    expect(course.lessons.map((lesson) => lesson.steps.find((step) => step.type === 'PRONUNCIATION_WRITING')?.writingTargets.length)).toEqual([10, 6, 13, 13, 22])
    expect(course.lessons.every((lesson) => lesson.assessment.questions.length === 4)).toBe(true)
    expect(course.lessons.every((lesson) => lesson.assessment.questions.map((question) => question.kind).join(',') === 'LISTENING,READING,VOCABULARY,GRAMMAR')).toBe(true)

    const intro = course.audio.filter((asset) => asset.id === 'hsk1-audio-course-intro')
    const lessonAudio = course.audio.filter((asset) => asset.id !== 'hsk1-audio-course-intro')
    expect(lessonAudio).toHaveLength(59)
    expect(intro).toEqual([{ id: 'hsk1-audio-course-intro', runtimePath: 'course-media/hsk1/course/00-intro.mp3' }])
    expect(course.audio).toHaveLength(60)
    expect(new Set(course.audio.map((asset) => asset.runtimePath)).size).toBe(60)
    expect(course.audio.every((asset) => /^course-media\/hsk1\/(?:course|workbook)\/[a-z0-9-]+\.mp3$/.test(asset.runtimePath))).toBe(true)

    const runtimeById = new Map(course.audio.map((asset) => [asset.id, asset.runtimePath]))
    const declaredAudioIds = course.lessons.flatMap((lesson) => [
      ...lesson.steps.flatMap((step) => step.audioAssetIds ?? []),
      ...lesson.assessment.questions.flatMap((question) => question.audioAssetIds ?? []),
    ])
    expect(declaredAudioIds.every((id) => runtimeById.has(id))).toBe(true)
    expect(declaredAudioIds.every((id) => runtimeById.get(id)?.startsWith('course-media/hsk1/'))).toBe(true)
  })

  it('loads one exact private lesson with validated assessment references', async () => {
    const fixtureRoot = await createFixture()
    const course = await loadCourse(fixtureRoot, 'hsk1')
    expect(course.lessons).toHaveLength(1)
    expect(course.lessons[0]?.id).toBe('hsk1-lesson-01')
    expect(course.stages).toEqual([{ id: 'foundation', order: 1, titleVi: 'Nền tảng', lessons: [{ id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào' }] }])
    expect(course.lessons[0]?.assessment.questions.every((question) => question.options.some((option) => option.id === question.correctOptionId))).toBe(true)
    expect(officialDeckSeeds(course)).toEqual([{ id: 'hsk1-deck-01', title: 'Lesson 1', description: 'Official Lesson 1 deck.', cards: expect.arrayContaining([expect.objectContaining({ id: 'hsk1-lesson-01-card-01', hanzi: '你' })]) }])
    expect(course).not.toHaveProperty('sourceManifest')
    expect(course).not.toHaveProperty('aggregateSha256')
  })

  it('requires the source manifest and locks its canonical aggregate and inventory declaration', async () => {
    const missingRoot = await createFixture()
    await rm(join(missingRoot, 'hsk1', 'source-manifest.json'))
    await expect(loadCourse(missingRoot, 'hsk1')).rejects.toThrow(/source manifest.*attestation/i)

    const tamperedRoot = await createFixture()
    const sourcePath = join(tamperedRoot, 'hsk1', 'source-manifest.json')
    const source = JSON.parse(await readFile(sourcePath, 'utf8')) as { aggregateSha256: string; inventory: { fileCount: number } }
    source.aggregateSha256 = '0'.repeat(64)
    source.inventory.fileCount = 128
    await writeJson(sourcePath, source)
    await expect(loadCourse(tamperedRoot, 'hsk1')).rejects.toThrow(/canonical aggregate.*inventory fileCount/i)
  })

  it('rejects source-to-runtime mapping deletion, hash tamper, and path drift', async () => {
    const deletedRoot = await createFixture()
    const deletedPath = join(deletedRoot, 'hsk1', 'source-manifest.json')
    const deleted = JSON.parse(await readFile(deletedPath, 'utf8')) as { selectedAssets: unknown[] }
    deleted.selectedAssets = []
    await writeJson(deletedPath, deleted)
    await expect(loadCourse(deletedRoot, 'hsk1')).rejects.toThrow(/missing source mapping.*hsk1-audio-01/i)

    const driftRoot = await createFixture()
    const driftPath = join(driftRoot, 'hsk1', 'source-manifest.json')
    const drift = JSON.parse(await readFile(driftPath, 'utf8')) as { selectedAssets: Array<{ runtimePath: string; sha256: string }> }
    drift.selectedAssets[0]!.runtimePath = 'course-media/hsk1/drift.mp3'
    drift.selectedAssets[0]!.sha256 = '0'.repeat(64)
    await writeJson(driftPath, drift)
    await expect(loadCourse(driftRoot, 'hsk1')).rejects.toThrow(/source mapping.*(?:runtime path|hash).*hsk1-audio-01/i)

    const sourceDriftRoot = await createFixture()
    const sourceDriftPath = join(sourceDriftRoot, 'hsk1', 'source-manifest.json')
    const sourceDrift = JSON.parse(await readFile(sourceDriftPath, 'utf8')) as { selectedAssets: Array<{ sourcePath: string }> }
    sourceDrift.selectedAssets[0]!.sourcePath = fixtureSourceVerificationPaths[1]!
    await writeJson(sourceDriftPath, sourceDrift)
    await expect(loadCourse(sourceDriftRoot, 'hsk1')).rejects.toThrow(/selected source mapping SHA-256/i)
  })

  it('accepts a missing source manifest only with a current sanitized build attestation', async () => {
    const missingRoot = await createFixture()
    await rm(join(missingRoot, 'hsk1', 'source-manifest.json'))
    await expect(loadCourse(missingRoot, 'hsk1')).rejects.toThrow(/source manifest.*attestation/i)

    const attestedRoot = await createFixture()
    const attestation = await writeFixtureAttestation(attestedRoot)
    expect(attestation).toEqual({
      schema: 'hanzi-course-content-attestation/v2',
      courseId: 'hsk1',
      courseVersion: 1,
      sourceAggregateSha256: 'e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca',
      sourceVerificationSnapshotSha256: '722f9808cd1fe1643c34e43ecdddbbdbbdf86824e27132f74dd5c8f62525ed55',
      courseDocumentSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      mediaManifestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      registeredContentSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(Object.keys(attestation)).toHaveLength(8)
    expect(Object.values(attestation).some((value) => typeof value === 'string' && /(?:lessons|checkpoints)[\\/]|\.json$/i.test(value))).toBe(false)
    await rm(join(attestedRoot, 'hsk1', 'source-manifest.json'))
    await expect(loadCourse(attestedRoot, 'hsk1')).resolves.toMatchObject({ id: 'hsk1' })
    await expect(validateCourseRoot(attestedRoot)).rejects.toThrow(/source manifest.*could not be read/i)
  })

  it('rejects tampered or stale build attestations', async () => {
    const tamperedRoot = await createFixture()
    await writeFixtureAttestation(tamperedRoot, { sourceAggregateSha256: '0'.repeat(64) })
    await rm(join(tamperedRoot, 'hsk1', 'source-manifest.json'))
    await expect(loadCourse(tamperedRoot, 'hsk1')).rejects.toThrow(/attestation.*canonical aggregate/i)

    const staleCourseRoot = await createFixture()
    await writeFixtureAttestation(staleCourseRoot)
    const coursePath = join(staleCourseRoot, 'hsk1', 'course.json')
    const course = JSON.parse(await readFile(coursePath, 'utf8')) as { title: string }
    course.title = 'Stale attestation'
    await writeJson(coursePath, course)
    await rm(join(staleCourseRoot, 'hsk1', 'source-manifest.json'))
    await expect(loadCourse(staleCourseRoot, 'hsk1')).rejects.toThrow(/attestation.*course document SHA-256/i)

    const staleMediaRoot = await createFixture()
    await writeFixtureAttestation(staleMediaRoot)
    const mediaPath = join(staleMediaRoot, 'hsk1', 'media-manifest.json')
    await writeFile(mediaPath, `${(await readFile(mediaPath, 'utf8')).trim()}\n\n`)
    await rm(join(staleMediaRoot, 'hsk1', 'source-manifest.json'))
    await expect(loadCourse(staleMediaRoot, 'hsk1')).rejects.toThrow(/attestation.*media manifest SHA-256/i)
  })

  it.each([
    ['lesson', 'missing'],
    ['lesson', 'tampered'],
    ['checkpoint', 'missing'],
    ['checkpoint', 'tampered'],
  ] as const)('rejects a %s document that is %s after a sanitized attestation is emitted', async (kind, mutation) => {
    const fixtureRoot = await createFixture()
    const courseRoot = join(fixtureRoot, 'hsk1')
    let registeredPath = join(courseRoot, 'lessons', '01-ni-hao.json')
    if (kind === 'checkpoint') {
      const coursePath = join(courseRoot, 'course.json')
      const course = JSON.parse(await readFile(coursePath, 'utf8')) as { checkpoints: unknown[] }
      course.checkpoints = [{ id: 'hsk1-checkpoint-01', order: 1, path: 'checkpoints/01-foundation.json' }]
      await writeJson(coursePath, course)
      registeredPath = join(courseRoot, 'checkpoints', '01-foundation.json')
      await mkdir(dirname(registeredPath), { recursive: true })
      await writeJson(registeredPath, { id: 'hsk1-checkpoint-01', title: 'Foundation checkpoint' })
    }
    await writeFixtureAttestation(fixtureRoot)
    await rm(join(courseRoot, 'source-manifest.json'))

    if (mutation === 'missing') await rm(registeredPath)
    else {
      const registered = JSON.parse(await readFile(registeredPath, 'utf8')) as Record<string, unknown>
      if (kind === 'lesson') registered.titleVi = 'Tampered after attestation'
      else registered.title = 'Tampered after attestation'
      await writeJson(registeredPath, registered)
    }

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/attestation.*registered content SHA-256/i)
  })

  it('requires every selected media mapping to be referenced by course content', async () => {
    const fixtureRoot = await createFixture()
    const lessonPath = join(fixtureRoot, 'hsk1', 'lessons', '01-ni-hao.json')
    const lesson = JSON.parse(await readFile(lessonPath, 'utf8')) as { steps: Array<{ type: string }> }
    lesson.steps = lesson.steps.filter((step) => step.type !== 'DIALOGUE')
    await writeJson(lessonPath, lesson)

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/media asset hsk1-audio-01 is not referenced by course content/i)
  })

  it('verifies the external source tree only when a source root is supplied explicitly', async () => {
    const fixtureRoot = await createFixture()
    const externalRoot = await mkdtemp(join(tmpdir(), 'hanzi-course-source-'))
    fixtureRoots.push(externalRoot)
    await mkdir(join(externalRoot, 'media'), { recursive: true })
    await writeFile(join(externalRoot, 'media', 'source.mp3'), 'tampered source audio')

    await expect(validateCourseRoot(fixtureRoot)).resolves.toMatchObject({ courseId: 'hsk1' })
    await expect(validateCourseRoot(fixtureRoot, { sourceRoot: externalRoot })).rejects.toThrow(/external source (?:inventory|file set).*selected source asset.*SHA-256 mismatch/i)
  })

  it('requires listening-question audio mappings to resolve through the media manifest', async () => {
    const fixtureRoot = await createFixture()
    const lessonPath = join(fixtureRoot, 'hsk1', 'lessons', '01-ni-hao.json')
    const lesson = JSON.parse(await readFile(lessonPath, 'utf8')) as { assessment: { questions: Array<Record<string, unknown>> } }
    lesson.assessment.questions[0]!.kind = 'LISTENING'
    lesson.assessment.questions[0]!.audioAssetIds = ['missing-listening-track']
    await writeJson(lessonPath, lesson)

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/question hsk1-lesson-01-question-01 references missing audio asset missing-listening-track/i)
  })

  it('rejects a lesson step that references a missing audio asset', async () => {
    const fixtureRoot = await createFixture()
    const lessonPath = join(fixtureRoot, 'hsk1', 'lessons', '01-ni-hao.json')
    const lesson = JSON.parse(await readFile(lessonPath, 'utf8')) as { steps: Array<{ type: string; audioAssetIds?: string[] }> }
    lesson.steps.find((step) => step.type === 'DIALOGUE')!.audioAssetIds = ['missing-step-track']
    await writeJson(lessonPath, lesson)

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/step hsk1-lesson-01-step-dialogue references missing audio asset missing-step-track/i)
  })

  it.each([
    ['private runtime path', { publicRuntime: false }],
    ['non-MP3 public runtime path', { configuredRuntimePath: 'course-media/hsk1/course/01-01.wav' }],
  ] as const)('rejects lesson step audio with a %s', async (_label, options) => {
    const fixtureRoot = await createFixture(options)

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/step hsk1-lesson-01-step-dialogue audio asset hsk1-audio-01 is not a public course-media MP3/i)
  })

  it('maps the production listening question to its workbook tracks', async () => {
    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')
    const listening = course.lessons[0]!.assessment.questions.find((question) => question.kind === 'LISTENING')

    expect(listening?.audioAssetIds).toEqual(['hsk1-audio-workbook-01-04', 'hsk1-audio-workbook-01-05'])
  })

  it('loads runtime media from the trusted application public root', async () => {
    const fixtureRoot = await createFixture({ publicRuntime: true })
    await expect(loadCourse(fixtureRoot, 'hsk1')).resolves.toMatchObject({ id: 'hsk1' })
  })

  it('rejects a runtime media path that escapes the trusted application public root', async () => {
    const fixtureRoot = await createFixture({ configuredRuntimePath: 'course-media/hsk1/../../outside.mp3' })
    await expect(validateCourseRoot(fixtureRoot)).rejects.toThrow(/runtime audio asset.*escapes/i)
  })

  it('rejects duplicate IDs and missing media', async () => {
    const invalidFixtureRoot = await createFixture({ invalid: true })
    await expect(validateCourseRoot(invalidFixtureRoot)).rejects.toThrow(/duplicate step id.*missing audio asset/i)
  })

  it('rejects duplicate stage or slot metadata, unplanned registrations, and an unplanned completion lesson', async () => {
    const fixtureRoot = await createFixture()
    const coursePath = join(fixtureRoot, 'hsk1', 'course.json')
    const document = JSON.parse(await readFile(coursePath, 'utf8')) as Record<string, unknown>
    document.stages = [
      { id: 'foundation', order: 1, titleVi: 'Nền tảng', lessons: [{ id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào' }] },
      { id: 'foundation', order: 1, titleVi: 'Trùng', lessons: [{ id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Trùng' }] },
    ]
    document.completionLessonId = 'missing-completion'
    document.lessons = [{ id: 'unplanned-lesson', order: 1, path: 'lessons/01-ni-hao.json' }]
    await writeJson(coursePath, document)

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/duplicate stage id.*duplicate stage order.*duplicate planned lesson id.*completion lesson.*registered lesson unplanned-lesson is not a planned lesson/i)
  })

  it('rejects a runtime asset whose bytes do not match its SHA-256', async () => {
    const fixtureRoot = await createFixture({ corruptRuntime: true })
    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/SHA-256 mismatch.*runtime/i)
  })

  it('reports validated lesson, checkpoint, source audio, and runtime audio counts', async () => {
    const fixtureRoot = await createFixture()
    await expect(validateCourseRoot(fixtureRoot)).resolves.toEqual({
      courseId: 'hsk1', lessonCount: 1, checkpointCount: 0, sourceAudioCount: 1, runtimeAudioCount: 1,
      sourceAggregateSha256: 'e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca',
      sourceVerificationSnapshotSha256: '722f9808cd1fe1643c34e43ecdddbbdbbdf86824e27132f74dd5c8f62525ed55',
    })
  })

  it('rejects a registered checkpoint whose file is missing', async () => {
    const fixtureRoot = await createFixture({ checkpointPath: 'checkpoints/missing.json' })

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/checkpoint hsk1-checkpoint-01.*could not be read/i)
  })

  it('rejects a traversal course ID even when the escaped course document matches it', async () => {
    const fixtureRoot = await createFixture({ documentCourseId: '../hsk1' })

    await expect(loadCourse(join(fixtureRoot, 'hsk1'), '../hsk1')).rejects.toThrow(/invalid course id/i)
  })
})
