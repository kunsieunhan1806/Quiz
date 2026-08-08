import type {
  ExamAnswerResponse,
  ExamAttemptResponse,
  ExamPlayResponse,
  ExamQuestionPublic,
  ExamResultResponse,
} from '@hanzi/shared'
import { createPinia, disposePinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { ExamApiError, examApi } from './exam.api'
import { ExamStorageConflict, ExamStorageError, answerQueueKey, operationStorageKey } from './exam-queue'
import {
  ExamContextInvalidated,
  ExamInteractionConflict,
  ExamOfflinePending,
  useExamStore,
} from './exam.store'

const userA = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}
const userB = {
  ...userA,
  id: '10000000-0000-4000-8000-000000000002',
  email: 'lan@example.com',
  displayName: 'Lan',
}
const attemptId = '20000000-0000-4000-8000-000000000001'
const now = '2026-08-07T00:00:00.000Z'
const expiresAt = '2026-08-07T00:10:00.000Z'
const lifecycleRuns = Array.from({ length: 10 }, (_value, index) => index)
const settlementRuns = lifecycleRuns.flatMap((run) => (
  (['answer-finalizes', 'submit-finalizes'] as const).map((order) => [order, run] as const)
))
const lateResponseRuns = lifecycleRuns.flatMap((run) => (
  (['resume', 'save', 'play', 'submit'] as const).map((action) => [action, run] as const)
))
const reconciliationBoundaries = lifecycleRuns.flatMap((run) => (
  (['logout', 'crossover', 'reset'] as const).map((boundary) => [boundary, run] as const)
))
let activeTestPinia: Pinia | null = null

function uuid(group: number, index: number): string {
  return `${String(group).padStart(8, '0')}-0000-4000-8000-${String(index).padStart(12, '0')}`
}

function question(index: number): ExamQuestionPublic {
  return {
    id: uuid(3, index + 1),
    index,
    section: index < 5 ? 'LISTENING' : 'READING',
    kind: index < 5 ? 'LISTENING_WORD' : 'READING_MEANING',
    promptVi: `Câu ${index + 1}`,
    options: Array.from({ length: 4 }, (_value, optionIndex) => ({
      id: uuid(4 + index, optionIndex + 1),
      text: `Lựa chọn ${optionIndex + 1}`,
    })),
    selectedOptionId: null,
    revision: 0,
    playCount: 0,
  }
}

function attempt(overrides: Partial<ExamAttemptResponse> = {}): ExamAttemptResponse {
  return {
    attemptId,
    hskLevel: 'HSK1',
    questionCount: 10,
    status: 'IN_PROGRESS',
    effectiveStatus: 'IN_PROGRESS',
    startedAt: now,
    expiresAt,
    finalizedAt: null,
    finalizationRequired: false,
    questions: Array.from({ length: 10 }, (_value, index) => question(index)),
    serverNow: now,
    ...overrides,
  }
}

function answerResponse(index: number, selectedOptionId: string, revision: number): ExamAnswerResponse {
  return { attemptId, questionIndex: index, selectedOptionId, revision, answeredAt: now, serverNow: now }
}

function playResponse(playCount = 1): ExamPlayResponse {
  return { speechText: '你好', playCount, remainingPlays: playCount === 1 ? 1 : 0, serverNow: now }
}

function result(status: 'SUBMITTED' | 'EXPIRED' = 'SUBMITTED'): ExamResultResponse {
  return {
    attemptId,
    status,
    finalizedAt: now,
    totalScore: 0,
    listeningScore: 0,
    readingScore: 0,
    questions: attempt().questions.map((item) => ({
      ...item,
      speechText: item.section === 'LISTENING' ? '你好' : null,
      correctOptionId: item.options[0]!.id,
      explanation: 'Đáp án mẫu.',
      isCorrect: false,
    })),
    serverNow: now,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  return { promise: new Promise<T>((done, fail) => { resolve = done; reject = fail }), resolve, reject }
}

function keyFromCall(call: unknown[] | undefined): string {
  const key = call?.at(-2)
  if (typeof key !== 'string') throw new Error('Missing idempotency key')
  return key
}

function login(user = userA): void {
  if (activeTestPinia) disposePinia(activeTestPinia)
  activeTestPinia = createPinia()
  setActivePinia(activeTestPinia)
  const auth = useAuthStore()
  auth.user = user
  auth.accessToken = `token-${user.id}`
}

describe('resilient exam store', () => {
  beforeEach(() => {
    localStorage.clear()
    login()
  })

  afterEach(() => {
    if (activeTestPinia) disposePinia(activeTestPinia)
    activeTestPinia = null
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('reuses a lost START key across a fresh store and coalesces identical in-flight starts', async () => {
    const lost = new ExamApiError(0, 'NETWORK_ERROR', 'offline')
    const accepted = deferred<ExamAttemptResponse>()
    const start = vi.spyOn(examApi, 'start')
      .mockRejectedValueOnce(lost)
      .mockImplementationOnce(() => accepted.promise)
    const firstStore = useExamStore()
    await expect(firstStore.start({ hskLevel: 'HSK1', questionCount: 10 })).rejects.toBe(lost)
    const firstKey = keyFromCall(start.mock.calls[0])
    expect(localStorage.getItem(operationStorageKey(userA.id, 'new'))).toContain(firstKey)

    login()
    const secondStore = useExamStore()
    const retry = secondStore.start({ hskLevel: 'HSK1', questionCount: 10 })
    const duplicate = secondStore.start({ hskLevel: 'HSK1', questionCount: 10 })
    expect(start).toHaveBeenCalledTimes(2)
    expect(() => secondStore.start({ hskLevel: 'HSK1', questionCount: 20 })).toThrow(ExamInteractionConflict)
    accepted.resolve(attempt())

    await expect(Promise.all([retry, duplicate])).resolves.toEqual([attempt(), attempt()])
    expect(keyFromCall(start.mock.calls[1])).toBe(firstKey)
    expect(secondStore.activeAttempt).toEqual(attempt())
    expect(localStorage.getItem(operationStorageKey(userA.id, 'new'))).toBeNull()
  })

  it.each(lifecycleRuns)('fails closed on a conflicting pending START storage event (run %s)', async () => {
    const starting = deferred<ExamAttemptResponse>()
    vi.spyOn(examApi, 'start').mockImplementationOnce(() => starting.promise)
    const store = useExamStore()
    const pending = store.start({ hskLevel: 'HSK1', questionCount: 10 })
    const key = operationStorageKey(userA.id, 'new')
    const persisted = JSON.parse(localStorage.getItem(key) ?? '{}') as { operations: Array<Record<string, unknown>> }
    localStorage.setItem(key, JSON.stringify({
      version: 1,
      operations: persisted.operations.map((operation) => ({ ...operation, idempotencyKey: uuid(9, 99) })),
    }))

    store.handleStorageEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }))
    starting.resolve(attempt())

    await expect(pending).rejects.toBeInstanceOf(ExamContextInvalidated)
    expect(store.storageError).toBeInstanceOf(ExamStorageConflict)
    expect(store.activeAttempt).toBeNull()
  })

  it('merges a higher queued revision on resume and reports corrupt storage safely', async () => {
    localStorage.setItem(answerQueueKey(userA.id, attemptId), JSON.stringify({
      version: 1,
      entries: [{
        questionIndex: 0,
        selectedOptionId: question(0).options[1]!.id,
        revision: 4,
        idempotencyKey: uuid(9, 1),
        queuedAt: now,
      }],
    }))
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const store = useExamStore()

    await store.resume(attemptId)

    expect(store.activeAttempt?.questions[0]).toMatchObject({
      selectedOptionId: question(0).options[1]!.id,
      revision: 4,
    })
    store.reset()
    localStorage.setItem(answerQueueKey(userA.id, attemptId), '{secret-corruption')
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    await store.resume(attemptId)
    expect(store.storageError).toMatchObject({ code: 'EXAM_STORAGE_CORRUPT' })
    expect(store.storageError?.message).not.toContain('secret-corruption')
  })

  it('quarantines a pending PLAY whose question is outside the resumed attempt', async () => {
    const key = operationStorageKey(userA.id, attemptId)
    localStorage.setItem(key, JSON.stringify({
      version: 1,
      operations: [{
        kind: 'PLAY',
        questionIndex: 15,
        idempotencyKey: uuid(9, 1),
        createdAt: now,
      }],
    }))
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const store = useExamStore()

    await store.resume(attemptId)

    expect(store.storageError).toBeInstanceOf(ExamStorageError)
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('coalesces one selection, then serializes a changed revision/key behind it', async () => {
    const first = deferred<ExamAnswerResponse>()
    const save = vi.spyOn(examApi, 'saveAnswer')
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(answerResponse(0, question(0).options[1]!.id, 2))
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const store = useExamStore()
    await store.resume(attemptId)

    const initial = store.saveAnswer(0, question(0).options[0]!.id)
    const duplicate = store.saveAnswer(0, question(0).options[0]!.id)
    const changed = store.saveAnswer(0, question(0).options[1]!.id)
    expect(save).toHaveBeenCalledTimes(1)
    first.resolve(answerResponse(0, question(0).options[0]!.id, 1))
    await Promise.all([initial, duplicate, changed])

    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls.map((call) => call[2])).toEqual([
      { selectedOptionId: question(0).options[0]!.id, revision: 1 },
      { selectedOptionId: question(0).options[1]!.id, revision: 2 },
    ])
    expect(save.mock.calls[1]![3]).not.toBe(save.mock.calls[0]![3])
    expect(store.activeAttempt?.questions[0]).toMatchObject({
      selectedOptionId: question(0).options[1]!.id,
      revision: 2,
    })
  })

  it.each(lifecycleRuns)('locks when an accepted answer settles against an equal-revision multi-tab conflict (run %i)', async () => {
    const saving = deferred<ExamAnswerResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer').mockImplementationOnce(() => saving.promise)
    const submit = vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result())
    const store = useExamStore()
    await store.resume(attemptId)

    const pending = store.saveAnswer(0, question(0).options[0]!.id)
    localStorage.setItem(answerQueueKey(userA.id, attemptId), JSON.stringify({
      version: 1,
      entries: [{
        questionIndex: 0,
        selectedOptionId: question(0).options[1]!.id,
        revision: 1,
        idempotencyKey: uuid(9, 2),
        queuedAt: now,
      }],
    }))
    saving.resolve(answerResponse(0, question(0).options[0]!.id, 1))

    await expect(pending).rejects.toBeInstanceOf(ExamStorageConflict)
    expect(store.storageError).toBeInstanceOf(ExamStorageConflict)
    expect(store.locked).toBe(true)
    window.dispatchEvent(new Event('online'))
    await Promise.resolve()
    expect(submit).not.toHaveBeenCalled()
  })

  it('retains network/5xx answers, removes terminal 4xx, and resumes on stale revision', async () => {
    const resume = vi.spyOn(examApi, 'resume')
      .mockResolvedValueOnce(attempt())
      .mockResolvedValueOnce(attempt())
      .mockResolvedValueOnce(attempt({
        questions: attempt().questions.map((item) => item.index === 0
          ? { ...item, selectedOptionId: item.options[0]!.id, revision: 2 }
          : item),
      }))
    const save = vi.spyOn(examApi, 'saveAnswer')
      .mockRejectedValueOnce(new ExamApiError(503, 'REQUEST_FAILED', 'retry'))
      .mockRejectedValueOnce(new ExamApiError(400, 'VALIDATION_ERROR', 'bad'))
      .mockRejectedValueOnce(new ExamApiError(409, 'EXAM_ANSWER_STALE', 'stale'))
    const store = useExamStore()
    await store.resume(attemptId)

    await expect(store.saveAnswer(0, question(0).options[0]!.id)).rejects.toMatchObject({ status: 503 })
    expect(store.unsyncedCount).toBe(1)
    await expect(store.saveAnswer(1, question(1).options[0]!.id)).rejects.toMatchObject({ status: 400 })
    expect(store.unsyncedCount).toBe(1)
    await expect(store.saveAnswer(0, question(0).options[1]!.id)).rejects.toMatchObject({ code: 'EXAM_ANSWER_STALE' })

    expect(resume).toHaveBeenCalledTimes(3)
    expect(save).toHaveBeenCalledTimes(3)
    expect(store.activeAttempt?.questions[0].revision).toBeGreaterThanOrEqual(2)
  })

  it.each(lifecycleRuns)(
    'blocks interactions and retries canonical reconciliation after a direct terminal rejection (run %i)',
    async () => {
      const initialRefreshFailure = new ExamApiError(503, 'REQUEST_FAILED', 'secret-initial-refresh')
      const retryRefresh = deferred<ExamAttemptResponse>()
      const successfulRefresh = deferred<ExamAttemptResponse>()
      const resume = vi.spyOn(examApi, 'resume')
        .mockResolvedValueOnce(attempt())
        .mockRejectedValueOnce(initialRefreshFailure)
        .mockImplementationOnce(() => retryRefresh.promise)
        .mockImplementationOnce(() => successfulRefresh.promise)
      const save = vi.spyOn(examApi, 'saveAnswer')
        .mockRejectedValueOnce(new ExamApiError(400, 'VALIDATION_ERROR', 'bad'))
        .mockResolvedValueOnce(answerResponse(0, question(0).options[1]!.id, 1))
      const play = vi.spyOn(examApi, 'play').mockResolvedValueOnce(playResponse())
      const submit = vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result())
      const store = useExamStore()
      await store.resume(attemptId)

      await expect(store.saveAnswer(0, question(0).options[0]!.id)).rejects.toBe(initialRefreshFailure)

      expect(store.unsyncedCount).toBe(0)
      expect(store.answerRejection).toBeNull()
      expect(store.answerReconciliation).toMatchObject({
        questionIndex: 0,
        code: 'VALIDATION_ERROR',
      })
      expect(store.answerReconciliation?.message).toContain('Không thể đồng bộ')
      expect(store.answerReconciliation?.message).not.toContain('secret-initial-refresh')
      expect(() => store.saveAnswer(0, question(0).options[1]!.id)).toThrow(ExamInteractionConflict)
      expect(() => store.play(0)).toThrow(ExamInteractionConflict)
      expect(() => store.submit()).toThrow(ExamInteractionConflict)
      expect(save).toHaveBeenCalledTimes(1)
      expect(play).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()

      const firstRetry = store.retryAnswerReconciliation()
      const duplicateRetry = store.retryAnswerReconciliation()
      expect(resume).toHaveBeenCalledTimes(3)
      retryRefresh.reject(new ExamApiError(0, 'NETWORK_ERROR', 'secret-retry-refresh'))
      await expect(Promise.all([firstRetry, duplicateRetry])).rejects.toMatchObject({ status: 0 })

      expect(store.answerReconciliation).toMatchObject({ questionIndex: 0, code: 'VALIDATION_ERROR' })
      expect(store.answerReconciliation?.message).not.toContain('secret-retry-refresh')
      expect(() => store.submit()).toThrow(ExamInteractionConflict)
      expect(submit).not.toHaveBeenCalled()

      const recovered = store.retryAnswerReconciliation()
      successfulRefresh.resolve(attempt())
      await recovered

      expect(resume).toHaveBeenCalledTimes(4)
      expect(store.answerReconciliation).toBeNull()
      expect(store.answerRejection).toEqual({ questionIndex: 0, code: 'VALIDATION_ERROR' })
      expect(store.activeAttempt?.questions[0].selectedOptionId).toBeNull()
      await expect(store.submit()).resolves.toEqual(result())
      expect(submit).toHaveBeenCalledTimes(1)
    },
  )

  it.each(lifecycleRuns)(
    'requires canonical reconciliation after an online flush terminal rejection (run %i)',
    async () => {
      const recoveredAttempt = deferred<ExamAttemptResponse>()
      const resume = vi.spyOn(examApi, 'resume')
        .mockResolvedValueOnce(attempt())
        .mockRejectedValueOnce(new ExamApiError(503, 'REQUEST_FAILED', 'secret-flush-refresh'))
        .mockImplementationOnce(() => recoveredAttempt.promise)
      vi.spyOn(examApi, 'saveAnswer')
        .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
        .mockRejectedValueOnce(new ExamApiError(400, 'VALIDATION_ERROR', 'bad'))
      const store = useExamStore()
      await store.resume(attemptId)
      await expect(store.saveAnswer(0, question(0).options[0]!.id)).rejects.toMatchObject({ status: 0 })
      expect(store.unsyncedCount).toBe(1)

      window.dispatchEvent(new Event('online'))
      await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(store.unsyncedCount).toBe(0))

      expect(store.answerRejection).toBeNull()
      expect(store.answerReconciliation).toMatchObject({ questionIndex: 0, code: 'VALIDATION_ERROR' })
      expect(store.answerReconciliation?.message).not.toContain('secret-flush-refresh')
      const retry = store.retryAnswerReconciliation()
      const duplicate = store.retryAnswerReconciliation()
      expect(resume).toHaveBeenCalledTimes(3)
      recoveredAttempt.resolve(attempt())
      await Promise.all([retry, duplicate])

      expect(resume).toHaveBeenCalledTimes(3)
      expect(store.answerReconciliation).toBeNull()
      expect(store.answerRejection).toEqual({ questionIndex: 0, code: 'VALIDATION_ERROR' })
      expect(store.activeAttempt?.questions[0].selectedOptionId).toBeNull()
    },
  )

  it('publishes the current replacement-queue count after terminal reconciliation settles another answer', async () => {
    const canonical = attempt({
      questions: attempt().questions.map((item) => item.index === 1
        ? { ...item, selectedOptionId: item.options[0]!.id, revision: 1 }
        : item),
    })
    const resume = vi.spyOn(examApi, 'resume')
      .mockResolvedValueOnce(attempt())
      .mockResolvedValueOnce(canonical)
    vi.spyOn(examApi, 'saveAnswer')
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline-q0'))
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline-q1'))
      .mockRejectedValueOnce(new ExamApiError(400, 'VALIDATION_ERROR', 'rejected-q0'))
    const store = useExamStore()
    await store.resume(attemptId)
    await store.saveAnswer(0, question(0).options[0]!.id).catch(() => undefined)
    await store.saveAnswer(1, question(1).options[0]!.id).catch(() => undefined)
    expect(store.unsyncedCount).toBe(2)

    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(store.answerRejection).toMatchObject({ questionIndex: 0 }))

    expect(localStorage.getItem(answerQueueKey(userA.id, attemptId))).toBeNull()
    expect(store.activeAttempt?.questions[1]).toMatchObject({
      selectedOptionId: question(1).options[0]!.id,
      revision: 1,
    })
    expect(store.unsyncedCount).toBe(0)
  })

  it.each(reconciliationBoundaries)(
    'suppresses a late reconciliation retry after %s (run %i)',
    async (boundary) => {
      const retryResponse = deferred<ExamAttemptResponse>()
      vi.spyOn(examApi, 'resume')
        .mockResolvedValueOnce(attempt())
        .mockRejectedValueOnce(new ExamApiError(503, 'REQUEST_FAILED', 'refresh'))
        .mockImplementationOnce(() => retryResponse.promise)
      vi.spyOn(examApi, 'saveAnswer')
        .mockRejectedValueOnce(new ExamApiError(400, 'VALIDATION_ERROR', 'bad'))
      const store = useExamStore()
      await store.resume(attemptId)
      await store.saveAnswer(0, question(0).options[0]!.id).catch(() => undefined)
      const retry = store.retryAnswerReconciliation()

      if (boundary === 'reset') store.reset()
      else {
        const auth = useAuthStore()
        auth.user = boundary === 'logout' ? null : userB
        auth.accessToken = boundary === 'logout' ? null : `token-${userB.id}`
      }
      retryResponse.resolve(attempt())

      await expect(retry).rejects.toBeInstanceOf(ExamContextInvalidated)
      expect(store.activeAttempt).toBeNull()
      expect(store.answerReconciliation).toBeNull()
      expect(store.answerRejection).toBeNull()
    },
  )

  it.each(lifecycleRuns)('allows canonical expiry finalization while answer reconciliation is required (run %i)', async () => {
    vi.spyOn(examApi, 'resume')
      .mockResolvedValueOnce(attempt())
      .mockRejectedValueOnce(new ExamApiError(503, 'REQUEST_FAILED', 'refresh'))
    vi.spyOn(examApi, 'saveAnswer')
      .mockRejectedValueOnce(new ExamApiError(400, 'VALIDATION_ERROR', 'bad'))
    const submit = vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result('EXPIRED'))
    const store = useExamStore()
    await store.resume(attemptId)
    await store.saveAnswer(0, question(0).options[0]!.id).catch(() => undefined)
    expect(store.answerReconciliation).not.toBeNull()

    await expect(store.expire()).resolves.toEqual(result('EXPIRED'))

    expect(submit).toHaveBeenCalledTimes(1)
    expect(store.examResult?.status).toBe('EXPIRED')
    expect(store.answerReconciliation).toBeNull()
    expect(store.answerRejection).toBeNull()
    expect(store.locked).toBe(true)
  })

  it('reuses PLAY and SUBMIT keys after lost responses and rejects conflicting pending play payloads', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const play = vi.spyOn(examApi, 'play')
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockResolvedValueOnce(playResponse())
    const submit = vi.spyOn(examApi, 'submit')
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockResolvedValueOnce(result())
    const store = useExamStore()
    await store.resume(attemptId)
    await expect(store.play(0)).rejects.toMatchObject({ status: 0 })
    const playKey = play.mock.calls[0]![2]
    expect(() => store.play(1)).toThrow(ExamInteractionConflict)
    await store.play(0)
    expect(play.mock.calls[1]![2]).toBe(playKey)
    await expect(store.submit()).rejects.toMatchObject({ status: 0 })
    const submitKey = submit.mock.calls[0]![1]
    await expect(store.submit()).resolves.toEqual(result())
    expect(submit.mock.calls[1]![1]).toBe(submitKey)
    expect(store.examResult).toEqual(result())
  })

  it('reuses durable PLAY and SUBMIT keys after recreating Pinia stores', async () => {
    const play = vi.spyOn(examApi, 'play')
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockResolvedValueOnce(playResponse())
    const submit = vi.spyOn(examApi, 'submit')
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockResolvedValueOnce(result())
    vi.spyOn(examApi, 'resume').mockResolvedValue(attempt())
    let store = useExamStore()
    await store.resume(attemptId)
    await store.play(0).catch(() => undefined)
    const playKey = play.mock.calls[0]![2]

    login()
    store = useExamStore()
    await store.resume(attemptId)
    await store.play(0)
    expect(play.mock.calls[1]![2]).toBe(playKey)
    await store.submit().catch(() => undefined)
    const submitKey = submit.mock.calls[0]![1]

    login()
    store = useExamStore()
    await store.resume(attemptId)
    await store.submit()
    expect(submit.mock.calls[1]![1]).toBe(submitKey)
    expect(localStorage.getItem(operationStorageKey(userA.id, attemptId))).toBeNull()
  })

  it('coalesces concurrent identical PLAY and SUBMIT actions to one dispatch each', async () => {
    const playing = deferred<ExamPlayResponse>()
    const submitting = deferred<ExamResultResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const play = vi.spyOn(examApi, 'play').mockImplementationOnce(() => playing.promise)
    const submit = vi.spyOn(examApi, 'submit').mockImplementationOnce(() => submitting.promise)
    const store = useExamStore()
    await store.resume(attemptId)

    const firstPlay = store.play(0)
    const duplicatePlay = store.play(0)
    expect(play).toHaveBeenCalledTimes(1)
    playing.resolve(playResponse())
    await expect(Promise.all([firstPlay, duplicatePlay])).resolves.toEqual([playResponse(), playResponse()])
    const firstSubmit = store.submit()
    const duplicateSubmit = store.submit()
    await Promise.resolve()
    expect(submit).toHaveBeenCalledTimes(1)
    submitting.resolve(result())
    await expect(Promise.all([firstSubmit, duplicateSubmit])).resolves.toEqual([result(), result()])
  })

  it('blocks early submit while offline answers remain but expiry freezes writes and retries finalization', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer').mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
    const submit = vi.spyOn(examApi, 'submit')
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockResolvedValueOnce(result('EXPIRED'))
    const store = useExamStore()
    await store.resume(attemptId)
    await store.saveAnswer(0, question(0).options[0]!.id).catch(() => undefined)

    await expect(store.submit()).rejects.toBeInstanceOf(ExamOfflinePending)
    expect(submit).not.toHaveBeenCalled()
    await expect(store.expire()).rejects.toMatchObject({ status: 0 })
    expect(store.locked).toBe(true)
    expect(store.unsyncedCount).toBe(1)
    expect(() => store.saveAnswer(1, question(1).options[0]!.id)).toThrow(ExamInteractionConflict)
    expect(() => store.play(0)).toThrow(ExamInteractionConflict)
    await expect(store.retryFinalization()).resolves.toEqual(result('EXPIRED'))
    expect(submit.mock.calls[1]![1]).toBe(submit.mock.calls[0]![1])
    expect(store.resultUnsyncedCount).toBe(1)
    expect(localStorage.getItem(answerQueueKey(userA.id, attemptId))).toBeNull()
    expect(store.examResult).not.toHaveProperty('unsyncedCount')
  })

  it('does not dispatch a changed answer chained behind an in-flight save after expiry locks', async () => {
    const first = deferred<ExamAnswerResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const save = vi.spyOn(examApi, 'saveAnswer')
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(answerResponse(0, question(0).options[1]!.id, 2))
    vi.spyOn(examApi, 'submit').mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
    const store = useExamStore()
    await store.resume(attemptId)

    const initial = store.saveAnswer(0, question(0).options[0]!.id)
    const changed = store.saveAnswer(0, question(0).options[1]!.id).catch((cause) => cause)
    await store.expire().catch(() => undefined)
    first.resolve(answerResponse(0, question(0).options[0]!.id, 1))
    await Promise.allSettled([initial, changed])

    expect(save).toHaveBeenCalledTimes(1)
    expect(store.unsyncedCount).toBe(1)
    expect(localStorage.getItem(answerQueueKey(userA.id, attemptId))).not.toBeNull()
  })

  it('does not dispatch remaining entries of a sequential flush after expiry locks', async () => {
    localStorage.setItem(answerQueueKey(userA.id, attemptId), JSON.stringify({
      version: 1,
      entries: [
        {
          questionIndex: 0,
          selectedOptionId: question(0).options[0]!.id,
          revision: 1,
          idempotencyKey: uuid(9, 1),
          queuedAt: now,
        },
        {
          questionIndex: 1,
          selectedOptionId: question(1).options[0]!.id,
          revision: 1,
          idempotencyKey: uuid(9, 2),
          queuedAt: '2026-08-07T00:00:01.000Z',
        },
      ],
    }))
    const first = deferred<ExamAnswerResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const save = vi.spyOn(examApi, 'saveAnswer')
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(answerResponse(1, question(1).options[0]!.id, 1))
    vi.spyOn(examApi, 'submit').mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
    const store = useExamStore()
    await store.resume(attemptId)

    const flushing = store.flushQueue().catch((cause) => cause)
    await store.expire().catch(() => undefined)
    first.resolve(answerResponse(0, question(0).options[0]!.id, 1))
    await flushing

    expect(save).toHaveBeenCalledTimes(1)
    expect(store.unsyncedCount).toBe(1)
  })

  it('retries the stable expiry SUBMIT operation on a real online event', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const submit = vi.spyOn(examApi, 'submit')
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockResolvedValueOnce(result('EXPIRED'))
    const store = useExamStore()
    await store.resume(attemptId)
    await store.expire().catch(() => undefined)
    const stableKey = submit.mock.calls[0]![1]

    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(store.examResult).toEqual(result('EXPIRED')))

    expect(submit).toHaveBeenCalledTimes(2)
    expect(submit.mock.calls[1]![1]).toBe(stableKey)
  })

  it('waits for one in-flight answer before dispatching one normal submit', async () => {
    const saving = deferred<ExamAnswerResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    const save = vi.spyOn(examApi, 'saveAnswer').mockImplementationOnce(() => saving.promise)
    const submit = vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result())
    const store = useExamStore()
    await store.resume(attemptId)

    const answer = store.saveAnswer(0, question(0).options[0]!.id)
    const finalizing = store.submit()
    expect(submit).not.toHaveBeenCalled()
    saving.resolve(answerResponse(0, question(0).options[0]!.id, 1))

    await expect(Promise.all([answer, finalizing])).resolves.toEqual([undefined, result()])
    expect(save).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it.each(lifecycleRuns)('promotes a normal submit preflight when expiry locks (run %s)', async () => {
    const saving = deferred<ExamAnswerResponse>()
    const submitting = deferred<ExamResultResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer').mockImplementationOnce(() => saving.promise)
    const submit = vi.spyOn(examApi, 'submit').mockImplementationOnce(() => submitting.promise)
    const store = useExamStore()
    await store.resume(attemptId)

    const answer = store.saveAnswer(0, question(0).options[0]!.id)
    const normal = store.submit()
    expect(submit).not.toHaveBeenCalled()
    const expiring = store.expire()

    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    expect(store.locked).toBe(true)
    expect(store.unsyncedCount).toBe(1)
    expect(localStorage.getItem(answerQueueKey(userA.id, attemptId))).not.toBeNull()
    const stableKey = submit.mock.calls[0]![1]
    expect(localStorage.getItem(operationStorageKey(userA.id, attemptId))).toContain(stableKey)

    submitting.resolve(result('EXPIRED'))
    await expect(Promise.all([normal, expiring])).resolves.toEqual([result('EXPIRED'), result('EXPIRED')])
    expect(submit).toHaveBeenCalledTimes(1)
    expect(store.resultUnsyncedCount).toBe(1)

    saving.resolve(answerResponse(0, question(0).options[0]!.id, 1))
    await answer
  })

  it('returns the canonical result without submitting again when an in-flight answer finalizes first', async () => {
    const saving = deferred<ExamAnswerResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer').mockImplementationOnce(() => saving.promise)
    const submit = vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result())
    vi.spyOn(examApi, 'result').mockResolvedValueOnce(result('EXPIRED'))
    const store = useExamStore()
    await store.resume(attemptId)

    const answer = store.saveAnswer(0, question(0).options[0]!.id).catch((cause) => cause)
    const finalizing = store.submit()
    saving.reject(new ExamApiError(409, 'EXAM_FINISHED', 'finished'))

    await expect(answer).resolves.toMatchObject({ code: 'EXAM_FINISHED' })
    await expect(finalizing).resolves.toEqual(result('EXPIRED'))
    expect(submit).not.toHaveBeenCalled()
  })

  it('returns the canonical result when the pre-submit queue flush discovers finalization', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer')
      .mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockRejectedValueOnce(new ExamApiError(409, 'EXAM_FINISHED', 'finished'))
    const submit = vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result())
    vi.spyOn(examApi, 'result').mockResolvedValueOnce(result('EXPIRED'))
    const store = useExamStore()
    await store.resume(attemptId)
    await store.saveAnswer(0, question(0).options[0]!.id).catch(() => undefined)

    await expect(store.submit()).resolves.toEqual(result('EXPIRED'))
    expect(submit).not.toHaveBeenCalled()
  })

  it('keeps a concurrent SUBMIT key when a terminal PLAY response arrives first', async () => {
    const playing = deferred<ExamPlayResponse>()
    const submitting = deferred<ExamResultResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'play').mockImplementationOnce(() => playing.promise)
    const submit = vi.spyOn(examApi, 'submit')
      .mockImplementationOnce(() => submitting.promise)
      .mockResolvedValueOnce(result('EXPIRED'))
    const store = useExamStore()
    await store.resume(attemptId)

    const latePlay = store.play(0).catch((cause) => cause)
    const firstFinalization = store.expire().catch((cause) => cause)
    const submitKey = submit.mock.calls[0]![1]
    playing.reject(new ExamApiError(400, 'VALIDATION_ERROR', 'bad play'))
    await latePlay
    submitting.reject(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
    await firstFinalization

    await expect(store.retryFinalization()).resolves.toEqual(result('EXPIRED'))
    expect(submit.mock.calls[1]![1]).toBe(submitKey)
  })

  it('keeps only the newest same-generation server-time sample across inverted saves', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(now))
    try {
      const first = deferred<ExamAnswerResponse>()
      const second = deferred<ExamAnswerResponse>()
      vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
      vi.spyOn(examApi, 'saveAnswer')
        .mockImplementationOnce(() => first.promise)
        .mockImplementationOnce(() => second.promise)
      const store = useExamStore()
      await store.resume(attemptId)

      const older = store.saveAnswer(0, question(0).options[0]!.id)
      const newer = store.saveAnswer(1, question(1).options[0]!.id)
      vi.setSystemTime(Date.parse(now) + 100)
      second.resolve({ ...answerResponse(1, question(1).options[0]!.id, 1), serverNow: '2026-08-07T00:00:05.000Z' })
      await newer
      vi.setSystemTime(Date.parse(now) + 200)
      first.resolve({ ...answerResponse(0, question(0).options[0]!.id, 1), serverNow: '2026-08-07T00:00:01.000Z' })
      await older

      expect(store.timeSample).toMatchObject({ sequence: 3, serverNow: '2026-08-07T00:00:05.000Z' })
      expect(store.timeSample?.generation).toContain(`${userA.id}:${attemptId}:`)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(settlementRuns)(
    'accepts canonical result and suppresses late mutation publication when %s first (run %i)',
    async (order) => {
      const answer = deferred<ExamAnswerResponse>()
      const submit = deferred<ExamResultResponse>()
      vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
      vi.spyOn(examApi, 'saveAnswer').mockImplementationOnce(() => answer.promise)
      vi.spyOn(examApi, 'submit').mockImplementationOnce(() => submit.promise)
      const getResult = vi.spyOn(examApi, 'result').mockResolvedValue(result('EXPIRED'))
      const store = useExamStore()
      await store.resume(attemptId)
      const saving = store.saveAnswer(0, question(0).options[0]!.id).catch((cause) => cause)
      const finalizing = store.expire()

      if (order === 'answer-finalizes') {
        answer.reject(new ExamApiError(409, 'EXAM_FINISHED', 'finished'))
        await saving
        submit.resolve({ ...result('EXPIRED'), totalScore: 99 })
      } else {
        submit.resolve(result('EXPIRED'))
        await finalizing
        answer.reject(new ExamApiError(409, 'EXAM_FINISHED', 'finished'))
      }

      await Promise.allSettled([saving, finalizing])
      expect(store.examResult).toEqual(result('EXPIRED'))
      expect(store.locked).toBe(true)
      expect(getResult).toHaveBeenCalledTimes(order === 'answer-finalizes' ? 1 : 0)
    },
  )

  it('submits at expiry while a play is in flight and suppresses its late EXAM_FINISHED response', async () => {
    const playing = deferred<ExamPlayResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'play').mockImplementationOnce(() => playing.promise)
    const submit = vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result('EXPIRED'))
    const getResult = vi.spyOn(examApi, 'result').mockResolvedValueOnce(result('EXPIRED'))
    const store = useExamStore()
    await store.resume(attemptId)

    const latePlay = store.play(0).catch((cause) => cause)
    await expect(store.expire()).resolves.toEqual(result('EXPIRED'))
    playing.reject(new ExamApiError(409, 'EXAM_FINISHED', 'finished'))

    await expect(latePlay).resolves.toMatchObject({ code: 'EXAM_FINISHED' })
    expect(submit).toHaveBeenCalledTimes(1)
    expect(getResult).not.toHaveBeenCalled()
    expect(store.lastPlay).toBeNull()
    expect(store.examResult).toEqual(result('EXPIRED'))
  })

  it('suppresses successful answer and play publication after the result is accepted', async () => {
    const saving = deferred<ExamAnswerResponse>()
    const playing = deferred<ExamPlayResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'saveAnswer').mockImplementationOnce(() => saving.promise)
    vi.spyOn(examApi, 'play').mockImplementationOnce(() => playing.promise)
    vi.spyOn(examApi, 'submit').mockResolvedValueOnce(result('EXPIRED'))
    const store = useExamStore()
    await store.resume(attemptId)

    const answer = store.saveAnswer(0, question(0).options[0]!.id)
    const play = store.play(0)
    await store.expire()
    saving.resolve(answerResponse(0, question(0).options[0]!.id, 99))
    playing.resolve(playResponse())
    await Promise.all([answer, play])

    expect(store.activeAttempt?.questions[0]).toMatchObject({
      selectedOptionId: question(0).options[0]!.id,
      revision: 1,
      playCount: 0,
    })
    expect(store.lastPlay).toBeNull()
  })

  it('fetches the canonical result when an in-flight play records finalization first', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'play').mockRejectedValueOnce(new ExamApiError(409, 'EXAM_FINISHED', 'finished'))
    const getResult = vi.spyOn(examApi, 'result').mockResolvedValueOnce(result('EXPIRED'))
    const store = useExamStore()
    await store.resume(attemptId)

    await expect(store.play(0)).rejects.toMatchObject({ code: 'EXAM_FINISHED' })

    expect(getResult).toHaveBeenCalledTimes(1)
    expect(store.examResult).toEqual(result('EXPIRED'))
    expect(store.locked).toBe(true)
  })

  it.each(lifecycleRuns)('locks on a conflicting multi-tab pending-operation storage event (run %i)', async () => {
    vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
    vi.spyOn(examApi, 'play').mockRejectedValueOnce(new ExamApiError(0, 'NETWORK_ERROR', 'offline'))
    const submit = vi.spyOn(examApi, 'submit')
    const store = useExamStore()
    await store.resume(attemptId)
    await store.play(0).catch(() => undefined)
    const key = operationStorageKey(userA.id, attemptId)
    const persisted = JSON.parse(localStorage.getItem(key) ?? '{}') as { operations: Array<Record<string, unknown>> }
    localStorage.setItem(key, JSON.stringify({
      version: 1,
      operations: persisted.operations.map((operation) => ({ ...operation, idempotencyKey: uuid(9, 99) })),
    }))

    window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }))

    expect(store.locked).toBe(true)
    expect(store.storageError).toBeInstanceOf(ExamStorageConflict)
    window.dispatchEvent(new Event('online'))
    await Promise.resolve()
    expect(submit).not.toHaveBeenCalled()
  })

  it('does not dispatch a queued old-generation flush entry into a newly resumed attempt', async () => {
    localStorage.setItem(answerQueueKey(userA.id, attemptId), JSON.stringify({
      version: 1,
      entries: [0, 1].map((index) => ({
        questionIndex: index,
        selectedOptionId: question(index).options[0]!.id,
        revision: 1,
        idempotencyKey: uuid(9, index + 1),
        queuedAt: new Date(Date.parse(now) + index * 1_000).toISOString(),
      })),
    }))
    const first = deferred<ExamAnswerResponse>()
    vi.spyOn(examApi, 'resume').mockResolvedValue(attempt())
    const save = vi.spyOn(examApi, 'saveAnswer')
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(answerResponse(1, question(1).options[0]!.id, 1))
    const store = useExamStore()
    await store.resume(attemptId)
    const staleFlush = store.flushQueue().catch((cause) => cause)

    store.reset()
    await store.resume(attemptId)
    first.resolve(answerResponse(0, question(0).options[0]!.id, 1))
    await staleFlush

    expect(save).toHaveBeenCalledTimes(1)
  })

  it.each(['queue', 'operation'] as const)(
    'publishes safe sync-time %s corruption from a real storage event',
    async (kind) => {
      vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
      const store = useExamStore()
      await store.resume(attemptId)
      const key = kind === 'queue'
        ? answerQueueKey(userA.id, attemptId)
        : operationStorageKey(userA.id, attemptId)
      localStorage.setItem(key, '{secret-corruption')

      window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }))

      expect(store.storageError).toBeInstanceOf(ExamStorageError)
      expect(store.storageError?.message).not.toContain('secret-corruption')
      expect(store.locked).toBe(true)
      expect(localStorage.getItem(key)).toBeNull()
    },
  )

  it.each(['reset', 'logout', 'crossover', 'dispose'] as const)(
    'removes storage/online listeners on %s owner lifecycle cleanup',
    async (action) => {
      const remove = vi.spyOn(window, 'removeEventListener')
      vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
      const submit = vi.spyOn(examApi, 'submit')
      const store = useExamStore()
      await store.resume(attemptId)

      if (action === 'reset') store.reset()
      else if (action === 'logout') useAuthStore().user = null
      else if (action === 'crossover') useAuthStore().user = userB
      else store.$dispose()

      expect(remove).toHaveBeenCalledWith('storage', expect.any(Function))
      expect(remove).toHaveBeenCalledWith('online', expect.any(Function))
      window.dispatchEvent(new Event('online'))
      await Promise.resolve()
      expect(submit).not.toHaveBeenCalled()
    },
  )

  it.each(lateResponseRuns)(
    'suppresses a late %s response after route reset (run %i)',
    async (action) => {
      const store = useExamStore()
      const pending = deferred<ExamAttemptResponse | ExamAnswerResponse | ExamPlayResponse | ExamResultResponse>()
      let stale: Promise<unknown>
      let signal: AbortSignal | undefined
      if (action === 'resume') {
        vi.spyOn(examApi, 'resume').mockImplementationOnce((_attemptId, requestSignal) => {
          signal = requestSignal
          return pending.promise as Promise<ExamAttemptResponse>
        })
        stale = store.resume(attemptId)
      } else {
        vi.spyOn(examApi, 'resume').mockResolvedValueOnce(attempt())
        await store.resume(attemptId)
        if (action === 'save') {
          vi.spyOn(examApi, 'saveAnswer').mockImplementationOnce((_attemptId, _index, _body, _key, requestSignal) => {
            signal = requestSignal
            return pending.promise as Promise<ExamAnswerResponse>
          })
          stale = store.saveAnswer(0, question(0).options[0]!.id)
        } else if (action === 'play') {
          vi.spyOn(examApi, 'play').mockImplementationOnce((_attemptId, _index, _key, requestSignal) => {
            signal = requestSignal
            return pending.promise as Promise<ExamPlayResponse>
          })
          stale = store.play(0)
        } else {
          vi.spyOn(examApi, 'submit').mockImplementationOnce((_attemptId, _key, requestSignal) => {
            signal = requestSignal
            return pending.promise as Promise<ExamResultResponse>
          })
          stale = store.submit()
        }
      }
      const staleError = stale.catch((cause) => cause)
      await Promise.resolve()
      store.reset()
      expect(signal?.aborted).toBe(true)
      if (action === 'resume') pending.resolve(attempt())
      else if (action === 'save') pending.resolve(answerResponse(0, question(0).options[0]!.id, 1))
      else if (action === 'play') pending.resolve(playResponse())
      else pending.resolve(result())

      await expect(staleError).resolves.toBeInstanceOf(ExamContextInvalidated)
      expect(store.activeAttempt).toBeNull()
      expect(store.examResult).toBeNull()
      expect(store.lastPlay).toBeNull()
      expect(store.timeSample).toBeNull()
    },
  )

  it.each(lifecycleRuns)(
    'aborts and suppresses a late prior-user start across logout/crossover/reset (run %i)',
    async (run) => {
      const pending = deferred<ExamAttemptResponse>()
      const start = vi.spyOn(examApi, 'start').mockImplementationOnce((_input, _key, signal) => {
        expect(signal).toBeInstanceOf(AbortSignal)
        return pending.promise
      })
      const auth = useAuthStore()
      const store = useExamStore()
      const stale = store.start({ hskLevel: 'HSK1', questionCount: 10 }).catch((cause) => cause)

      if (run % 3 === 0) {
        auth.user = null
        auth.accessToken = null
      } else if (run % 3 === 1) {
        auth.user = userB
        auth.accessToken = 'token-b'
      } else {
        store.reset()
      }
      expect(start.mock.calls[0]![2]?.aborted).toBe(true)
      pending.resolve(attempt())

      await expect(stale).resolves.toBeInstanceOf(ExamContextInvalidated)
      expect(store.activeAttempt).toBeNull()
      expect(store.examResult).toBeNull()
      expect(JSON.stringify(store.$state)).not.toContain('token-')
    },
  )
})
