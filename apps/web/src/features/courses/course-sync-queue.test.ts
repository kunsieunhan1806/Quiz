import { describe, expect, it } from 'vitest'
import { CourseSyncConflict, CourseSyncStorageError, createCourseSyncQueue, type CourseProgressOperation } from './course-sync-queue'

const operation = {
  courseId: 'hsk1', lessonId: 'lesson-1', stepId: 'step-1', expectedRevision: 2,
  body: { completed: true, state: { tab: 'vocab' } },
  idempotencyKey: '60000000-0000-4000-8000-000000000001', createdAt: '2026-08-08T00:00:00.000Z',
}

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return { get length() { return values.size }, clear: () => values.clear(), getItem: (key) => values.get(key) ?? null, key: (index) => [...values.keys()][index] ?? null, removeItem: (key) => { values.delete(key) }, setItem: (key, value) => { values.set(key, value) } }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('course progress queue', () => {
  it('namespaces pending progress by exact authenticated user', () => {
    const storage = memoryStorage()
    const a = createCourseSyncQueue(storage, 'user-a', 'hsk1')
    const b = createCourseSyncQueue(storage, 'user-b', 'hsk1')
    a.enqueue(operation)
    expect(b.read()).toEqual([])
    expect(storage.getItem('hanzi:course-progress:v1:user-a:hsk1')).not.toContain('accessToken')
  })

  it('replays same-user operations in creation order and leaves unsent work after a conflict', async () => {
    const queue = createCourseSyncQueue(memoryStorage(), 'user-a', 'hsk1')
    queue.enqueue(operation)
    queue.enqueue({ ...operation, stepId: 'step-2', expectedRevision: 3, idempotencyKey: '60000000-0000-4000-8000-000000000002', createdAt: '2026-08-08T00:00:01.000Z' })
    const sent: string[] = []
    await expect(queue.flush(async (entry) => {
      sent.push(entry.stepId)
      if (entry.stepId === 'step-1') throw new CourseSyncConflict()
      return entry.expectedRevision + 1
    })).rejects.toBeInstanceOf(CourseSyncConflict)
    expect(sent).toEqual(['step-1'])
    expect(queue.read().map((entry) => entry.stepId)).toEqual(['step-1', 'step-2'])
  })

  it('hydrates an offline chain and rebases each same-lesson revision from the prior canonical response', async () => {
    const storage = memoryStorage()
    const beforeReload = createCourseSyncQueue(storage, 'user-a', 'hsk1')
    beforeReload.enqueue(operation)
    beforeReload.enqueue({ ...operation, stepId: 'step-2', idempotencyKey: '60000000-0000-4000-8000-000000000002', createdAt: '2026-08-08T00:00:01.000Z' })
    beforeReload.enqueue({ ...operation, lessonId: 'lesson-2', stepId: 'step-a', expectedRevision: 7, idempotencyKey: '60000000-0000-4000-8000-000000000003', createdAt: '2026-08-08T00:00:02.000Z' })

    const afterReload = createCourseSyncQueue(storage, 'user-a', 'hsk1')
    const sent: Array<{ lessonId: string; stepId: string; expectedRevision: number; idempotencyKey: string }> = []
    await afterReload.flush(async (entry) => {
      sent.push({ lessonId: entry.lessonId, stepId: entry.stepId, expectedRevision: entry.expectedRevision, idempotencyKey: entry.idempotencyKey })
      return entry.expectedRevision + 1
    })

    expect(sent).toEqual([
      { lessonId: 'lesson-1', stepId: 'step-1', expectedRevision: 2, idempotencyKey: '60000000-0000-4000-8000-000000000001' },
      { lessonId: 'lesson-1', stepId: 'step-2', expectedRevision: 3, idempotencyKey: '60000000-0000-4000-8000-000000000002' },
      { lessonId: 'lesson-2', stepId: 'step-a', expectedRevision: 7, idempotencyKey: '60000000-0000-4000-8000-000000000003' },
    ])
    expect(afterReload.read()).toEqual([])
    expect(storage.getItem('hanzi:course-progress:v1:user-a:hsk1')).toBeNull()
  })

  it('drains an operation appended while a shared flush request is active', async () => {
    const queue = createCourseSyncQueue(memoryStorage(), 'user-a', 'hsk1')
    const firstResponse = deferred<number>()
    const sent: Array<{ stepId: string; expectedRevision: number }> = []
    queue.enqueue(operation)
    const send = (entry: CourseProgressOperation) => {
      sent.push({ stepId: entry.stepId, expectedRevision: entry.expectedRevision })
      return entry.stepId === 'step-1' ? firstResponse.promise : Promise.resolve(4)
    }

    const firstFlush = queue.flush(send)
    queue.enqueue({ ...operation, stepId: 'step-2', idempotencyKey: '60000000-0000-4000-8000-000000000002', createdAt: '2026-08-08T00:00:01.000Z' })
    const concurrentFlush = queue.flush(send)
    expect(concurrentFlush).toBe(firstFlush)
    firstResponse.resolve(3)

    await expect(Promise.all([firstFlush, concurrentFlush])).resolves.toEqual([
      { sent: 2, remaining: 0 },
      { sent: 2, remaining: 0 },
    ])
    expect(sent).toEqual([
      { stepId: 'step-1', expectedRevision: 2 },
      { stepId: 'step-2', expectedRevision: 3 },
    ])
    expect(queue.read()).toEqual([])
  })

  it('rechecks the queue when an append races with active-flush completion', async () => {
    const queue = createCourseSyncQueue(memoryStorage(), 'user-a', 'hsk1')
    const firstResponse = deferred<number>()
    const sent: Array<{ stepId: string; expectedRevision: number }> = []
    queue.enqueue(operation)
    const send = (entry: CourseProgressOperation) => {
      sent.push({ stepId: entry.stepId, expectedRevision: entry.expectedRevision })
      return entry.stepId === 'step-1' ? firstResponse.promise : Promise.resolve(4)
    }

    const activeFlush = queue.flush(send)
    let boundaryFlush: Promise<{ sent: number; remaining: number }> | undefined
    void firstResponse.promise.then(() => {
      queue.enqueue({ ...operation, stepId: 'step-2', idempotencyKey: '60000000-0000-4000-8000-000000000002', createdAt: '2026-08-08T00:00:01.000Z' })
      boundaryFlush = queue.flush(send)
    })
    firstResponse.resolve(3)

    await expect(activeFlush).resolves.toEqual({ sent: 2, remaining: 0 })
    await Promise.resolve()
    expect(boundaryFlush).toBe(activeFlush)
    expect(sent).toEqual([
      { stepId: 'step-1', expectedRevision: 2 },
      { stepId: 'step-2', expectedRevision: 3 },
    ])
    expect(queue.read()).toEqual([])
  })

  it('persists a rebased queue head and stops fail-closed on a genuine external stale conflict', async () => {
    const storage = memoryStorage()
    const queue = createCourseSyncQueue(storage, 'user-a', 'hsk1')
    queue.enqueue(operation)
    queue.enqueue({ ...operation, stepId: 'step-2', idempotencyKey: '60000000-0000-4000-8000-000000000002', createdAt: '2026-08-08T00:00:01.000Z' })
    const revisions: number[] = []

    await expect(queue.flush(async (entry) => {
      revisions.push(entry.expectedRevision)
      if (entry.stepId === 'step-2') throw new CourseSyncConflict()
      return 3
    })).rejects.toBeInstanceOf(CourseSyncConflict)

    expect(revisions).toEqual([2, 3])
    expect(queue.read()).toEqual([expect.objectContaining({ stepId: 'step-2', expectedRevision: 3 })])
    expect(JSON.parse(storage.getItem('hanzi:course-progress:v1:user-a:hsk1') ?? '').operations).toEqual([
      expect.objectContaining({ stepId: 'step-2', expectedRevision: 3 }),
    ])
  })

  it('rejects sensitive state so credentials and assessment answers cannot enter persistent progress', () => {
    const queue = createCourseSyncQueue(memoryStorage(), 'user-a', 'hsk1')
    expect(() => queue.enqueue({ ...operation, body: { completed: true, state: { accessToken: 'secret' } } })).toThrow(CourseSyncStorageError)
    expect(queue.read()).toEqual([])
  })

  it.each([
    ['Bearer token', { tab: 'Bearer token' }],
    ['answer text', { tab: 'correct answer' }],
    ['source path', { tab: '/private/source/content.json' }],
    ['oversized string', { tab: 'v'.repeat(81) }],
    ['unrecognized field', { freeText: 'hello' }],
  ])('rejects unsafe state values even under harmless keys: %s', (_label, state) => {
    const queue = createCourseSyncQueue(memoryStorage(), 'user-a', 'hsk1')
    expect(() => queue.enqueue({ ...operation, body: { completed: true, state } })).toThrow(CourseSyncStorageError)
    expect(queue.read()).toEqual([])
  })

  it('rejects duplicate idempotency keys and non-canonical UTC timestamps', () => {
    const storage = memoryStorage()
    const queue = createCourseSyncQueue(storage, 'user-a', 'hsk1')
    queue.enqueue(operation)
    expect(() => queue.enqueue({ ...operation, stepId: 'step-2' })).toThrow(CourseSyncStorageError)
    expect(() => queue.enqueue({ ...operation, idempotencyKey: '60000000-0000-4000-8000-000000000002', createdAt: '2026-08-08T07:00:00+07:00' })).toThrow(CourseSyncStorageError)
    expect(queue.read()).toHaveLength(1)
  })

  it('orders equal UTC timestamps by idempotency key', () => {
    const queue = createCourseSyncQueue(memoryStorage(), 'user-a', 'hsk1')
    queue.enqueue({ ...operation, stepId: 'step-2', idempotencyKey: '60000000-0000-4000-8000-000000000002' })
    queue.enqueue(operation)
    expect(queue.read().map((entry) => entry.idempotencyKey)).toEqual([
      '60000000-0000-4000-8000-000000000001',
      '60000000-0000-4000-8000-000000000002',
    ])
  })

  it('fails closed on duplicate persisted keys and removes only an accepted entry', async () => {
    const storage = memoryStorage()
    storage.setItem('hanzi:course-progress:v1:user-a:hsk1', JSON.stringify({ version: 1, operations: [operation, { ...operation, stepId: 'step-2' }] }))
    const corrupt = createCourseSyncQueue(storage, 'user-a', 'hsk1')
    expect(corrupt.read()).toEqual([])
    expect(storage.getItem('hanzi:course-progress:v1:user-a:hsk1')).toBeNull()
    const queue = createCourseSyncQueue(storage, 'user-a', 'hsk1')
    queue.enqueue(operation)
    queue.enqueue({ ...operation, stepId: 'step-2', idempotencyKey: '60000000-0000-4000-8000-000000000002', createdAt: '2026-08-08T00:00:01.000Z' })
    await expect(queue.flush(async (entry) => {
      if (entry.stepId === 'step-2') throw new Error('network')
      return entry.expectedRevision + 1
    })).rejects.toThrow('network')
    expect(queue.read().map((entry) => entry.stepId)).toEqual(['step-2'])
  })
})
