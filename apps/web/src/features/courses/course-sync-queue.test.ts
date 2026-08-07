import { describe, expect, it } from 'vitest'
import { CourseSyncConflict, createCourseSyncQueue } from './course-sync-queue'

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

    expect(() => queue.enqueue({ ...operation, body: { completed: true, state: { accessToken: 'secret' } } })).toThrow('Dữ liệu tiến độ')
    expect(queue.read()).toEqual([])
  })
})
