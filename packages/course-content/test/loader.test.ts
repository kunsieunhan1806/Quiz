import { createHash } from 'node:crypto'
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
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

async function writeCheckpointFixture(root: string, mutate?: (checkpoint: Record<string, unknown>) => void) {
  const courseRoot = join(root, 'hsk1')
  const coursePath = join(courseRoot, 'course.json')
  const course = JSON.parse(await readFile(coursePath, 'utf8')) as { checkpoints: unknown[] }
  course.checkpoints = [{ id: 'hsk1-checkpoint-01', order: 1, path: 'checkpoints/checkpoint-01.json' }]
  await writeJson(coursePath, course)
  const kinds = ['LISTENING', 'VOCABULARY', 'GRAMMAR', 'READING'] as const
  const sourceQuestions = kinds.flatMap((kind) => Array.from({ length: 5 }, (_, index) => ({
    id: `hsk1-lesson-01-source-${kind.toLowerCase()}-${index + 1}`,
    kind,
    prompt: `${kind} checkpoint question ${index + 1}`,
    ...(kind === 'LISTENING' ? { audioAssetIds: ['hsk1-audio-01'] } : {}),
    options: [
      { id: `hsk1-lesson-01-source-option-${kind.toLowerCase()}-${index + 1}-a`, text: 'A' },
      { id: `hsk1-lesson-01-source-option-${kind.toLowerCase()}-${index + 1}-b`, text: 'B' },
    ],
    correctOptionId: `hsk1-lesson-01-source-option-${kind.toLowerCase()}-${index + 1}-a`,
    explanation: 'Fixture checkpoint explanation.',
    sourceCardId: 'hsk1-lesson-01-card-01',
  })))
  const lessonPath = join(courseRoot, 'lessons', '01-ni-hao.json')
  const lesson = JSON.parse(await readFile(lessonPath, 'utf8')) as { assessment: { questions: unknown[] }; steps: Array<{ type: string; questionIds?: string[] }> }
  lesson.assessment.questions = sourceQuestions
  lesson.steps.find((step) => step.type === 'ASSESSMENT')!.questionIds = sourceQuestions.map((question) => question.id)
  await writeJson(lessonPath, lesson)
  const questions = sourceQuestions.map((question) => ({
    ...question,
    id: question.id.replace('hsk1-lesson-01-source-', 'hsk1-checkpoint-01-question-'),
    sourceQuestionId: question.id,
    lessonId: 'hsk1-lesson-01',
    options: question.options.map((option) => ({
      ...option,
      id: option.id.replace('hsk1-lesson-01-source-option-', 'hsk1-checkpoint-01-option-'),
    })),
    correctOptionId: question.correctOptionId.replace('hsk1-lesson-01-source-option-', 'hsk1-checkpoint-01-option-'),
  }))
  const checkpoint: Record<string, unknown> = {
    id: 'hsk1-checkpoint-01', version: 1, order: 1,
    titleVi: 'Checkpoint 1', description: 'Lessons 1-5 checkpoint.',
    lessonIds: ['hsk1-lesson-01'], questions,
  }
  mutate?.(checkpoint)
  const checkpointPath = join(courseRoot, 'checkpoints', 'checkpoint-01.json')
  await mkdir(dirname(checkpointPath), { recursive: true })
  await writeJson(checkpointPath, checkpoint)
  return checkpointPath
}

async function writeCheckpointTwoWithMissingLessonFixture(root: string) {
  const checkpointOnePath = await writeCheckpointFixture(root)
  const courseRoot = join(root, 'hsk1')
  const coursePath = join(courseRoot, 'course.json')
  const lessonOnePath = join(courseRoot, 'lessons', '01-ni-hao.json')
  const course = JSON.parse(await readFile(coursePath, 'utf8')) as {
    stages: Array<{ id: string; order: number; titleVi: string; lessons: Array<Record<string, unknown>> }>
    lessons: Array<Record<string, unknown>>
    checkpoints: Array<Record<string, unknown>>
  }
  const lessonOne = JSON.parse(await readFile(lessonOnePath, 'utf8')) as Record<string, unknown>
  const plannedLessons = Array.from({ length: 10 }, (_, index) => {
    const order = index + 1
    const id = `hsk1-lesson-${String(order).padStart(2, '0')}`
    return { id, order, titleZh: `Lesson ${order}`, titleVi: `Lesson ${order}` }
  })
  course.stages = [{ id: 'stage-two-fixture', order: 1, titleVi: 'Fixture', lessons: plannedLessons }]
  course.lessons = plannedLessons
    .filter((lesson) => lesson.order !== 6)
    .map((lesson) => ({ id: lesson.id, order: lesson.order, path: `lessons/${String(lesson.order).padStart(2, '0')}-fixture.json` }))
  course.lessons[0]!.path = 'lessons/01-ni-hao.json'
  course.checkpoints = [{ id: 'hsk1-checkpoint-02', order: 2, path: 'checkpoints/checkpoint-02.json' }]
  await writeJson(coursePath, course)

  for (const lesson of plannedLessons.slice(1).filter((candidate) => candidate.order !== 6)) {
    const cloned = JSON.parse(JSON.stringify(lessonOne)
      .replaceAll('hsk1-lesson-01', lesson.id as string)
      .replaceAll('hsk1-deck-01', `hsk1-deck-${String(lesson.order).padStart(2, '0')}`)) as Record<string, unknown>
    cloned.order = lesson.order
    await writeJson(join(courseRoot, 'lessons', `${String(lesson.order).padStart(2, '0')}-fixture.json`), cloned)
  }

  const checkpoint = JSON.parse((await readFile(checkpointOnePath, 'utf8'))
    .replaceAll('hsk1-checkpoint-01', 'hsk1-checkpoint-02')) as {
      id: string; order: number; lessonIds: string[]
      questions: Array<{ lessonId: string; sourceQuestionId: string; sourceCardId: string | null }>
    }
  checkpoint.order = 2
  checkpoint.lessonIds = plannedLessons.filter((lesson) => lesson.order !== 6).map((lesson) => lesson.id)
  const questionLessonOrders = [1, 6, 7, 8, 9, 2, 6, 7, 8, 10, 3, 6, 7, 9, 10, 4, 5, 8, 9, 10]
  for (const [index, question] of checkpoint.questions.entries()) {
    const order = questionLessonOrders[index] === 6 ? 7 : questionLessonOrders[index]!
    const lessonId = `hsk1-lesson-${String(order).padStart(2, '0')}`
    question.lessonId = lessonId
    question.sourceQuestionId = question.sourceQuestionId.replace('hsk1-lesson-01', lessonId)
    question.sourceCardId = `${lessonId}-card-01`
  }
  const checkpointTwoPath = join(courseRoot, 'checkpoints', 'checkpoint-02.json')
  await writeJson(checkpointTwoPath, checkpoint)
  return checkpointTwoPath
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

async function cloneProductionCourseFixture() {
  const workspace = await mkdtemp(join(tmpdir(), 'hanzi-production-course-'))
  fixtureRoots.push(workspace)
  const root = join(workspace, 'content', 'courses')
  await mkdir(root, { recursive: true })
  await cp(join(import.meta.dirname, '../../../content/courses/hsk1'), join(root, 'hsk1'), { recursive: true })
  const runtimeMediaParent = join(workspace, 'apps', 'web', 'public')
  await mkdir(runtimeMediaParent, { recursive: true })
  await symlink(join(import.meta.dirname, '../../../apps/web/public/course-media'), join(runtimeMediaParent, 'course-media'), 'junction')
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

    expect(course.version).toBe(4)
    expect(course.stages).toHaveLength(3)
    expect(course.stages.map((stage) => stage.titleVi)).toEqual(['Nền tảng', 'Giao tiếp hằng ngày', 'Vận dụng'])
    expect(plannedLessons.map((lesson) => lesson.order)).toEqual(Array.from({ length: 15 }, (_, index) => index + 1))
    expect(plannedLessons.map((lesson) => lesson.id)).toEqual(Array.from({ length: 15 }, (_, index) => `hsk1-lesson-${String(index + 1).padStart(2, '0')}`))
    expect(plannedLessons.map((lesson) => lesson.titleZh)).toEqual([
      '你好', '谢谢你', '你叫什么名字', '她是我的汉语老师', '她女儿今年二十岁',
      '我会说汉语', '今天几号', '我想喝茶', '你儿子在哪儿工作', '我能坐这儿吗',
      '现在几点', '明天天气怎么样', '他在学做中国菜呢', '她买了不少衣服', '我是坐飞机来的',
    ])
    expect(course.lessons.map((lesson) => (lesson as typeof lesson & { version?: number }).version)).toEqual(Array(15).fill(1))
  })

  it('declares the exact private source-grounded vocabulary and writing inventories', async () => {
    const courseRoot = join(import.meta.dirname, '../../../content/courses/hsk1')
    const document = JSON.parse(await readFile(join(courseRoot, 'course.json'), 'utf8')) as Record<string, unknown>

    expect(document.sourceInventory).toEqual({
      vocabulary: {
        outOfLevelVocabulary: [
          { cardId: '10000000-0000-4000-8201-000000000003', hanzi: '您' },
          { cardId: '10000000-0000-4000-8205-000000000003', hanzi: '口' },
          { cardId: '10000000-0000-4000-8206-000000000006', hanzi: '好吃' },
          { cardId: '10000000-0000-4000-8207-000000000002', hanzi: '问' },
          { cardId: '10000000-0000-4000-8212-000000000009', hanzi: '身体' },
          { cardId: '10000000-0000-4000-8213-000000000002', hanzi: '也' },
          { cardId: '10000000-0000-4000-8213-000000000008', hanzi: '给' },
          { cardId: '10000000-0000-4000-8213-000000000010', hanzi: '吧' },
          { cardId: '10000000-0000-4000-8214-000000000013', hanzi: '啊' },
          { cardId: '10000000-0000-4000-8215-000000000006', hanzi: '一起' },
        ],
        canonicalAliases: [
          { cardId: '10000000-0000-4000-8209-000000000008', sourceHanzi: '在', canonicalHanzi: '在' },
          { cardId: '10000000-0000-4000-8209-000000000009', sourceHanzi: '哪儿', canonicalHanzi: '哪儿' },
          { cardId: '10000000-0000-4000-8210-000000000009', sourceHanzi: '这儿', canonicalHanzi: '这' },
        ],
      },
      writing: {
        characterIntroductions: [
          { lessonId: 'hsk1-lesson-01', items: ['一', '二', '三', '十', '八', '六'] },
          { lessonId: 'hsk1-lesson-02', items: ['口', '见', '山', '小', '不'] },
          { lessonId: 'hsk1-lesson-03', items: ['月', '心', '中', '人'] },
          { lessonId: 'hsk1-lesson-04', items: ['七', '儿', '几', '九'] },
          { lessonId: 'hsk1-lesson-05', items: ['水', '女', '了', '大'] },
          { lessonId: 'hsk1-lesson-06', items: ['东', '我', '西'] },
          { lessonId: 'hsk1-lesson-07', items: ['四', '五', '书'] },
          { lessonId: 'hsk1-lesson-08', items: ['少', '个'] },
          { lessonId: 'hsk1-lesson-09', items: ['在', '子', '工'] },
          { lessonId: 'hsk1-lesson-10', items: ['上', '下', '本', '来'] },
          { lessonId: 'hsk1-lesson-11', items: ['午', '电'] },
          { lessonId: 'hsk1-lesson-12', items: ['天', '气', '雨'] },
          { lessonId: 'hsk1-lesson-13', items: ['日', '目', '习'] },
          { lessonId: 'hsk1-lesson-14', items: ['开', '车', '回'] },
          { lessonId: 'hsk1-lesson-15', items: ['年', '出', '飞'] },
        ],
        strokes: [
          { lessonId: 'hsk1-lesson-01', items: ['横', '竖', '撇', '点', '捺'] },
          { lessonId: 'hsk1-lesson-02', items: ['横折', '竖折', '竖钩'] },
          { lessonId: 'hsk1-lesson-03', items: ['横折钩', '卧钩'] },
          { lessonId: 'hsk1-lesson-04', items: ['竖弯钩', '横折弯钩'] },
          { lessonId: 'hsk1-lesson-05', items: ['横撇', '撇点'] },
          { lessonId: 'hsk1-lesson-06', items: ['撇折', '斜钩', '提'] },
        ],
        strokeOrderRules: [
          { lessonId: 'hsk1-lesson-03', items: ['先横后竖', '先撇后捺'] },
          { lessonId: 'hsk1-lesson-04', items: ['从上到下', '从左到右'] },
          { lessonId: 'hsk1-lesson-05', items: ['先外后内', '先中间后两边'] },
        ],
        structures: [
          { lessonId: 'hsk1-lesson-06', items: ['独体结构'] },
          { lessonId: 'hsk1-lesson-07', items: ['左右结构', '左中右结构'] },
          { lessonId: 'hsk1-lesson-08', items: ['上下结构', '上中下结构'] },
          { lessonId: 'hsk1-lesson-09', items: ['半包围结构'] },
          { lessonId: 'hsk1-lesson-10', items: ['全包围结构'] },
        ],
        components: [
          { lessonId: 'hsk1-lesson-07', items: ['氵', '讠'] },
          { lessonId: 'hsk1-lesson-08', items: ['钅', '口'] },
          { lessonId: 'hsk1-lesson-09', items: ['辶', '门'] },
          { lessonId: 'hsk1-lesson-10', items: ['囗', '木'] },
          { lessonId: 'hsk1-lesson-11', items: ['阝', '亻'] },
          { lessonId: 'hsk1-lesson-12', items: ['女', '夂'] },
          { lessonId: 'hsk1-lesson-13', items: ['日', '目'] },
          { lessonId: 'hsk1-lesson-14', items: ['月', '扌'] },
          { lessonId: 'hsk1-lesson-15', items: ['艹', '宀'] },
        ],
      },
    })

    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')
    expect(course).not.toHaveProperty('sourceInventory')
  })

  it('fails closed when complete-course vocabulary or writing provenance drifts', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'hanzi-course-inventory-'))
    fixtureRoots.push(workspace)
    const fixtureRoot = join(workspace, 'content', 'courses')
    const sourceCourseRoot = join(import.meta.dirname, '../../../content/courses/hsk1')
    const fixtureCourseRoot = join(fixtureRoot, 'hsk1')
    await mkdir(fixtureRoot, { recursive: true })
    await cp(sourceCourseRoot, fixtureCourseRoot, { recursive: true })
    const coursePath = join(fixtureCourseRoot, 'course.json')
    const pristine = JSON.parse(await readFile(coursePath, 'utf8')) as {
      sourceInventory: {
        vocabulary: { outOfLevelVocabulary: unknown[]; canonicalAliases: Array<{ canonicalHanzi: string }> }
        writing: { characterIntroductions: Array<{ items: string[] }> }
      }
    }
    const cases: Array<[string, (document: typeof pristine) => void]> = [
      ['out-of-level vocabulary inventory', (document) => { document.sourceInventory.vocabulary.outOfLevelVocabulary.pop() }],
      ['out-of-level vocabulary inventory', (document) => { document.sourceInventory.vocabulary.outOfLevelVocabulary.push({ cardId: 'missing-extra-card', hanzi: '外' }) }],
      ['out-of-level vocabulary inventory', (document) => { (document.sourceInventory.vocabulary.outOfLevelVocabulary[0] as { hanzi: string }).hanzi = '你' }],
      ['out-of-level vocabulary inventory', (document) => { (document.sourceInventory.vocabulary.outOfLevelVocabulary[0] as { cardId: string }).cardId = 'missing-out-of-level-card' }],
      ['canonical alias inventory', (document) => { document.sourceInventory.vocabulary.canonicalAliases[2]!.canonicalHanzi = '这儿' }],
      ['writing inventory', (document) => { document.sourceInventory.writing.characterIntroductions[0]!.items.reverse() }],
      ['writing inventory', (document) => { document.sourceInventory.writing.characterIntroductions[0]!.items.pop() }],
      ['writing inventory', (document) => { (document.sourceInventory.writing.characterIntroductions[0] as { lessonId: string }).lessonId = 'hsk1-lesson-99' }],
    ]

    for (const [label, mutate] of cases) {
      const document = structuredClone(pristine)
      mutate(document)
      await writeJson(coursePath, document)
      await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(new RegExp(label, 'i'))
    }

    const missingInventory = structuredClone(pristine) as unknown as Record<string, unknown>
    delete missingInventory.sourceInventory
    await writeJson(coursePath, missingInventory)
    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/requires an explicit private source inventory/i)

    const duplicateWritingItem = structuredClone(pristine)
    duplicateWritingItem.sourceInventory.writing.characterIntroductions[0]!.items.push('一')
    await writeJson(coursePath, duplicateWritingItem)
    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/sourceInventory.*characterIntroductions/i)

    await writeJson(coursePath, pristine)
    const lessonTwoPath = join(fixtureCourseRoot, 'lessons', '02-xie-xie-ni.json')
    const lessonTwo = JSON.parse(await readFile(lessonTwoPath, 'utf8')) as { deck: { cards: Array<{ hanzi: string }> } }
    lessonTwo.deck.cards[0]!.hanzi = '你'
    await writeJson(lessonTwoPath, lessonTwo)
    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/undeclared duplicate official vocabulary identity: 你/i)
  })

  it('loads Lessons 11–15 with exact titles, six-step progression, writing, grammar, and deterministic IDs', async () => {
    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')
    const lessons = course.lessons.slice(10)

    expect(lessons.map((lesson) => lesson.titleZh)).toEqual([
      '现在几点', '明天天气怎么样', '他在学做中国菜呢', '她买了不少衣服', '我是坐飞机来的',
    ])
    expect(lessons.map((lesson) => lesson.deck.cards.map((card) => card.hanzi))).toEqual([
      ['现在', '点', '分', '中午', '吃饭', '时候', '回', '我们', '电影', '住', '前'],
      ['天气', '怎么样', '太', '热', '冷', '下雨', '小姐', '来', '身体', '爱', '些', '水果', '水'],
      ['喂', '也', '学习', '上午', '睡觉', '电视', '喜欢', '给', '打电话', '吧'],
      ['东西', '一点儿', '苹果', '看见', '先生', '开', '车', '回来', '分钟', '后', '衣服', '漂亮', '啊', '少', '这些', '都'],
      ['认识', '年', '大学', '饭店', '出租车', '一起', '高兴', '听', '飞机'],
    ])
    const lessonFifteenYearCard = lessons[4]?.deck.cards.find((card) => card.hanzi === '年')
    const lessonFifteenDateLine = lessons[4]?.steps
      .find((step) => step.type === 'DIALOGUE')
      ?.lines?.find((line) => line.hanzi === '我们是2011年9月认识的。')
    expect(lessonFifteenYearCard?.examplePinyin).toBe('wǒmen shì èr líng yī yī nián jiǔ yuè rènshi de.')
    expect(lessonFifteenDateLine?.pinyin).toBe('wǒmen shì èr líng yī yī nián jiǔ yuè rènshi de.')
    expect(lessons.every((lesson) => lesson.steps.map((step) => step.type).join(',') === 'OVERVIEW,VOCABULARY,DIALOGUE,GRAMMAR,PRONUNCIATION_WRITING,ASSESSMENT')).toBe(true)
    const pronunciation = lessons.map((lesson) => lesson.steps.find((candidate) => candidate.type === 'PRONUNCIATION_WRITING'))
    expect(pronunciation.every((step) => Boolean(step && step.writingTargets.length > 0))).toBe(true)
    expect(pronunciation[0]?.prompts.join('\n')).toMatch(/thanh nhẹ/i)
    expect(pronunciation[0]?.prompts.join('\n')).not.toMatch(/ba âm tiết/i)
    expect(pronunciation.slice(1).map((step) => step?.prompts[0])).toEqual([
      'Luyện các tổ hợp ba âm tiết bắt đầu bằng thanh 1, rồi kết hợp lần lượt với thanh 1, 2, 3 và 4 theo bảng trong bài.',
      'Luyện các tổ hợp ba âm tiết bắt đầu bằng thanh 2, rồi kết hợp lần lượt với thanh 1, 2, 3 và 4 theo bảng trong bài.',
      'Luyện các tổ hợp ba âm tiết bắt đầu bằng thanh 3, rồi kết hợp lần lượt với thanh 1, 2, 3 và 4 theo bảng trong bài.',
      'Luyện các tổ hợp ba âm tiết bắt đầu bằng thanh 4, rồi kết hợp lần lượt với thanh 1, 2, 3 và 4 theo bảng trong bài.',
    ])
    expect(pronunciation.map((step) => step?.writingTargets)).toEqual([
      ['现', '在', '点', '分', '中', '午', '吃', '饭', '时', '候', '回', '我', '们', '电', '影', '住', '前'],
      ['天', '气', '怎', '么', '样', '太', '了', '热', '冷', '下', '雨', '小', '姐', '来', '身', '体', '爱', '些', '水', '果'],
      ['喂', '也', '学', '习', '上', '午', '睡', '觉', '电', '视', '喜', '欢', '给', '打', '话', '吧'],
      ['东', '西', '一', '点', '儿', '苹', '果', '看', '见', '先', '生', '开', '车', '回', '来', '分', '钟', '后', '衣', '服', '漂', '亮', '啊', '不', '少', '这', '些', '都'],
      ['认', '识', '年', '大', '学', '饭', '店', '出', '租', '车', '一', '起', '高', '兴', '听', '飞', '机'],
    ])

    const grammar = lessons.map((lesson) => {
      const step = lesson.steps.find((candidate) => candidate.type === 'GRAMMAR')
      return `${step?.title ?? ''}\n${step?.explanation ?? ''}`
    })
    expect(grammar[0]).toMatch(/giờ|thời gian.*前|前.*thời gian/is)
    expect(grammar[1]).toMatch(/天气.*怎么样.*太.*会/s)
    expect(grammar[2]).toMatch(/在.*呢.*điện thoại.*吧/is)
    expect(grammar[3]).toMatch(/了.*后.*啊.*都/s)
    expect(grammar[4]).toMatch(/是.*的.*ngày|ngày.*是.*的/is)
    expect(grammar[4]).toMatch(/7–8.*2027816.*82304156.*11.*13576983311.*3-4-4.*139-0107-8866.*yāo/s)

    const allVocabulary = course.lessons.flatMap((lesson) => lesson.deck.cards.map((card) => card.hanzi))
    const explicitlyOutOfLevel = new Set(['啊', '吧', '给', '好吃', '口', '您', '身体', '问', '也', '一起'])
    expect(allVocabulary).toHaveLength(163)
    expect([...new Set(allVocabulary.filter((hanzi) => explicitlyOutOfLevel.has(hanzi)))].sort()).toEqual([...explicitlyOutOfLevel].sort())
    expect(allVocabulary.filter((hanzi) => !explicitlyOutOfLevel.has(hanzi))).toHaveLength(153)
    expect(new Set(allVocabulary.filter((hanzi) => !explicitlyOutOfLevel.has(hanzi)).map((hanzi) => hanzi === '这儿' ? '这' : hanzi)).size).toBe(150)

    expect(lessons.every((lesson) => {
      const lessonNumber = String(lesson.order).padStart(2, '0')
      return lesson.deck.id === `10000000-0000-4000-81${lessonNumber}-000000000001`
        && lesson.deck.cards.every((card, index) => card.id === `10000000-0000-4000-82${lessonNumber}-${String(index + 1).padStart(12, '0')}`)
        && lesson.steps.every((step) => step.id.startsWith(`hsk1-lesson-${lessonNumber}-step-`))
        && lesson.assessment.questions.every((question) => question.id.startsWith(`hsk1-lesson-${lessonNumber}-question-`)
          && question.options.every((option) => option.id.startsWith(`hsk1-lesson-${lessonNumber}-option-`)))
    })).toBe(true)
    expect(lessons.every((lesson) => lesson.assessment.questions.length === 4)).toBe(true)

    expect(lessons.map((lesson) => {
      const assessmentStep = lesson.steps.find((step) => step.type === 'ASSESSMENT')
      const question = lesson.assessment.questions.find((candidate) => candidate.kind === 'LISTENING')
      return {
        prompt: question?.prompt,
        questionAudio: question?.audioAssetIds,
        correctText: question?.options.find((option) => option.id === question.correctOptionId)?.text,
        assessmentAudio: assessmentStep?.audioAssetIds,
      }
    })).toEqual([
      { prompt: 'Nghe hội thoại về giờ bố về nhà và giờ đi xem phim. Hai người đi xem phim lúc mấy giờ?', questionAudio: ['hsk1-audio-course-11-02'], correctText: '六点三十分', assessmentAudio: ['hsk1-audio-workbook-11-01', 'hsk1-audio-course-11-02'] },
      { prompt: 'Nghe hội thoại về thời tiết hôm qua và ngày mai. Thời tiết ngày mai thế nào?', questionAudio: ['hsk1-audio-course-12-01'], correctText: '不冷不热', assessmentAudio: ['hsk1-audio-workbook-12-01', 'hsk1-audio-course-12-01'] },
      { prompt: 'Nghe câu trả lời cho “喂，你在做什么呢？”. Người nói đang làm gì?', questionAudio: ['hsk1-audio-course-13-01'], correctText: '在看书', assessmentAudio: ['hsk1-audio-workbook-13-01', 'hsk1-audio-course-13-01'] },
      { prompt: 'Nghe hội thoại về chuyến đi cửa hàng sáng hôm qua. Người nói đã mua gì?', questionAudio: ['hsk1-audio-course-14-01'], correctText: '一点儿苹果', assessmentAudio: ['hsk1-audio-workbook-14-01', 'hsk1-audio-course-14-01'] },
      { prompt: 'Nghe hội thoại trong công ty có câu “听张先生说”. Vị khách đã đến Bắc Kinh bằng gì?', questionAudio: ['hsk1-audio-course-15-03'], correctText: '坐飞机', assessmentAudio: ['hsk1-audio-workbook-15-01', 'hsk1-audio-course-15-03'] },
    ])
  })

  it('loads the final 121 lesson tracks plus one intro without exposing or selecting the mock track', async () => {
    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')
    const lessonAudio = course.audio.filter((asset) => asset.id !== 'hsk1-audio-course-intro')
    const completionAudio = course.audio.filter((asset) => /^hsk1-audio-(?:course|workbook)-(?:1[1-5])-/.test(asset.id))

    expect(completionAudio).toHaveLength(30)
    expect(lessonAudio).toHaveLength(121)
    expect(course.audio).toHaveLength(122)
    expect(course.audio.some((asset) => /(?:mock|16)/i.test(`${asset.id}\n${asset.runtimePath}`))).toBe(false)
    expect(new Set(course.audio.map((asset) => asset.runtimePath)).size).toBe(122)
  })

  it('loads the exact first ten canonical lessons and their complete public audio inventory', async () => {
    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')

    expect(course.lessons.slice(0, 10).map((lesson) => [lesson.order, lesson.titleZh])).toEqual([
      [1, '你好'],
      [2, '谢谢你'],
      [3, '你叫什么名字'],
      [4, '她是我的汉语老师'],
      [5, '她女儿今年二十岁'],
      [6, '我会说汉语'],
      [7, '今天几号'],
      [8, '我想喝茶'],
      [9, '你儿子在哪儿工作'],
      [10, '我能坐这儿吗'],
    ])
    expect(course.lessons.every((lesson) => lesson.steps.map((step) => step.type).join(',') === 'OVERVIEW,VOCABULARY,DIALOGUE,GRAMMAR,PRONUNCIATION_WRITING,ASSESSMENT')).toBe(true)
    expect(course.lessons.map((lesson) => lesson.deck.cards.length).slice(0, 5)).toEqual([6, 4, 9, 10, 10])
    expect(course.lessons.every((lesson) => lesson.deck.cards.length > 0)).toBe(true)
    expect(course.lessons.map((lesson) => lesson.steps.find((step) => step.type === 'PRONUNCIATION_WRITING')?.writingTargets.length).slice(0, 5)).toEqual([10, 6, 13, 13, 22])
    const taskFourPronunciation = course.lessons.slice(5, 10).map((lesson) => lesson.steps.find((step) => step.type === 'PRONUNCIATION_WRITING'))
    expect(taskFourPronunciation.map((step) => step?.writingTargets)).toEqual([
      ['会', '说', '妈', '菜', '很', '好', '吃', '做', '写', '汉', '字', '怎', '么', '读'],
      ['请', '问', '今', '天', '号', '月', '星', '期', '昨', '明', '去', '学', '校', '看', '书'],
      ['想', '喝', '茶', '吃', '米', '饭', '下', '午', '商', '店', '买', '个', '杯', '子', '这', '多', '少', '钱', '块', '那'],
      ['小', '猫', '在', '那', '儿', '狗', '椅', '子', '下', '面', '哪', '工', '作', '医', '院', '生', '爸'],
      ['桌', '子', '上', '电', '脑', '和', '本', '里', '前', '面', '后', '这', '儿', '没', '有', '能', '坐'],
    ])
    expect(taskFourPronunciation.map((step) => step?.prompts[0])).toEqual([
      'Luyện các tổ hợp hai âm tiết thanh 1 + thanh 1, 2, 3 và 4 theo mẫu trong bài.',
      'Luyện các tổ hợp hai âm tiết thanh 2 + thanh 1, 2, 3 và 4 theo mẫu trong bài.',
      'Luyện các tổ hợp hai âm tiết thanh 3 + thanh 1, 2, 3 và 4 theo mẫu trong bài.',
      'Luyện các tổ hợp hai âm tiết thanh 4 + thanh 1, 2, 3 và 4 theo mẫu trong bài.',
      'Luyện hai âm tiết trong các từ có âm tiết nhẹ như 桌子, 盘子, 椅子 và 裤子.',
    ])
    const taskFourGrammar = course.lessons.slice(5, 10).map((lesson) => {
      const step = lesson.steps.find((candidate) => candidate.type === 'GRAMMAR')
      return `${step?.title ?? ''}\n${step?.explanation ?? ''}`
    })
    expect(taskFourGrammar[0]).toMatch(/会.*不会.*很.*怎么/s)
    expect(taskFourGrammar[1]).toMatch(/tháng \+ ngày.*星期 \+ số.*danh từ làm vị ngữ.*去学校.*看书/s)
    expect(taskFourGrammar[2]).toMatch(/想.*多少.*多少钱.*个.*口.*元.*块/s)
    expect(taskFourGrammar[3]).toMatch(/在.*哪儿.*呢/s)
    expect(taskFourGrammar[4]).toMatch(/有.*没有.*和.*能.*请/s)
    expect(taskFourGrammar[4]).toMatch(/họ đứng trước tên.*张.*王.*李.*赵.*欧阳.*上官.*诸葛.*李老师.*王医生/s)
    expect(course.lessons.slice(5).every((lesson) => {
      const lessonNumber = String(lesson.order).padStart(2, '0')
      return lesson.deck.id === `10000000-0000-4000-81${lessonNumber}-000000000001`
        && lesson.deck.cards.every((card, index) => card.id === `10000000-0000-4000-82${lessonNumber}-${String(index + 1).padStart(12, '0')}`)
        && lesson.steps.every((step) => step.id.startsWith(`hsk1-lesson-${lessonNumber}-step-`))
        && lesson.assessment.questions.every((question) => question.id.startsWith(`hsk1-lesson-${lessonNumber}-question-`))
    })).toBe(true)
    expect(course.lessons.every((lesson) => lesson.assessment.questions.length === 4)).toBe(true)
    expect(course.lessons.every((lesson) => lesson.assessment.questions.map((question) => question.kind).join(',') === 'LISTENING,READING,VOCABULARY,GRAMMAR')).toBe(true)

    const intro = course.audio.filter((asset) => asset.id === 'hsk1-audio-course-intro')
    const lessonAudio = course.audio.filter((asset) => /^hsk1-audio-(?:course|workbook)-(?:0[1-9]|10)-/.test(asset.id))
    const newLessonAudio = course.audio.filter((asset) => /^hsk1-audio-(?:course|workbook)-(?:0[6-9]|10)-/.test(asset.id))
    expect(newLessonAudio).toHaveLength(32)
    expect(lessonAudio).toHaveLength(91)
    expect(intro).toEqual([{ id: 'hsk1-audio-course-intro', runtimePath: 'course-media/hsk1/course/00-intro.mp3' }])
    expect(course.audio).toHaveLength(122)
    expect(new Set(course.audio.map((asset) => asset.runtimePath)).size).toBe(122)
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

  it('keeps the dedicated checkpoint listening bank private and outside normal lesson assessments', async () => {
    const courseRoot = join(import.meta.dirname, '../../../content/courses/hsk1')
    const expectedTracks = ['01-03', '02-02', '03-01', '04-01', '05-01']

    for (const [index, track] of expectedTracks.entries()) {
      const order = index + 1
      const registration = (JSON.parse(await readFile(join(courseRoot, 'course.json'), 'utf8')) as {
        lessons: Array<{ order: number; path: string }>
      }).lessons.find((lesson) => lesson.order === order)!
      const lesson = JSON.parse(await readFile(join(courseRoot, registration.path), 'utf8')) as {
        checkpointQuestionBank?: Array<{ id: string; kind: string; audioAssetIds?: string[] }>
        assessment: { questions: Array<{ id: string }> }
        steps: Array<{ type: string; questionIds?: string[] }>
      }
      expect(lesson.checkpointQuestionBank).toEqual([
        expect.objectContaining({
          id: `hsk1-lesson-${String(order).padStart(2, '0')}-checkpoint-question-listening`,
          kind: 'LISTENING',
          audioAssetIds: [`hsk1-audio-course-${track}`],
        }),
      ])
      expect(lesson.assessment.questions).toHaveLength(4)
      expect(lesson.steps.find((step) => step.type === 'ASSESSMENT')?.questionIds)
        .toEqual(lesson.assessment.questions.map((question) => question.id))
      expect(lesson.assessment.questions.some((question) => question.id.includes('checkpoint-question'))).toBe(false)
    }

    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')
    expect(course.lessons.slice(0, 5).every((lesson) => !Object.hasOwn(lesson, 'checkpointQuestionBank'))).toBe(true)
  })

  it('fails closed for invalid private checkpoint-bank IDs, card/audio references, and paths', async () => {
    const cases: Array<{
      mutate: (question: Record<string, unknown>) => void
      expected: RegExp
    }> = [
      {
        mutate: (question) => { question.id = 'hsk1-lesson-01-question-01' },
        expected: /duplicate question id: hsk1-lesson-01-question-01/i,
      },
      {
        mutate: (question) => { question.sourceCardId = 'missing-bank-card' },
        expected: /checkpoint bank question .* references missing source card missing-bank-card/i,
      },
      {
        mutate: (question) => { question.audioAssetIds = ['missing-bank-track'] },
        expected: /checkpoint bank question .* references missing audio asset missing-bank-track/i,
      },
      {
        mutate: (question) => { question.prompt = 'Read E:\\private\\HSK1\\source.pdf page 14' },
        expected: /checkpoint bank question .* must not expose a private or source path/i,
      },
    ]

    for (const testCase of cases) {
      const fixtureRoot = await createFixture()
      const lessonPath = join(fixtureRoot, 'hsk1', 'lessons', '01-ni-hao.json')
      const lesson = JSON.parse(await readFile(lessonPath, 'utf8')) as Record<string, unknown>
      const question: Record<string, unknown> = {
        id: 'hsk1-lesson-01-checkpoint-question-listening',
        kind: 'LISTENING',
        prompt: 'Nghe hội thoại rồi chọn câu trả lời.',
        audioAssetIds: ['hsk1-audio-01'],
        options: [
          { id: 'hsk1-lesson-01-checkpoint-option-a', text: 'A' },
          { id: 'hsk1-lesson-01-checkpoint-option-b', text: 'B' },
        ],
        correctOptionId: 'hsk1-lesson-01-checkpoint-option-a',
        explanation: 'A is grounded in the dialogue.',
        sourceCardId: 'hsk1-lesson-01-card-01',
      }
      testCase.mutate(question)
      lesson.checkpointQuestionBank = [question]
      await writeJson(lessonPath, lesson)

      await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(testCase.expected)
    }
  })

  it('locks the exact three complete-HSK1 checkpoint registrations', async () => {
    const extraRoot = await cloneProductionCourseFixture()
    const extraCourseRoot = join(extraRoot, 'hsk1')
    const extraCoursePath = join(extraCourseRoot, 'course.json')
    const extraCourse = JSON.parse(await readFile(extraCoursePath, 'utf8')) as {
      checkpoints: Array<{ id: string; order: number; path: string }>
    }
    extraCourse.checkpoints.push({ id: 'hsk1-checkpoint-04', order: 4, path: 'checkpoints/checkpoint-04.json' })
    await writeJson(extraCoursePath, extraCourse)
    const checkpointFour = JSON.parse((await readFile(join(extraCourseRoot, 'checkpoints', 'checkpoint-02.json'), 'utf8'))
      .replaceAll('hsk1-checkpoint-02', 'hsk1-checkpoint-04')) as { id: string; order: number; lessonIds: string[] }
    checkpointFour.order = 4
    checkpointFour.lessonIds = Array.from({ length: 15 }, (_, index) => `hsk1-lesson-${String(index + 1).padStart(2, '0')}`)
    await writeJson(join(extraCourseRoot, 'checkpoints', 'checkpoint-04.json'), checkpointFour)
    await expect(loadCourse(extraRoot, 'hsk1')).rejects.toThrow(/must register exactly checkpoints 01, 02, and 03/i)

    const renamedRoot = await cloneProductionCourseFixture()
    const renamedCourseRoot = join(renamedRoot, 'hsk1')
    const renamedCoursePath = join(renamedCourseRoot, 'course.json')
    const renamedCourse = JSON.parse(await readFile(renamedCoursePath, 'utf8')) as {
      checkpoints: Array<{ id: string; order: number; path: string }>
    }
    renamedCourse.checkpoints[2] = { id: 'hsk1-capstone-03', order: 3, path: 'checkpoints/capstone-03.json' }
    await writeJson(renamedCoursePath, renamedCourse)
    const renamedCheckpoint = JSON.parse(await readFile(join(renamedCourseRoot, 'checkpoints', 'checkpoint-03.json'), 'utf8')) as { id: string }
    renamedCheckpoint.id = 'hsk1-capstone-03'
    await writeJson(join(renamedCourseRoot, 'checkpoints', 'capstone-03.json'), renamedCheckpoint)
    await expect(loadCourse(renamedRoot, 'hsk1')).rejects.toThrow(/must register exactly checkpoints 01, 02, and 03/i)
  })

  it('locks the five reviewed bank questions and ten Checkpoint 3 listening sources', async () => {
    const extraBankRoot = await cloneProductionCourseFixture()
    const extraBankLessonPath = join(extraBankRoot, 'hsk1', 'lessons', '01-ni-hao.json')
    const extraBankLesson = JSON.parse(await readFile(extraBankLessonPath, 'utf8')) as {
      checkpointQuestionBank: Array<Record<string, unknown> & { id: string; options: Array<{ id: string }> }>
    }
    const extraQuestion = structuredClone(extraBankLesson.checkpointQuestionBank[0]!)
    extraQuestion.id = 'hsk1-lesson-01-checkpoint-question-extra'
    extraQuestion.options = extraQuestion.options.map((option) => ({ ...option, id: option.id.replace('listening', 'extra') }))
    extraQuestion.correctOptionId = String(extraQuestion.correctOptionId).replace('listening', 'extra')
    extraBankLesson.checkpointQuestionBank.push(extraQuestion)
    await writeJson(extraBankLessonPath, extraBankLesson)
    await expect(loadCourse(extraBankRoot, 'hsk1')).rejects.toThrow(/checkpoint question bank must match exactly the five reviewed lessons and sources/i)

    const misplacedRoot = await cloneProductionCourseFixture()
    const misplacedLessonPath = join(misplacedRoot, 'hsk1', 'lessons', '06-wo-hui-shuo-hanyu.json')
    const misplacedLesson = JSON.parse(await readFile(misplacedLessonPath, 'utf8')) as {
      assessment: { questions: Array<Record<string, unknown> & { id: string; options: Array<{ id: string }> }> }
      checkpointQuestionBank?: unknown[]
    }
    const misplacedQuestion = structuredClone(misplacedLesson.assessment.questions.find((question) => question.id.endsWith('listening'))!)
    misplacedQuestion.id = 'hsk1-lesson-06-checkpoint-question-listening'
    misplacedQuestion.options = misplacedQuestion.options.map((option) => ({ ...option, id: option.id.replace('option-listening', 'checkpoint-option-listening') }))
    misplacedQuestion.correctOptionId = String(misplacedQuestion.correctOptionId).replace('option-listening', 'checkpoint-option-listening')
    misplacedLesson.checkpointQuestionBank = [misplacedQuestion]
    await writeJson(misplacedLessonPath, misplacedLesson)
    await expect(loadCourse(misplacedRoot, 'hsk1')).rejects.toThrow(/checkpoint question bank must match exactly the five reviewed lessons and sources/i)

    const driftRoot = await cloneProductionCourseFixture()
    const driftLessonPath = join(driftRoot, 'hsk1', 'lessons', '01-ni-hao.json')
    const driftLesson = JSON.parse(await readFile(driftLessonPath, 'utf8')) as {
      checkpointQuestionBank: Array<{ audioAssetIds: string[] }>
    }
    driftLesson.checkpointQuestionBank[0]!.audioAssetIds = ['hsk1-audio-course-intro']
    await writeJson(driftLessonPath, driftLesson)
    const driftCheckpointPath = join(driftRoot, 'hsk1', 'checkpoints', 'checkpoint-03.json')
    const driftCheckpoint = JSON.parse(await readFile(driftCheckpointPath, 'utf8')) as {
      questions: Array<{ sourceQuestionId: string; audioAssetIds?: string[] }>
    }
    driftCheckpoint.questions.find((question) => question.sourceQuestionId === 'hsk1-lesson-01-checkpoint-question-listening')!.audioAssetIds = ['hsk1-audio-course-intro']
    await writeJson(driftCheckpointPath, driftCheckpoint)
    await expect(loadCourse(driftRoot, 'hsk1')).rejects.toThrow(/checkpoint 3 listening provenance must match the ten reviewed source questions and tracks/i)
  })

  it('loads all three production checkpoints with exact cumulative scope and scored-kind distribution', async () => {
    const checkpointRoot = join(import.meta.dirname, '../../../content/courses/hsk1/checkpoints')
    expect(sha256(await readFile(join(checkpointRoot, 'checkpoint-01.json'), 'utf8'))).toBe('66c7ade622ae7e826cfc515e8d77d9bd69286a5a921582491a9379518d55aebc')
    expect(sha256(await readFile(join(checkpointRoot, 'checkpoint-02.json'), 'utf8'))).toBe('973d2b34ca7a0e5ff44fd035aa7e37a8a2a600ab4b7eca6536d2679ca5921f9d')
    const course = await loadCourse(join(import.meta.dirname, '../../../content/courses'), 'hsk1')
    const checkpoint = course.checkpoints[0] as unknown as {
      id: string; order: number; lessonIds: string[]
      questions: Array<{ id: string; lessonId: string; kind: string }>
    }

    expect(course.checkpoints).toHaveLength(3)
    expect(checkpoint).toMatchObject({
      id: 'hsk1-checkpoint-01', order: 1,
      lessonIds: ['hsk1-lesson-01', 'hsk1-lesson-02', 'hsk1-lesson-03', 'hsk1-lesson-04', 'hsk1-lesson-05'],
    })
    expect(checkpoint.questions).toHaveLength(20)
    expect(checkpoint.questions.reduce<Record<string, number>>((counts, question) => {
      counts[question.kind] = (counts[question.kind] ?? 0) + 1
      return counts
    }, {})).toEqual({ LISTENING: 5, VOCABULARY: 5, GRAMMAR: 5, READING: 5 })
    expect(new Set(checkpoint.questions.map((question) => question.lessonId))).toEqual(new Set(checkpoint.lessonIds))
    for (const lessonId of checkpoint.lessonIds) {
      expect(checkpoint.questions.filter((question) => question.lessonId === lessonId).length).toBeGreaterThanOrEqual(2)
    }

    const checkpointTwo = course.checkpoints[1] as unknown as typeof checkpoint
    expect(checkpointTwo).toMatchObject({
      id: 'hsk1-checkpoint-02', order: 2,
      lessonIds: Array.from({ length: 10 }, (_, index) => `hsk1-lesson-${String(index + 1).padStart(2, '0')}`),
    })
    expect(checkpointTwo.questions).toHaveLength(20)
    expect(checkpointTwo.questions.reduce<Record<string, number>>((counts, question) => {
      counts[question.kind] = (counts[question.kind] ?? 0) + 1
      return counts
    }, {})).toEqual({ LISTENING: 5, VOCABULARY: 5, GRAMMAR: 5, READING: 5 })
    const currentStageLessonIds = new Set(Array.from({ length: 5 }, (_, index) => `hsk1-lesson-${String(index + 6).padStart(2, '0')}`))
    expect(checkpointTwo.questions.filter((question) => currentStageLessonIds.has(question.lessonId))).toHaveLength(15)
    for (const lessonId of currentStageLessonIds) {
      expect(checkpointTwo.questions.filter((question) => question.lessonId === lessonId).length).toBeGreaterThanOrEqual(2)
    }

    const checkpointThree = course.checkpoints[2] as unknown as typeof checkpoint
    expect(checkpointThree).toMatchObject({
      id: 'hsk1-checkpoint-03', order: 3,
      lessonIds: Array.from({ length: 15 }, (_, index) => `hsk1-lesson-${String(index + 1).padStart(2, '0')}`),
    })
    expect(checkpointThree.questions).toHaveLength(40)
    expect(checkpointThree.questions.reduce<Record<string, number>>((counts, question) => {
      counts[question.kind] = (counts[question.kind] ?? 0) + 1
      return counts
    }, {})).toEqual({ LISTENING: 10, READING: 10, VOCABULARY: 10, GRAMMAR: 10 })
    for (const lessonId of checkpointThree.lessonIds) {
      expect(checkpointThree.questions.filter((question) => question.lessonId === lessonId).length).toBeGreaterThanOrEqual(2)
    }
    for (const stageLessonIds of [checkpointThree.lessonIds.slice(0, 5), checkpointThree.lessonIds.slice(5, 10), checkpointThree.lessonIds.slice(10)]) {
      expect(checkpointThree.questions.filter((question) => stageLessonIds.includes(question.lessonId)).length).toBeGreaterThanOrEqual(10)
    }
    const productionDocument = JSON.parse(await readFile(join(import.meta.dirname, '../../../content/courses/hsk1/course.json'), 'utf8')) as {
      lessons: Array<{ id: string; path: string }>
    }
    const rawQuestionsByLessonId = new Map(await Promise.all(productionDocument.lessons.map(async (registration) => {
      const rawLesson = JSON.parse(await readFile(join(import.meta.dirname, '../../../content/courses/hsk1', registration.path), 'utf8')) as {
        assessment: { questions: Array<{ id: string; audioAssetIds?: string[] }> }
        checkpointQuestionBank?: Array<{ id: string; audioAssetIds?: string[] }>
      }
      return [registration.id, [...rawLesson.assessment.questions, ...(rawLesson.checkpointQuestionBank ?? [])]] as const
    })))
    expect(checkpointThree.questions.filter((question) => question.kind === 'LISTENING').every((question) => {
      const sourceQuestionId = (question as typeof question & { sourceQuestionId: string }).sourceQuestionId
      const source = rawQuestionsByLessonId.get(question.lessonId)
        ?.find((candidate) => candidate.id === sourceQuestionId)
      return source?.audioAssetIds?.length === 1
    })).toBe(true)
  })

  it('fails closed for checkpoint registration drift and duplicate question IDs', async () => {
    const driftRoot = await createFixture()
    await writeCheckpointFixture(driftRoot, (checkpoint) => { checkpoint.id = 'foreign-checkpoint' })
    await expect(loadCourse(driftRoot, 'hsk1')).rejects.toThrow(/checkpoint file id foreign-checkpoint does not match registration hsk1-checkpoint-01/i)

    const duplicateRoot = await createFixture()
    await writeCheckpointFixture(duplicateRoot, (checkpoint) => {
      const questions = checkpoint.questions as Array<Record<string, unknown>>
      questions[1]!.id = questions[0]!.id
    })
    await expect(loadCourse(duplicateRoot, 'hsk1')).rejects.toThrow(/duplicate question id/i)
  })

  it('fails closed for missing or foreign checkpoint lesson scope and invalid distribution', async () => {
    const missingLessonRoot = await createFixture()
    await writeCheckpointFixture(missingLessonRoot, (checkpoint) => {
      checkpoint.lessonIds = ['hsk1-lesson-01', 'hsk1-lesson-99']
    })
    await expect(loadCourse(missingLessonRoot, 'hsk1')).rejects.toThrow(/checkpoint hsk1-checkpoint-01 references missing lesson hsk1-lesson-99/i)

    const foreignQuestionRoot = await createFixture()
    await writeCheckpointFixture(foreignQuestionRoot, (checkpoint) => {
      const questions = checkpoint.questions as Array<Record<string, unknown>>
      questions[0]!.lessonId = 'hsk1-lesson-99'
    })
    await expect(loadCourse(foreignQuestionRoot, 'hsk1')).rejects.toThrow(/question .* references lesson hsk1-lesson-99 outside checkpoint scope/i)

    const distributionRoot = await createFixture()
    await writeCheckpointFixture(distributionRoot, (checkpoint) => {
      const questions = checkpoint.questions as Array<Record<string, unknown>>
      questions[0]!.kind = 'READING'
      delete questions[0]!.audioAssetIds
    })
    await expect(loadCourse(distributionRoot, 'hsk1')).rejects.toThrow(/checkpoint hsk1-checkpoint-01 must contain exactly 5 LISTENING questions/i)
  })

  it('fails closed when Checkpoint 2 omits a required planned stage-two lesson', async () => {
    const fixtureRoot = await createFixture()
    await writeCheckpointTwoWithMissingLessonFixture(fixtureRoot)

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/checkpoint hsk1-checkpoint-02 must cover exactly the canonical lessons through order 10/i)
  })

  it('rejects a registered lesson outside Checkpoint 1 cumulative scope even when every reference resolves', async () => {
    const fixtureRoot = await createFixture()
    const courseRoot = join(fixtureRoot, 'hsk1')
    const coursePath = join(courseRoot, 'course.json')
    const course = JSON.parse(await readFile(coursePath, 'utf8')) as {
      stages: Array<{ lessons: Array<Record<string, unknown>> }>
      lessons: Array<Record<string, unknown>>
    }
    course.stages[0]!.lessons.push({ id: 'hsk1-lesson-06', order: 6, titleZh: 'å¤–', titleVi: 'NgoÃ i pháº¡m vi' })
    course.lessons.push({ id: 'hsk1-lesson-06', order: 6, path: 'lessons/06-foreign.json' })
    await writeJson(coursePath, course)

    await writeCheckpointFixture(fixtureRoot, (checkpoint) => {
      checkpoint.lessonIds = ['hsk1-lesson-01', 'hsk1-lesson-06']
      const questions = checkpoint.questions as Array<Record<string, unknown>>
      for (const question of questions.slice(0, 10)) {
        question.lessonId = 'hsk1-lesson-06'
        question.sourceQuestionId = String(question.sourceQuestionId).replace('hsk1-lesson-01', 'hsk1-lesson-06')
        question.sourceCardId = 'hsk1-lesson-06-card-01'
      }
    })
    const lessonOnePath = join(courseRoot, 'lessons', '01-ni-hao.json')
    const lessonSix = JSON.parse((await readFile(lessonOnePath, 'utf8'))
      .replaceAll('hsk1-lesson-01', 'hsk1-lesson-06')
      .replaceAll('hsk1-deck-01', 'hsk1-deck-06')) as Record<string, unknown>
    lessonSix.order = 6
    await writeJson(join(courseRoot, 'lessons', '06-foreign.json'), lessonSix)

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/checkpoint hsk1-checkpoint-01 must cover exactly the canonical lessons through order 5/i)
  })

  it.each([
    ['titleVi', 'Read E:\\private\\HSK1\\source.pdf page 1'],
    ['description', 'Copied from source page 12'],
  ] as const)('rejects private or source paths embedded in public checkpoint %s', async (field, value) => {
    const fixtureRoot = await createFixture()
    await writeCheckpointFixture(fixtureRoot, (checkpoint) => { checkpoint[field] = value })

    await expect(loadCourse(fixtureRoot, 'hsk1')).rejects.toThrow(/checkpoint hsk1-checkpoint-01 public metadata must not expose a private or source path/i)
  })

  it('fails closed for unresolved checkpoint card/audio references and private path fields', async () => {
    const cardRoot = await createFixture()
    await writeCheckpointFixture(cardRoot, (checkpoint) => {
      const questions = checkpoint.questions as Array<Record<string, unknown>>
      questions[0]!.sourceCardId = 'missing-card'
    })
    await expect(loadCourse(cardRoot, 'hsk1')).rejects.toThrow(/checkpoint question .* references missing source card missing-card/i)

    const audioRoot = await createFixture()
    await writeCheckpointFixture(audioRoot, (checkpoint) => {
      const questions = checkpoint.questions as Array<Record<string, unknown>>
      questions[0]!.audioAssetIds = ['missing-checkpoint-track']
    })
    await expect(loadCourse(audioRoot, 'hsk1')).rejects.toThrow(/checkpoint question .* references missing audio asset missing-checkpoint-track/i)

    const privatePathRoot = await createFixture()
    await writeCheckpointFixture(privatePathRoot, (checkpoint) => {
      checkpoint.sourcePath = 'E:\\private\\HSK1\\source.pdf'
    })
    await expect(loadCourse(privatePathRoot, 'hsk1')).rejects.toThrow(/checkpoint hsk1-checkpoint-01 does not match its schema/i)

    const embeddedPathRoot = await createFixture()
    await writeCheckpointFixture(embeddedPathRoot, (checkpoint) => {
      const questions = checkpoint.questions as Array<Record<string, unknown>>
      questions[0]!.prompt = 'Read E:\\private\\HSK1\\source.pdf page 1'
    })
    await expect(loadCourse(embeddedPathRoot, 'hsk1')).rejects.toThrow(/checkpoint question .* must not expose a private or source path/i)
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
      registeredPath = await writeCheckpointFixture(fixtureRoot)
    }
    await writeFixtureAttestation(fixtureRoot)
    await rm(join(courseRoot, 'source-manifest.json'))

    if (mutation === 'missing') await rm(registeredPath)
    else {
      const registered = JSON.parse(await readFile(registeredPath, 'utf8')) as Record<string, unknown>
      if (kind === 'lesson') registered.titleVi = 'Tampered after attestation'
      else registered.titleVi = 'Tampered after attestation'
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

  it('reports validated vocabulary, lesson, checkpoint, and audio counts', async () => {
    const fixtureRoot = await createFixture()
    await expect(validateCourseRoot(fixtureRoot)).resolves.toEqual({
      courseId: 'hsk1', lessonCount: 1, checkpointCount: 0, sourceAudioCount: 1, runtimeAudioCount: 1,
      officialVocabularyCount: 1, outOfLevelVocabularyCount: 0, lessonAudioCount: 1, introAudioCount: 0,
      sourceAggregateSha256: 'e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca',
      sourceVerificationSnapshotSha256: '722f9808cd1fe1643c34e43ecdddbbdbbdf86824e27132f74dd5c8f62525ed55',
    })
  })

  it('reports the exact complete production HSK 1 invariants', async () => {
    await expect(validateCourseRoot(join(import.meta.dirname, '../../../content/courses'))).resolves.toMatchObject({
      courseId: 'hsk1', lessonCount: 15, checkpointCount: 3,
      officialVocabularyCount: 150, outOfLevelVocabularyCount: 10,
      lessonAudioCount: 121, introAudioCount: 1,
      sourceAudioCount: 122, runtimeAudioCount: 122,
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
