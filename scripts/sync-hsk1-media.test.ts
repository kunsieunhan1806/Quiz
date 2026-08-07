import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildMediaSyncPlan } from './sync-hsk1-media.js'

const sourceRoot = resolve(process.cwd(), '..', '..', 'HSK1')
const runtimeRoot = resolve(process.cwd(), 'apps', 'web', 'public', 'course-media', 'hsk1')
const execFileAsync = promisify(execFile)

async function snapshotTree(root: string): Promise<Array<{ path: string; size: number; sha256: string }>> {
  const entries = await readdir(root, { withFileTypes: true })
  const snapshots = await Promise.all(entries.flatMap(async (entry) => {
    const path = join(root, entry.name)
    if (entry.isDirectory()) return snapshotTree(path)
    const content = await readFile(path)
    return [{ path: relative(root, path).replaceAll('\\', '/'), size: (await stat(path)).size, sha256: createHash('sha256').update(content).digest('hex') }]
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

  it('runs its CLI when invoked through the TypeScript runtime', async () => {
    await expect(execFileAsync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/sync-hsk1-media.ts', '--lessons', '16'], { cwd: process.cwd() }))
      .rejects.toMatchObject({ stderr: expect.stringMatching(/lessons must contain HSK lesson numbers/i) })
  })
})
