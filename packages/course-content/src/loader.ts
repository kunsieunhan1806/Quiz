import { createHash } from 'node:crypto'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { Value } from '@sinclair/typebox/value'
import type { TSchema } from '@sinclair/typebox'

import { type CourseDocument, CourseDocumentSchema, type CourseValidationReport, type MediaManifest, MediaManifestSchema, type OfficialDeckSeed, type PrivateCourse, type PrivateLesson, PrivateLessonSchema } from './schema.js'

type ValidationResult = { course: PrivateCourse; report: CourseValidationReport }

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

function validateLesson(lesson: PrivateLesson, registration: CourseDocument['lessons'][number], media: MediaManifest, ids: Set<string>, errors: string[]) {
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
    addUnique(ids, question.id, 'question', errors)
    questions.add(question.id)
    const options = new Set<string>()
    for (const option of question.options) {
      addUnique(ids, option.id, 'option', errors)
      options.add(option.id)
    }
    if (!options.has(question.correctOptionId)) errors.push(`question ${question.id} must have exactly one correct option`)
    if (question.sourceCardId !== null && !cards.has(question.sourceCardId)) errors.push(`question ${question.id} references missing source card ${question.sourceCardId}`)
    if (question.kind === 'LISTENING' && !question.audioAssetIds?.length) errors.push(`listening question ${question.id} must reference at least one audio asset`)
    for (const audioId of question.audioAssetIds ?? []) {
      if (!mediaIds.has(audioId)) errors.push(`question ${question.id} references missing audio asset ${audioId}`)
      else if (!publicRuntime.has(audioId)) errors.push(`question ${question.id} audio asset ${audioId} is not a public course-media MP3`)
    }
  }
  for (const step of lesson.steps) {
    addUnique(ids, step.id, 'step', errors)
    for (const audioId of step.audioAssetIds ?? []) if (!mediaIds.has(audioId)) errors.push(`missing audio asset: ${audioId}`)
    if (step.type === 'VOCABULARY') for (const cardId of step.cardIds) if (!cards.has(cardId)) errors.push(`step ${step.id} references missing card ${cardId}`)
    if (step.type === 'ASSESSMENT') for (const questionId of step.questionIds) if (!questions.has(questionId)) errors.push(`step ${step.id} references missing question ${questionId}`)
  }
}

async function validateCourse(root: string, courseId: string): Promise<ValidationResult> {
  const errors: string[] = []
  const contentRoot = resolve(root)
  if (isAbsolute(courseId) || courseId.includes('/') || courseId.includes('\\') || /^[a-z]:/i.test(courseId)) {
    throw new CourseValidationError([`invalid course id: ${courseId}`])
  }
  const courseRoot = resolve(contentRoot, courseId)
  if (!isWithin(contentRoot, courseRoot)) throw new CourseValidationError([`invalid course id: ${courseId}`])
  const document = await parseFile<CourseDocument>(resolve(courseRoot, 'course.json'), CourseDocumentSchema, `course ${courseId}`, errors)
  const media = await parseFile<MediaManifest>(resolve(courseRoot, 'media-manifest.json'), MediaManifestSchema, `media manifest for ${courseId}`, errors)
  if (!document || !media) throw new CourseValidationError(errors)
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
    validateLesson(lesson, registration, media, ids, errors)
    lessons.push(lesson)
  }
  const runtimeMediaRoot = resolve(contentRoot, '..', '..', 'apps', 'web', 'public', 'course-media')
  for (const asset of media.assets) {
    const sourcePath = mediaAssetPath(courseRoot, runtimeMediaRoot, asset.sourcePath, `source audio asset ${asset.id}`, errors)
    const runtimePath = mediaAssetPath(courseRoot, runtimeMediaRoot, asset.runtimePath, `runtime audio asset ${asset.id}`, errors)
    if (sourcePath) await verifyAsset(sourcePath, asset.sha256, `source audio asset ${asset.id}`, errors)
    if (runtimePath) await verifyAsset(runtimePath, asset.sha256, `runtime audio asset ${asset.id}`, errors)
  }
  const checkpoints = new Set<string>()
  for (const checkpoint of document.checkpoints) {
    addUnique(ids, checkpoint.id, 'checkpoint', errors)
    if (checkpoints.has(checkpoint.id)) errors.push(`duplicate checkpoint id: ${checkpoint.id}`)
    checkpoints.add(checkpoint.id)
    const checkpointPath = assetPath(courseRoot, checkpoint.path, `checkpoint ${checkpoint.id} path`, errors)
    if (!checkpointPath) continue
    try {
      JSON.parse(await readFile(checkpointPath.path, 'utf8'))
    } catch (error) {
      errors.push(`checkpoint ${checkpoint.id} could not be read: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (errors.length) throw new CourseValidationError(errors)
  const course: PrivateCourse = { id: document.id, version: document.version, title: document.title, completionLessonId: document.completionLessonId, stages: document.stages.map((stage) => ({ ...stage, lessons: [...stage.lessons].sort((left, right) => left.order - right.order) })).sort((left, right) => left.order - right.order), lessons: lessons.sort((a, b) => a.order - b.order), checkpoints: document.checkpoints, audio: media.assets.map(({ id, runtimePath }) => ({ id, runtimePath })) }
  return { course, report: { courseId: course.id, lessonCount: lessons.length, checkpointCount: document.checkpoints.length, sourceAudioCount: media.assets.filter((asset) => asset.sourcePath.length > 0).length, runtimeAudioCount: media.assets.filter((asset) => asset.runtimePath.length > 0).length } }
}

export async function loadCourse(root: string, courseId: string): Promise<PrivateCourse> {
  return (await validateCourse(root, courseId)).course
}

export async function validateCourseRoot(root: string): Promise<CourseValidationReport> {
  const courseIds = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
  if (courseIds.length === 0) throw new CourseValidationError(['no course directories found'])
  const results = await Promise.allSettled(courseIds.map((courseId) => validateCourse(root, courseId)))
  const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : [])
  if (errors.length) throw new CourseValidationError(errors)
  const reports = results.flatMap((result) => result.status === 'fulfilled' ? [result.value.report] : [])
  if (reports.length !== 1) throw new CourseValidationError(['validateCourseRoot requires exactly one course'])
  return reports[0] as CourseValidationReport
}

export function officialDeckSeeds(course: PrivateCourse): OfficialDeckSeed[] {
  return course.lessons.map((lesson) => ({ id: lesson.deck.id, title: lesson.deck.title, description: lesson.deck.description, cards: lesson.deck.cards.map((card) => ({ ...card })) }))
}
