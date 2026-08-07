import { describe, expect, it } from 'vitest'
import { CourseSyncConflict, CourseSyncStorageError, createCourseSyncQueue } from './course-sync-queue'

const operation = {
  courseId: 'hsk1', lessonId: 'lesson-1', stepId: 'step-1', expectedRevision: 2,
  body: { completed: true, state: { tab: 'vocab' } },
  idempotencyKey: '60000000-0000-4000-8000-000000000001', createdAt: '2026-08-08T00:00:00.000Z',
}

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return { get length() { return values.size }, clear: () => values.clear(), getItem: (key) => values.get(key) ?? null, key: (index) => [...values.keys()][index] ?? null, removeItem: (key) => { values.delete(key) }, setItem: (key, value) => { values.set(key, value) } }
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
    })).rejects.toBeInstanceOf(CourseSyncConflict)
    expect(sent).toEqual(['step-1'])
    expect(queue.read().map((entry) => entry.stepId)).toEqual(['step-1', 'step-2'])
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
    })).rejects.toThrow('network')
    expect(queue.read().map((entry) => entry.stepId)).toEqual(['step-2'])
  })
})
