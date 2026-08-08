import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildMediaSyncPlan, syncLessons } from './sync-hsk1-media.js'

const sourceRoot = resolve(process.cwd(), '..', '..', 'HSK1')
const runtimeRoot = resolve(process.cwd(), 'apps', 'web', 'public', 'course-media', 'hsk1')
const execFileAsync = promisify(execFile)

async function snapshotTree(root: string, sourceRoot = root): Promise<Array<{ path: string; size: number; sha256: string }>> {
  const entries = await readdir(root, { withFileTypes: true })
  const snapshots = await Promise.all(entries.flatMap(async (entry) => {
    const path = join(root, entry.name)
    if (entry.isDirectory()) return snapshotTree(path, sourceRoot)
    const content = await readFile(path)
    return [{ path: relative(sourceRoot, path).replaceAll('\\', '/'), size: (await stat(path)).size, sha256: createHash('sha256').update(content).digest('hex') }]
  }))
  return snapshots.flat().sort((left, right) => left.path.localeCompare(right.path))
}

describe('HSK 1 media sync', () => {
  it('maps Lesson 1 source names to stable ASCII destinations without touching source', async () => {
    const before = await snapshotTree(sourceRoot)

    const plan = await buildMediaSyncPlan(sourceRoot, runtimeRoot, [1])

    expect(plan.map((item) => item.destinationName)).toEqual([
      'course/01-01.mp3', 'course/01-02.mp3', 'course/01-03.mp3',
      'course/01-04.mp3', 'course/01-05.mp3', 'course/01-06.mp3',
      'course/01-07.mp3', 'course/01-08.mp3', 'course/01-09.mp3',
      'workbook/01-01.mp3', 'workbook/01-02.mp3', 'workbook/01-03.mp3',
      'workbook/01-04.mp3', 'workbook/01-05.mp3',
    ])
    expect(await snapshotTree(sourceRoot)).toEqual(before)
  })

  it('maps Lessons 2–5 and the introduction to 46 stable destinations in numeric track order', async () => {
    const before = await snapshotTree(sourceRoot)

    const plan = await buildMediaSyncPlan(sourceRoot, runtimeRoot, [5, 2, 4, 3], { includeIntro: true })

    expect(plan).toHaveLength(46)
    expect(plan.map((item) => item.destinationName)).toEqual([
      'course/00-intro.mp3',
      ...Array.from({ length: 10 }, (_, index) => `course/02-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 5 }, (_, index) => `workbook/02-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 7 }, (_, index) => `course/03-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 2 }, (_, index) => `workbook/03-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 7 }, (_, index) => `course/04-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 2 }, (_, index) => `workbook/04-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 10 }, (_, index) => `course/05-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 2 }, (_, index) => `workbook/05-${String(index + 1).padStart(2, '0')}.mp3`),
    ])
    expect(plan[0]).toMatchObject({
      id: 'hsk1-audio-course-intro',
      runtimePath: 'course-media/hsk1/course/00-intro.mp3',
    })
    expect(await snapshotTree(sourceRoot)).toEqual(before)
  })

  it('maps Lessons 6–10 to exactly 32 stable destinations in numeric track order without touching source', async () => {
    const before = await snapshotTree(sourceRoot)

    const plan = await buildMediaSyncPlan(sourceRoot, runtimeRoot, [10, 8, 6, 9, 7])

    expect(plan).toHaveLength(32)
    expect(plan.map((item) => item.destinationName)).toEqual([
      ...Array.from({ length: 4 }, (_, index) => `course/06-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 2 }, (_, index) => `workbook/06-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 4 }, (_, index) => `course/07-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 2 }, (_, index) => `workbook/07-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 4 }, (_, index) => `course/08-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 2 }, (_, index) => `workbook/08-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 4 }, (_, index) => `course/09-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 2 }, (_, index) => `workbook/09-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 6 }, (_, index) => `course/10-${String(index + 1).padStart(2, '0')}.mp3`),
      ...Array.from({ length: 2 }, (_, index) => `workbook/10-${String(index + 1).padStart(2, '0')}.mp3`),
    ])
    expect(await snapshotTree(sourceRoot)).toEqual(before)
  })

  it('maps Lessons 11–15 to exactly 30 stable destinations and explicitly reserves the mock track', async () => {
    const before = await snapshotTree(sourceRoot)
    const module = await import('./sync-hsk1-media.js')

    const plan = await buildMediaSyncPlan(sourceRoot, runtimeRoot, [15, 12, 11, 14, 13])

    expect(plan).toHaveLength(30)
    expect(plan.map((item) => item.destinationName)).toEqual([
      ...Array.from({ length: 5 }, (_, lessonOffset) => {
        const lesson = String(lessonOffset + 11).padStart(2, '0')
        return [
          ...Array.from({ length: 4 }, (_, index) => `course/${lesson}-${String(index + 1).padStart(2, '0')}.mp3`),
          ...Array.from({ length: 2 }, (_, index) => `workbook/${lesson}-${String(index + 1).padStart(2, '0')}.mp3`),
        ]
      }).flat(),
    ])
    expect(module).toHaveProperty('reservedSourceTracks', [{
      sourcePath: 'MP3 bài tập HSK 1/16 HSK（一级）模拟试卷.mp3',
      classification: 'reserved-for-hsk1-mock',
    }])
    expect(plan.some((item) => /16 HSK|mock/i.test(item.sourcePath))).toBe(false)
    expect(await snapshotTree(sourceRoot)).toEqual(before)
  })

  it('rejects a mixed valid and out-of-range request before copying any file', async () => {
    const destinationRoot = await mkdtemp(join(runtimeRoot, '.sync-atomic-'))
    try {
      await expect(syncLessons({ sourceRoot, destinationRoot, lessons: [1, 16] }))
        .rejects.toThrow('lessons must contain HSK lesson numbers from 1 through 15')
      expect(await readdir(destinationRoot)).toEqual([])
    } finally {
      await rm(destinationRoot, { recursive: true, force: true })
    }
  })

  it('keeps duplicate basenames distinct across source directories', async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), 'hanzi-hsk1-snapshot-'))
    try {
      await mkdir(join(fixtureRoot, 'course'), { recursive: true })
      await mkdir(join(fixtureRoot, 'workbook'), { recursive: true })
      await Promise.all([
        writeFile(join(fixtureRoot, 'course', '01-01.mp3'), 'same bytes'),
        writeFile(join(fixtureRoot, 'workbook', '01-01.mp3'), 'same bytes'),
      ])

      expect((await snapshotTree(fixtureRoot)).map((item) => item.path)).toEqual([
        'course/01-01.mp3',
        'workbook/01-01.mp3',
      ])
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true })
    }
  })

  it('runs its CLI when invoked through the TypeScript runtime', async () => {
    await expect(execFileAsync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/sync-hsk1-media.ts', '--lessons', '16'], { cwd: process.cwd() }))
      .rejects.toMatchObject({ stderr: expect.stringMatching(/lessons must contain HSK lesson numbers/i) })
  })
})
