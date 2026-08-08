import { createHash } from 'node:crypto'
import { constants, copyFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export type MediaManifestEntry = {
  id: string
  sourcePath: string
  runtimePath: string
  sha256: string
}

export type MediaSyncPlanItem = MediaManifestEntry & {
  sourcePath: string
  destinationPath: string
  destinationName: string
}

const sourceRootFromEnvironment = () => resolve(process.env.HANZI_HSK1_SOURCE_DIR ?? resolve(process.cwd(), '..', '..', 'HSK1'))
const runtimeRootFromWorkspace = () => resolve(process.cwd(), 'apps', 'web', 'public', 'course-media', 'hsk1')

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !path.includes(`:${sep}`))
}

function assertRuntimeRoot(destinationRoot: string): string {
  const approvedRoot = runtimeRootFromWorkspace()
  const resolvedDestination = resolve(destinationRoot)
  if (!isWithin(approvedRoot, resolvedDestination)) throw new Error(`runtime destination must stay within ${approvedRoot}`)
  return resolvedDestination
}

async function hashFile(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

function sourceFile(sourceRoot: string, folder: string, lesson: number, track: number): string {
  return resolve(sourceRoot, folder, `${String(lesson).padStart(2, '0')}-${track}.mp3`)
}

const trackCounts: Partial<Record<number, { course: number; workbook: number }>> = {
  1: { course: 9, workbook: 5 },
  2: { course: 10, workbook: 5 },
  3: { course: 7, workbook: 2 },
  4: { course: 7, workbook: 2 },
  5: { course: 10, workbook: 2 },
  6: { course: 4, workbook: 2 },
  7: { course: 4, workbook: 2 },
  8: { course: 4, workbook: 2 },
  9: { course: 4, workbook: 2 },
  10: { course: 6, workbook: 2 },
  11: { course: 4, workbook: 2 },
  12: { course: 4, workbook: 2 },
  13: { course: 4, workbook: 2 },
  14: { course: 4, workbook: 2 },
  15: { course: 4, workbook: 2 },
}

export const reservedSourceTracks = [{
  sourcePath: 'MP3 bài tập HSK 1/16 HSK（一级）模拟试卷.mp3',
  classification: 'reserved-for-hsk1-mock',
}] as const

export async function buildMediaSyncPlan(
  sourceRoot: string,
  destinationRoot: string,
  lessons: number[],
  options: { includeIntro?: boolean } = {},
): Promise<MediaSyncPlanItem[]> {
  const resolvedSource = resolve(sourceRoot)
  const resolvedDestination = assertRuntimeRoot(destinationRoot)
  const uniqueLessons = [...new Set(lessons)].sort((left, right) => left - right)
  if (uniqueLessons.length === 0 || uniqueLessons.some((lesson) => !Number.isInteger(lesson) || lesson < 1 || lesson > 15)) throw new Error('lessons must contain HSK lesson numbers from 1 through 15')
  const configuredLessons = uniqueLessons.map((lesson) => {
    const counts = trackCounts[lesson]
    if (!counts) throw new Error(`track configuration is not registered for HSK lesson ${lesson}`)
    return { lesson, counts }
  })

  const plan: MediaSyncPlanItem[] = []
  if (options.includeIntro) {
    const sourcePath = resolve(resolvedSource, 'MP3 giáo trình HSK 1', '00 HSK标准教程1--片头.mp3')
    const destinationName = 'course/00-intro.mp3'
    const destinationPath = resolve(resolvedDestination, destinationName)
    plan.push({
      id: 'hsk1-audio-course-intro',
      sourcePath,
      runtimePath: `course-media/hsk1/${destinationName}`,
      destinationPath,
      destinationName,
      sha256: await hashFile(sourcePath),
    })
  }
  for (const { lesson, counts } of configuredLessons) {
    const groups = [
      { folder: 'MP3 giáo trình HSK 1', destinationFolder: 'course', count: counts.course },
      { folder: 'MP3 bài tập HSK 1', destinationFolder: 'workbook', count: counts.workbook },
    ]
    for (const group of groups) {
      for (let track = 1; track <= group.count; track += 1) {
        const sourcePath = sourceFile(resolvedSource, group.folder, lesson, track)
        const destinationName = `${group.destinationFolder}/${String(lesson).padStart(2, '0')}-${String(track).padStart(2, '0')}.mp3`
        const destinationPath = resolve(resolvedDestination, destinationName)
        if (!isWithin(resolvedDestination, destinationPath)) throw new Error(`destination escapes runtime root: ${destinationName}`)
        const sha256 = await hashFile(sourcePath)
        plan.push({
          id: `hsk1-audio-${group.destinationFolder}-${String(lesson).padStart(2, '0')}-${String(track).padStart(2, '0')}`,
          sourcePath,
          runtimePath: `course-media/hsk1/${destinationName}`,
          destinationPath,
          destinationName,
          sha256,
        })
      }
    }
  }
  return plan
}

function toManifestEntry(item: MediaSyncPlanItem): MediaManifestEntry {
  return { id: item.id, sourcePath: item.runtimePath, runtimePath: item.runtimePath, sha256: item.sha256 }
}

export async function syncLessons(options: { sourceRoot: string; destinationRoot: string; lessons: number[]; includeIntro?: boolean }): Promise<MediaManifestEntry[]> {
  const plan = await buildMediaSyncPlan(options.sourceRoot, options.destinationRoot, options.lessons, { includeIntro: options.includeIntro })
  for (const item of plan) {
    await mkdir(dirname(item.destinationPath), { recursive: true })
    await copyFile(item.sourcePath, item.destinationPath, constants.COPYFILE_EXCL)
    const sourceHashAfterCopy = await hashFile(item.sourcePath)
    const destinationHash = await hashFile(item.destinationPath)
    if (sourceHashAfterCopy !== item.sha256 || destinationHash !== item.sha256) throw new Error(`checksum changed while copying ${item.destinationName}`)
  }
  return plan.map(toManifestEntry)
}

function lessonsFromArguments(argumentsList: string[]): number[] {
  const lessonFlag = argumentsList.indexOf('--lessons')
  if (lessonFlag === -1 || !argumentsList[lessonFlag + 1]) throw new Error('Usage: tsx scripts/sync-hsk1-media.ts --lessons <comma-separated lesson numbers>')
  return argumentsList[lessonFlag + 1].split(',').map((item) => Number(item.trim()))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const argumentsList = process.argv.slice(2)
    const manifest = await syncLessons({
      sourceRoot: sourceRootFromEnvironment(),
      destinationRoot: runtimeRootFromWorkspace(),
      lessons: lessonsFromArguments(argumentsList),
      includeIntro: argumentsList.includes('--include-intro'),
    })
    console.log(JSON.stringify(manifest, null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
