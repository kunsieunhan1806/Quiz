import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExamApiError } from './exam.api'
import {
  ExamStorageConflict,
  ExamStorageError,
  answerQueueKey,
  createExamOperationStore,
  createExamQueue,
  operationStorageKey,
  type ExamQueuedAnswer,
} from './exam-queue'

const userA = '10000000-0000-4000-8000-000000000001'
const userB = '10000000-0000-4000-8000-000000000002'
const attemptId = '20000000-0000-4000-8000-000000000001'
const optionA = '30000000-0000-4000-8000-000000000001'
const optionB = '30000000-0000-4000-8000-000000000002'
const keys = [
  '40000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000002',
  '40000000-0000-4000-8000-000000000003',
  '40000000-0000-4000-8000-000000000004',
]
const times = [
  '2026-08-07T00:00:00.000Z',
  '2026-08-07T00:00:01.000Z',
  '2026-08-07T00:00:02.000Z',
  '2026-08-07T00:00:03.000Z',
]

function factories() {
  let keyIndex = 0
  let timeIndex = 0
  return {
    randomUUID: () => keys[keyIndex++]!,
    now: () => times[timeIndex++]!,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  return { promise: new Promise<T>((done, fail) => { resolve = done; reject = fail }), resolve, reject }
}

function stored(key: string): unknown {
  return JSON.parse(localStorage.getItem(key) ?? 'null')
}

describe('exam answer queue and pending operations', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear() })

  it('uses exact user/attempt keys and persists only the versioned minimal answer fields', () => {
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })

    queue.select(2, optionA, 4)

    expect(answerQueueKey(userA, attemptId)).toBe(`hanzi:exam-queue:${userA}:${attemptId}`)
    expect(stored(answerQueueKey(userA, attemptId))).toEqual({
      version: 1,
      entries: [{
        questionIndex: 2,
        selectedOptionId: optionA,
        revision: 5,
        idempotencyKey: keys[0],
        queuedAt: times[0],
      }],
    })
    expect(JSON.stringify(stored(answerQueueKey(userA, attemptId)))).not.toMatch(
      /token|speech|option(s)?"|correct|explanation|source|error|attempt/i,
    )
  })

  it('retains the exact revision/key/body for a repeated selection and replaces it for a changed selection', () => {
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })

    const first = queue.select(1, optionA, 2)
    const retry = queue.select(1, optionA, 99)
    const changed = queue.select(1, optionB, 6)

    expect(retry).toEqual(first)
    expect(changed).toEqual({
      questionIndex: 1,
      selectedOptionId: optionB,
      revision: 7,
      idempotencyKey: keys[1],
      queuedAt: times[1],
    })
    expect(queue.entries).toEqual([changed])
  })

  it('coalesces persisted duplicates to the highest revision per question on reload', () => {
    localStorage.setItem(answerQueueKey(userA, attemptId), JSON.stringify({
      version: 1,
      entries: [
        { questionIndex: 0, selectedOptionId: optionA, revision: 2, idempotencyKey: keys[0], queuedAt: times[0] },
        { questionIndex: 0, selectedOptionId: optionB, revision: 5, idempotencyKey: keys[1], queuedAt: times[1] },
      ],
    }))

    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })

    expect(queue.entries).toEqual([
      { questionIndex: 0, selectedOptionId: optionB, revision: 5, idempotencyKey: keys[1], queuedAt: times[1] },
    ])
    expect(stored(answerQueueKey(userA, attemptId))).toEqual({ version: 1, entries: queue.entries })
  })

  it.each([
    '{not-json',
    JSON.stringify({ version: 2, entries: [] }),
    JSON.stringify({ version: 1, entries: [{ questionIndex: -1 }] }),
  ])('quarantines corrupt or unknown answer storage without executing it: %s', (raw) => {
    localStorage.setItem(answerQueueKey(userA, attemptId), raw)

    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })

    expect(queue.entries).toEqual([])
    expect(queue.quarantineError).toMatchObject({ code: 'EXAM_STORAGE_CORRUPT' })
    expect(queue.quarantineError?.message).toBe('Dữ liệu bài thi đã lưu không hợp lệ và đã được xóa.')
    expect(queue.quarantineError?.message).not.toContain(raw)
    expect(localStorage.getItem(answerQueueKey(userA, attemptId))).toBeNull()
  })

  it('never reads another user queue and fails closed on equal-revision multi-tab disagreement', () => {
    localStorage.setItem(answerQueueKey(userB, attemptId), JSON.stringify({
      version: 1,
      entries: [{ questionIndex: 0, selectedOptionId: optionB, revision: 9, idempotencyKey: keys[3], queuedAt: times[3] }],
    }))
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })
    const local = queue.select(0, optionA, 0)
    localStorage.setItem(answerQueueKey(userA, attemptId), JSON.stringify({
      version: 1,
      entries: [{ ...local, selectedOptionId: optionB }],
    }))

    expect(() => queue.syncFromStorage([{ index: 0, selectedOptionId: null, revision: 0 }])).toThrow(ExamStorageConflict)
    expect(queue.entries).toEqual([local])
    expect(queue.entries).not.toEqual(stored(answerQueueKey(userB, attemptId)))
  })

  it('merges higher local revisions over the server and accepts higher storage-event revisions', () => {
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })
    const local = queue.select(0, optionA, 3)
    expect(queue.mergeServer([{ index: 0, selectedOptionId: optionB, revision: 2 }])).toEqual([local])
    const remote: ExamQueuedAnswer = {
      questionIndex: 0,
      selectedOptionId: optionB,
      revision: 8,
      idempotencyKey: keys[3],
      queuedAt: times[3],
    }
    localStorage.setItem(answerQueueKey(userA, attemptId), JSON.stringify({ version: 1, entries: [remote] }))

    queue.handleStorageEvent(new StorageEvent('storage', {
      key: answerQueueKey(userA, attemptId),
      newValue: localStorage.getItem(answerQueueKey(userA, attemptId)),
    }), [{ index: 0, selectedOptionId: optionA, revision: 3 }])

    expect(queue.entries).toEqual([remote])
  })

  it('flushes once, sequentially, and coalesces concurrent callers', async () => {
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })
    queue.select(1, optionA, 0)
    queue.select(0, optionB, 0)
    const first = deferred<void>()
    const order: number[] = []
    const send = vi.fn((entry: ExamQueuedAnswer) => {
      order.push(entry.questionIndex)
      return entry.questionIndex === 1 ? first.promise : Promise.resolve()
    })

    const flushing = queue.flush(send)
    const duplicate = queue.flush(send)
    expect(duplicate).toBe(flushing)
    expect(order).toEqual([1])
    first.resolve()
    await expect(flushing).resolves.toEqual({ sent: 2, remaining: 0 })

    expect(order).toEqual([1, 0])
    expect(send).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(answerQueueKey(userA, attemptId))).toBeNull()
  })

  it('serializes different revisions on one question and rereads the latest after the tail', async () => {
    const first = deferred<void>()
    const sends: ExamQueuedAnswer[] = []
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })
    queue.select(0, optionA, 0)
    const initial = queue.flushQuestion(0, async (entry) => {
      sends.push(entry)
      await first.promise
    })
    queue.select(0, optionB, 1)
    const changed = queue.flushQuestion(0, async (entry) => { sends.push(entry) })
    const duplicate = queue.flushQuestion(0, async (entry) => { sends.push(entry) })

    expect(sends).toHaveLength(1)
    first.resolve()
    await Promise.all([initial, changed, duplicate])

    expect(sends.map(({ selectedOptionId, revision }) => ({ selectedOptionId, revision }))).toEqual([
      { selectedOptionId: optionA, revision: 1 },
      { selectedOptionId: optionB, revision: 2 },
    ])
  })

  it('never lets an old successful flush delete a newer multi-tab answer', async () => {
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })
    queue.select(0, optionA, 0)
    const response = deferred<void>()
    const flushing = queue.flush(() => response.promise)
    const remote: ExamQueuedAnswer = {
      questionIndex: 0,
      selectedOptionId: optionB,
      revision: 2,
      idempotencyKey: keys[3],
      queuedAt: times[3],
    }
    localStorage.setItem(answerQueueKey(userA, attemptId), JSON.stringify({ version: 1, entries: [remote] }))

    response.resolve()
    await flushing

    expect(queue.entries).toEqual([remote])
    expect(stored(answerQueueKey(userA, attemptId))).toEqual({ version: 1, entries: [remote] })
  })

  it('semantically settles equal-revision same-option snapshots but conflicts on a different option', async () => {
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })
    const local = queue.select(0, optionA, 0)
    const sameOption = { ...local, idempotencyKey: keys[3], queuedAt: times[3] }
    localStorage.setItem(answerQueueKey(userA, attemptId), JSON.stringify({ version: 1, entries: [sameOption] }))

    await expect(queue.flushQuestion(0, () => Promise.resolve())).resolves.toBe(true)
    expect(queue.entries).toEqual([])

    const conflicting = queue.select(0, optionA, 0)
    localStorage.setItem(answerQueueKey(userA, attemptId), JSON.stringify({
      version: 1,
      entries: [{ ...conflicting, selectedOptionId: optionB, idempotencyKey: keys[2], queuedAt: times[2] }],
    }))
    await expect(queue.flushQuestion(0, () => Promise.resolve())).rejects.toBeInstanceOf(ExamStorageConflict)
  })

  it('clears and surfaces safe sync-time queue corruption without executing it', () => {
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })
    queue.select(0, optionA, 0)
    localStorage.setItem(answerQueueKey(userA, attemptId), '{secret-corruption')

    expect(() => queue.syncFromStorage([])).toThrow(ExamStorageError)
    expect(queue.quarantineError?.message).not.toContain('secret-corruption')
    expect(localStorage.getItem(answerQueueKey(userA, attemptId))).toBeNull()
  })

  it.each([
    [new ExamApiError(0, 'NETWORK_ERROR', 'offline'), true],
    [new ExamApiError(503, 'REQUEST_FAILED', 'retry'), true],
    [new ExamApiError(400, 'VALIDATION_ERROR', 'bad input'), false],
    [new ExamApiError(409, 'EXAM_ANSWER_STALE', 'stale'), true],
  ] as const)('classifies flush failure %s and retains only retryable/special entries', async (failure, retained) => {
    const queue = createExamQueue({ userId: userA, attemptId, ...factories() })
    queue.select(0, optionA, 0)

    await expect(queue.flush(() => Promise.reject(failure))).rejects.toBe(failure)

    expect(queue.entries).toHaveLength(retained ? 1 : 0)
    expect(localStorage.getItem(answerQueueKey(userA, attemptId)) !== null).toBe(retained)
  })

  it.each([
    ['new', { kind: 'START', body: { hskLevel: 'HSK1', questionCount: 10 } }],
    [attemptId, { kind: 'PLAY', questionIndex: 4 }],
    [attemptId, { kind: 'SUBMIT' }],
  ] as const)('persists a stable minimal %s operation and clears only its accepted identity', (scope, input) => {
    const operations = createExamOperationStore({ userId: userA, scope, ...factories() })

    const first = operations.ensure(input)
    const retry = operations.ensure(input)

    expect(retry).toEqual(first)
    expect(operationStorageKey(userA, scope)).toBe(`hanzi:exam-ops:${userA}:${scope}`)
    expect(stored(operationStorageKey(userA, scope))).toEqual({ version: 1, operations: [first] })
    expect(first).toMatchObject({ ...input, idempotencyKey: keys[0], createdAt: times[0] })
    expect(JSON.stringify(first)).not.toMatch(/token|speech|options|correct|explanation|source|error|attempt/i)
    operations.accept({ ...first, idempotencyKey: keys[1] })
    expect(operations.operation).toEqual(first)
    operations.accept(first)
    expect(operations.operation).toBeNull()
    expect(localStorage.getItem(operationStorageKey(userA, scope))).toBeNull()
  })

  it('rejects a conflicting pending operation locally without replacing its stable key/body', () => {
    const operations = createExamOperationStore({ userId: userA, scope: 'new', ...factories() })
    const first = operations.ensure({ kind: 'START', body: { hskLevel: 'HSK1', questionCount: 10 } })

    expect(() => operations.ensure({ kind: 'START', body: { hskLevel: 'HSK1', questionCount: 20 } })).toThrow(ExamStorageConflict)
    expect(operations.operation).toEqual(first)
  })

  it('keeps concurrent PLAY and SUBMIT operations under the one minimal attempt key', () => {
    const operations = createExamOperationStore({ userId: userA, scope: attemptId, ...factories() })

    const play = operations.ensure({ kind: 'PLAY', questionIndex: 0 })
    const submit = operations.ensure({ kind: 'SUBMIT' })

    expect(operations.operations).toEqual([play, submit])
    expect(stored(operationStorageKey(userA, attemptId))).toEqual({ version: 1, operations: [play, submit] })
    operations.accept(play)
    expect(operations.operations).toEqual([submit])
  })

  it('never clears a newer multi-tab operation when an older response is accepted', () => {
    const operations = createExamOperationStore({ userId: userA, scope: attemptId, ...factories() })
    const first = operations.ensure({ kind: 'PLAY', questionIndex: 0 })
    const remote = {
      kind: 'PLAY' as const,
      questionIndex: 1,
      idempotencyKey: keys[3],
      createdAt: times[3],
    }
    localStorage.setItem(operationStorageKey(userA, attemptId), JSON.stringify({ version: 1, operations: [remote] }))

    operations.accept(first)

    expect(operations.operation).toEqual(remote)
    expect(stored(operationStorageKey(userA, attemptId))).toEqual({ version: 1, operations: [remote] })
  })

  it('merges independent multi-tab operations and preserves local work across remote deletion', () => {
    const operations = createExamOperationStore({ userId: userA, scope: attemptId, ...factories() })
    const play = operations.ensure({ kind: 'PLAY', questionIndex: 0 })
    const submit = {
      kind: 'SUBMIT' as const,
      idempotencyKey: keys[3],
      createdAt: times[3],
    }
    localStorage.setItem(operationStorageKey(userA, attemptId), JSON.stringify({ version: 1, operations: [submit] }))

    expect(operations.syncFromStorage()).toEqual([play, submit])
    expect(stored(operationStorageKey(userA, attemptId))).toEqual({ version: 1, operations: [play, submit] })
    localStorage.removeItem(operationStorageKey(userA, attemptId))
    expect(operations.syncFromStorage()).toEqual([play, submit])
  })

  it('fails closed when tabs independently create different pending PLAY operations', () => {
    const operations = createExamOperationStore({ userId: userA, scope: attemptId, ...factories() })
    operations.ensure({ kind: 'PLAY', questionIndex: 0 })
    localStorage.setItem(operationStorageKey(userA, attemptId), JSON.stringify({
      version: 1,
      operations: [{ kind: 'PLAY', questionIndex: 1, idempotencyKey: keys[3], createdAt: times[3] }],
    }))

    expect(() => operations.syncFromStorage()).toThrow(ExamStorageConflict)
  })

  it('fails closed when a storage event replaces the same operation identity with another key', () => {
    const operations = createExamOperationStore({ userId: userA, scope: attemptId, ...factories() })
    const local = operations.ensure({ kind: 'PLAY', questionIndex: 0 })
    localStorage.setItem(operationStorageKey(userA, attemptId), JSON.stringify({
      version: 1,
      operations: [{ ...local, idempotencyKey: keys[3] }],
    }))

    expect(() => operations.syncFromStorage()).toThrow(ExamStorageConflict)
    expect(operations.operations).toEqual([local])
  })

  it('clears and surfaces safe sync-time operation corruption without executing it', () => {
    const operations = createExamOperationStore({ userId: userA, scope: attemptId, ...factories() })
    operations.ensure({ kind: 'SUBMIT' })
    localStorage.setItem(operationStorageKey(userA, attemptId), '{secret-corruption')

    expect(() => operations.syncFromStorage()).toThrow(ExamStorageError)
    expect(operations.quarantineError?.message).not.toContain('secret-corruption')
    expect(localStorage.getItem(operationStorageKey(userA, attemptId))).toBeNull()
  })

  it.each(['{bad', JSON.stringify({ version: 99, operations: [] })])(
    'quarantines corrupt or unknown operation storage and never crosses users: %s',
    (raw) => {
      localStorage.setItem(operationStorageKey(userA, attemptId), raw)
      localStorage.setItem(operationStorageKey(userB, attemptId), JSON.stringify({
        version: 1,
        operations: [{ kind: 'SUBMIT', idempotencyKey: keys[3], createdAt: times[3] }],
      }))

      const operations = createExamOperationStore({ userId: userA, scope: attemptId, ...factories() })

      expect(operations.operation).toBeNull()
      expect(operations.quarantineError).toMatchObject({ code: 'EXAM_STORAGE_CORRUPT' })
      expect(operations.quarantineError?.message).not.toContain(raw)
      expect(localStorage.getItem(operationStorageKey(userA, attemptId))).toBeNull()
      expect(localStorage.getItem(operationStorageKey(userB, attemptId))).not.toBeNull()
    },
  )
})
