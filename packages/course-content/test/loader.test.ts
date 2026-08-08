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
} from '../src/index.js'
import { PrivateLessonSchema } from '../src/schema.js'

const fixtureRoots: string[] = []

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

async function writeJson(path: string, value: unknown) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

async function createFixture({ invalid = false, corruptRuntime = false, checkpointPath, documentCourseId = 'hsk1', publicRuntime = false, configuredRuntimePath }: { invalid?: boolean; corruptRuntime?: boolean; checkpointPath?: string; documentCourseId?: string; publicRuntime?: boolean; configuredRuntimePath?: string } = {}) {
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
  await writeJson(join(courseRoot, 'media-manifest.json'), { assets: [{ id: 'hsk1-audio-01', sourcePath: 'media/source.mp3', runtimePath: invalid ? 'media/missing.mp3' : runtimePath, sha256: sha256(audio) }] })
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
    const { version: _version, ...withoutVersion } = lesson

    expect(Value.Check(PrivateLessonSchema, lesson)).toBe(true)
    expect(Value.Check(PrivateLessonSchema, withoutVersion)).toBe(false)
  })

  it('keeps the production HSK 1 roadmap at exactly three stages and fifteen ordered slots', async () => {
    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')
    const plannedLessons = course.stages.flatMap((stage) => stage.lessons)

    expect(course.stages).toHaveLength(3)
    expect(plannedLessons.map((lesson) => lesson.order)).toEqual(Array.from({ length: 15 }, (_, index) => index + 1))
    expect(plannedLessons.map((lesson) => lesson.id)).toEqual(Array.from({ length: 15 }, (_, index) => `hsk1-lesson-${String(index + 1).padStart(2, '0')}`))
    expect(course.lessons.map((lesson) => (lesson as typeof lesson & { version?: number }).version)).toEqual([1])
  })

  it('loads one exact private lesson with validated assessment references', async () => {
    const fixtureRoot = await createFixture()
    const course = await loadCourse(fixtureRoot, 'hsk1')
    expect(course.lessons).toHaveLength(1)
    expect(course.lessons[0]?.id).toBe('hsk1-lesson-01')
    expect(course.stages).toEqual([{ id: 'foundation', order: 1, titleVi: 'Nền tảng', lessons: [{ id: 'hsk1-lesson-01', order: 1, titleZh: '你好', titleVi: 'Xin chào' }] }])
    expect(course.lessons[0]?.assessment.questions.every((question) => question.options.some((option) => option.id === question.correctOptionId))).toBe(true)
    expect(officialDeckSeeds(course)).toEqual([{ id: 'hsk1-deck-01', title: 'Lesson 1', description: 'Official Lesson 1 deck.', cards: expect.arrayContaining([expect.objectContaining({ id: 'hsk1-lesson-01-card-01', hanzi: '你' })]) }])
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
    await expect(validateCourseRoot(fixtureRoot)).resolves.toEqual({ courseId: 'hsk1', lessonCount: 1, checkpointCount: 0, sourceAudioCount: 1, runtimeAudioCount: 1 })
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
