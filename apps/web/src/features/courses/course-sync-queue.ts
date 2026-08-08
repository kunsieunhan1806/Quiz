import type { SaveLessonStepInput } from '@hanzi/shared'

const VERSION = 1
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export type CourseProgressOperation = {
  courseId: string
  lessonId: string
  stepId: string
  expectedRevision: number
  body: Omit<SaveLessonStepInput, 'expectedRevision'>
  idempotencyKey: string
  createdAt: string
}

export class CourseSyncConflict extends Error {
  readonly code = 'COURSE_PROGRESS_STALE'
  constructor() { super('Tiến độ bài học đã thay đổi. Hãy tải lại trước khi lưu.') }
}

export class CourseSyncStorageError extends Error {
  readonly code = 'COURSE_PROGRESS_STORAGE_INVALID'
  constructor() { super('Dữ liệu tiến độ cục bộ không hợp lệ và đã được xóa.') }
}

export function courseProgressKey(userId: string, courseId: string): string {
  return `hanzi:course-progress:v1:${userId}:${courseId}`
}

function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function exactKeys(value: Record<string, unknown>, keys: string[]): boolean { const actual = Object.keys(value).sort(); return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index]) }
function validContentId(value: unknown): value is string { return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{1,79}$/.test(value) }
function validInstant(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false
  const instant = new Date(value)
  return Number.isFinite(instant.getTime()) && instant.toISOString() === value
}
function validState(value: unknown): value is Record<string, unknown> {
  if (!record(value)) return false
  const entries = Object.entries(value)
  if (entries.length > 4) return false
  return entries.every(([key, item]) => {
    if (key === 'tab') return item === 'overview' || item === 'vocab' || item === 'dialogue' || item === 'grammar' || item === 'pronunciation' || item === 'writing'
    if (key === 'stepIndex') return Number.isInteger(item) && Number(item) >= 0 && Number(item) <= 99
    if (key === 'scrollPercent') return Number.isInteger(item) && Number(item) >= 0 && Number(item) <= 100
    if (key === 'audioEnabled') return typeof item === 'boolean'
    return false
  })
}

function parseOperation(value: unknown, courseId: string): CourseProgressOperation {
  if (!record(value) || !exactKeys(value, ['courseId', 'lessonId', 'stepId', 'expectedRevision', 'body', 'idempotencyKey', 'createdAt'])) throw new CourseSyncStorageError()
  if (!validContentId(value.courseId) || value.courseId !== courseId || !validContentId(value.lessonId) || !validContentId(value.stepId) || !Number.isInteger(value.expectedRevision) || Number(value.expectedRevision) < 0 || typeof value.idempotencyKey !== 'string' || !UUID.test(value.idempotencyKey) || !validInstant(value.createdAt) || !record(value.body)) throw new CourseSyncStorageError()
  const body = value.body
  const bodyKeys = Object.keys(body).sort()
  if (!bodyKeys.every((key) => key === 'completed' || key === 'score' || key === 'state') || typeof body.completed !== 'boolean' || (body.score !== undefined && (!Number.isInteger(body.score) || Number(body.score) < 0 || Number(body.score) > 100)) || !validState(body.state)) throw new CourseSyncStorageError()
  return { courseId: value.courseId, lessonId: value.lessonId, stepId: value.stepId, expectedRevision: value.expectedRevision as number, body: { completed: body.completed, ...(body.score === undefined ? {} : { score: body.score as number }), state: body.state as Record<string, string | number | boolean | null> }, idempotencyKey: value.idempotencyKey, createdAt: value.createdAt }
}

function parse(raw: string, courseId: string): CourseProgressOperation[] {
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw new CourseSyncStorageError() }
  if (!record(value) || !exactKeys(value, ['version', 'operations']) || value.version !== VERSION || !Array.isArray(value.operations)) throw new CourseSyncStorageError()
  const operations = value.operations.map((operation) => parseOperation(operation, courseId))
  if (new Set(operations.map((operation) => operation.idempotencyKey)).size !== operations.length) throw new CourseSyncStorageError()
  return operations.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.idempotencyKey.localeCompare(right.idempotencyKey))
}

export function createCourseSyncQueue(storage: Storage, userId: string, courseId: string) {
  const key = courseProgressKey(userId, courseId)
  let operations: CourseProgressOperation[] = []
  let flushing: Promise<{ sent: number; remaining: number }> | null = null
  let mutationVersion = 0

  const persist = (): void => {
    if (operations.length === 0) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify({ version: VERSION, operations }))
  }
  const load = (surface = false): CourseProgressOperation[] => {
    const raw = storage.getItem(key)
    if (raw === null) return []
    try { return parse(raw, courseId) } catch (cause) {
      storage.removeItem(key)
      if (surface) throw cause
      return []
    }
  }
  operations = load()

  const queue = {
    read(): CourseProgressOperation[] { return operations.map((entry) => ({ ...entry, body: { ...entry.body, state: { ...entry.body.state } } })) },
    enqueue(input: CourseProgressOperation): CourseProgressOperation {
      const entry = parseOperation({ ...input, idempotencyKey: input.idempotencyKey.toLowerCase() }, courseId)
      if (operations.some((operation) => operation.idempotencyKey === entry.idempotencyKey)) throw new CourseSyncStorageError()
      operations = [...operations, entry].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.idempotencyKey.localeCompare(right.idempotencyKey))
      mutationVersion += 1
      persist()
      return queue.read().find((operation) => operation.idempotencyKey === entry.idempotencyKey)!
    },
    clear(): void { operations = []; mutationVersion += 1; storage.removeItem(key) },
    flush(send: (entry: CourseProgressOperation) => Promise<number>): Promise<{ sent: number; remaining: number }> {
      if (flushing) return flushing
      const run = async (): Promise<{ sent: number; remaining: number }> => {
        let sent = 0
        const canonicalRevisions = new Map<string, number>()
        while (true) {
          let current = operations[0]
          if (!current) {
            const observedVersion = mutationVersion
            await Promise.resolve()
            if (operations.length === 0 && mutationVersion === observedVersion) return { sent, remaining: 0 }
            continue
          }
          const latestCanonicalRevision = canonicalRevisions.get(current.lessonId)
          if (latestCanonicalRevision !== undefined && current.expectedRevision !== latestCanonicalRevision) {
            current = { ...current, expectedRevision: latestCanonicalRevision }
            operations = [current, ...operations.slice(1)]
            persist()
          }
          const snapshot = { ...current, body: { ...current.body, state: { ...current.body.state } } }
          let canonicalRevision: number
          try { canonicalRevision = await send(snapshot) } catch (cause) {
            if (cause instanceof CourseSyncConflict || (record(cause) && cause.code === 'COURSE_PROGRESS_STALE')) throw new CourseSyncConflict()
            throw cause
          }
          if (!Number.isInteger(canonicalRevision) || canonicalRevision < 0) throw new CourseSyncStorageError()
          canonicalRevisions.set(snapshot.lessonId, canonicalRevision)
          const acceptedIndex = operations.findIndex((entry) => entry.idempotencyKey === snapshot.idempotencyKey)
          if (acceptedIndex >= 0) operations = [...operations.slice(0, acceptedIndex), ...operations.slice(acceptedIndex + 1)]
          operations = operations.map((entry) => entry.lessonId === snapshot.lessonId
            ? { ...entry, expectedRevision: canonicalRevision }
            : entry)
          persist()
          sent += 1
        }
      }
      const request = run().finally(() => { if (flushing === request) flushing = null })
      flushing = request
      return request
    },
  }
  return queue
}
