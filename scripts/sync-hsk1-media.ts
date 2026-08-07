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

export async function buildMediaSyncPlan(sourceRoot: string, destinationRoot: string, lessons: number[]): Promise<MediaSyncPlanItem[]> {
  const resolvedSource = resolve(sourceRoot)
  const resolvedDestination = assertRuntimeRoot(destinationRoot)
  const uniqueLessons = [...new Set(lessons)].sort((left, right) => left - right)
  if (uniqueLessons.length === 0 || uniqueLessons.some((lesson) => !Number.isInteger(lesson) || lesson < 1 || lesson > 15)) throw new Error('lessons must contain HSK lesson numbers from 1 through 15')

  const plan: MediaSyncPlanItem[] = []
  for (const lesson of uniqueLessons) {
    const groups = [
      { folder: 'MP3 giáo trình HSK 1', destinationFolder: 'course', count: lesson === 1 ? 9 : 0 },
      { folder: 'MP3 bài tập HSK 1', destinationFolder: 'workbook', count: lesson === 1 ? 5 : 0 },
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

export async function syncLessons(options: { sourceRoot: string; destinationRoot: string; lessons: number[] }): Promise<MediaManifestEntry[]> {
  const plan = await buildMediaSyncPlan(options.sourceRoot, options.destinationRoot, options.lessons)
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
    const manifest = await syncLessons({ sourceRoot: sourceRootFromEnvironment(), destinationRoot: runtimeRootFromWorkspace(), lessons: lessonsFromArguments(process.argv.slice(2)) })
    console.log(JSON.stringify(manifest, null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
