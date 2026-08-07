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
function validInstant(value: unknown): value is string { return typeof value === 'string' && Number.isFinite(Date.parse(value)) }
function validState(value: unknown): value is Record<string, unknown> {
  return record(value) && Object.keys(value).length <= 50 && Object.entries(value).every(([key, item]) => (
    key.length > 0 && key.length <= 80
    && !/(token|password|secret|answer|correct|content|source|private)/i.test(key)
    && (item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
  ))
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
  return operations.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
}

export function createCourseSyncQueue(storage: Storage, userId: string, courseId: string) {
  const key = courseProgressKey(userId, courseId)
  let operations: CourseProgressOperation[] = []
  let flushing: Promise<{ sent: number; remaining: number }> | null = null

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
      operations = [...operations, entry].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      persist()
      return queue.read().at(-1)!
    },
    clear(): void { operations = []; storage.removeItem(key) },
    flush(send: (entry: CourseProgressOperation) => Promise<unknown>): Promise<{ sent: number; remaining: number }> {
      if (flushing) return flushing
      const run = async (): Promise<{ sent: number; remaining: number }> => {
        let sent = 0
        for (const snapshot of [...operations]) {
          if (!operations.some((entry) => entry.idempotencyKey === snapshot.idempotencyKey)) continue
          try { await send(snapshot) } catch (cause) {
            if (cause instanceof CourseSyncConflict || (record(cause) && cause.code === 'COURSE_PROGRESS_STALE')) throw new CourseSyncConflict()
            throw cause
          }
          operations = operations.filter((entry) => entry.idempotencyKey !== snapshot.idempotencyKey)
          persist(); sent += 1
        }
        return { sent, remaining: operations.length }
      }
      const request = run().finally(() => { if (flushing === request) flushing = null })
      flushing = request
      return request
    },
  }
  return queue
}
