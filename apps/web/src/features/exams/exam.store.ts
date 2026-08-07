import type {
  ExamAttemptResponse,
  ExamPlayResponse,
  ExamResultResponse,
  StartExamInput,
} from '@hanzi/shared'
import { defineStore } from 'pinia'
import { onScopeDispose, ref, watch } from 'vue'
import { useAuthStore } from '../auth/auth.store'
import { ExamApiError, examApi } from './exam.api'
import {
  ExamStorageConflict,
  ExamStorageError,
  createExamOperationStore,
  createExamQueue,
  operationStorageKey,
  type ExamPendingOperation,
  type ExamQueuedAnswer,
} from './exam-queue'

export class ExamContextInvalidated extends Error {
  readonly code = 'EXAM_CONTEXT_INVALIDATED'
  constructor(readonly cause?: unknown) { super('EXAM_CONTEXT_INVALIDATED') }
}

export class ExamInteractionConflict extends Error {
  readonly code = 'EXAM_INTERACTION_CONFLICT'
  constructor() { super('EXAM_INTERACTION_CONFLICT') }
}

export class ExamOfflinePending extends Error {
  readonly code = 'EXAM_OFFLINE_PENDING'
  constructor(readonly cause?: unknown) { super('EXAM_OFFLINE_PENDING') }
}

type Context = {
  generation: number
  userId: string
  attemptId: string
}

type UserContext = Omit<Context, 'attemptId'>
type Queue = ReturnType<typeof createExamQueue>
type Operations = ReturnType<typeof createExamOperationStore>
type RequestTiming = { sequence: number; requestStartedAt: number }
type SubmitPending = {
  finalizing: boolean
  dispatched: boolean
  promoted: Promise<void>
  promote: () => void
  request: Promise<ExamResultResponse>
}

export type ExamTimeSample = {
  generation: string
  sequence: number
  requestStartedAt: number
  responseReceivedAt: number
  serverNow: string
}

export type ExamAnswerReconciliation = {
  questionIndex: number
  code: string
  message: string
}

const ANSWER_RECONCILIATION_MESSAGE = 'Không thể đồng bộ trạng thái chính xác của lựa chọn. Bài luyện tạm khóa để tránh lưu hoặc nộp sai; hãy thử đồng bộ lại.'

function requestIdentity(input: StartExamInput): string {
  return JSON.stringify({ hskLevel: input.hskLevel, questionCount: input.questionCount })
}

function isTerminal(error: unknown): error is ExamApiError {
  return error instanceof ExamApiError
    && error.status >= 400
    && error.status < 500
    && error.code !== 'EXAM_ANSWER_STALE'
    && error.code !== 'EXAM_FINISHED'
}

export const useExamStore = defineStore('exam', () => {
  const auth = useAuthStore()
  const activeAttempt = ref<ExamAttemptResponse | null>(null)
  const examResult = ref<ExamResultResponse | null>(null)
  const lastPlay = ref<{ questionIndex: number; response: ExamPlayResponse } | null>(null)
  const storageError = ref<ExamStorageError | ExamStorageConflict | null>(null)
  const answerRejection = ref<{ questionIndex: number; code: string } | null>(null)
  const answerReconciliation = ref<ExamAnswerReconciliation | null>(null)
  const locked = ref(false)
  const unsyncedCount = ref(0)
  const resultUnsyncedCount = ref(0)
  const timeSample = ref<ExamTimeSample | null>(null)
  const ownerId = ref(auth.user?.id ?? null)

  let generation = 0
  let controller = new AbortController()
  let queue: Queue | null = null
  let operations: Operations | null = null
  let startOperations: Operations | null = null
  let frozenUnsyncedCount: number | null = null
  let startPending: { identity: string; request: Promise<ExamAttemptResponse> } | null = null
  let playPending: { identity: string; request: Promise<ExamPlayResponse> } | null = null
  let submitPending: SubmitPending | null = null
  let flushPending: Promise<{ sent: number; remaining: number }> | null = null
  let reconciliationPending: Promise<void> | null = null
  let requestSequence = 0
  let acceptedSampleSequence = -1
  let lifecycleInstalled = false
  const answerPending = new Map<number, { key: string; request: Promise<void> }>()

  const onStorage = (event: StorageEvent): void => { handleStorageEvent(event) }
  const onOnline = (): void => {
    if (!activeAttempt.value || examResult.value) return
    try {
      let request: Promise<unknown> | null = null
      if (locked.value && frozenUnsyncedCount !== null) request = retryFinalization()
      else if (!locked.value && unsyncedCount.value > 0) request = flushQueue()
      void request?.catch(() => undefined)
    } catch {
      // The current generation was invalidated between event delivery and dispatch.
    }
  }

  function installLifecycle(): void {
    if (lifecycleInstalled) return
    window.addEventListener('storage', onStorage)
    window.addEventListener('online', onOnline)
    lifecycleInstalled = true
  }

  function removeLifecycle(): void {
    if (!lifecycleInstalled) return
    window.removeEventListener('storage', onStorage)
    window.removeEventListener('online', onOnline)
    lifecycleInstalled = false
  }

  function clearMemory(): void {
    activeAttempt.value = null
    examResult.value = null
    lastPlay.value = null
    storageError.value = null
    answerRejection.value = null
    answerReconciliation.value = null
    locked.value = false
    unsyncedCount.value = 0
    resultUnsyncedCount.value = 0
    timeSample.value = null
    queue = null
    operations = null
    startOperations = null
    frozenUnsyncedCount = null
    startPending = null
    playPending = null
    submitPending = null
    flushPending = null
    reconciliationPending = null
    requestSequence = 0
    acceptedSampleSequence = -1
    answerPending.clear()
  }

  function invalidate(): void {
    const reason = new ExamContextInvalidated()
    removeLifecycle()
    controller.abort(reason)
    controller = new AbortController()
    generation += 1
    clearMemory()
  }

  function reset(): void {
    invalidate()
    ownerId.value = auth.user?.id ?? null
  }

  watch(() => auth.user?.id ?? null, (userId) => {
    if (userId === ownerId.value) return
    invalidate()
    ownerId.value = userId
  }, { flush: 'sync' })

  function captureUser(): UserContext {
    const userId = auth.user?.id
    if (!userId || userId !== ownerId.value) throw new ExamContextInvalidated()
    return { generation, userId }
  }

  function captureAttempt(): Context {
    const user = captureUser()
    const attemptId = activeAttempt.value?.attemptId
    if (!attemptId) throw new ExamContextInvalidated()
    return { ...user, attemptId }
  }

  function current(context: UserContext): boolean {
    return context.generation === generation
      && context.userId === ownerId.value
      && context.userId === auth.user?.id
  }

  function currentAttempt(context: Context): boolean {
    return current(context) && activeAttempt.value?.attemptId === context.attemptId
  }

  function assertUser(context: UserContext, cause?: unknown): void {
    if (!current(context)) throw new ExamContextInvalidated(cause)
  }

  function assertAttempt(context: Context, cause?: unknown): void {
    if (!currentAttempt(context)) throw new ExamContextInvalidated(cause)
  }

  function beginTiming(): RequestTiming {
    return { sequence: ++requestSequence, requestStartedAt: Date.now() }
  }

  function acceptTiming(
    context: UserContext,
    attemptId: string,
    serverNow: string,
    timing: RequestTiming,
  ): void {
    if (!current(context) || timing.sequence <= acceptedSampleSequence) return
    acceptedSampleSequence = timing.sequence
    timeSample.value = {
      generation: `${context.userId}:${attemptId}:${context.generation}`,
      sequence: timing.sequence,
      requestStartedAt: timing.requestStartedAt,
      responseReceivedAt: Date.now(),
      serverNow,
    }
  }

  function replaceQuestion(
    questionIndex: number,
    update: (question: ExamAttemptResponse['questions'][number]) => ExamAttemptResponse['questions'][number],
  ): void {
    const attempt = activeAttempt.value
    if (!attempt) return
    activeAttempt.value = {
      ...attempt,
      questions: attempt.questions.map((question) => (
        question.index === questionIndex ? update(question) : question
      )),
    }
  }

  function installAttempt(response: ExamAttemptResponse, userId: string): void {
    const nextQueue = createExamQueue({ userId, attemptId: response.attemptId })
    const nextOperations = createExamOperationStore({ userId, scope: response.attemptId })
    storageError.value = nextQueue.quarantineError ?? nextOperations.quarantineError
    if (nextOperations.operations.some((operation) => (
      operation.kind === 'START'
      || (operation.kind === 'PLAY' && !response.questions.some((question) => question.index === operation.questionIndex))
    ))) {
      nextOperations.clear()
      storageError.value = new ExamStorageError()
    }
    for (const entry of nextQueue.entries) {
      const question = response.questions.find((candidate) => candidate.index === entry.questionIndex)
      if (!question || !question.options.some((option) => option.id === entry.selectedOptionId)) {
        nextQueue.clear()
        storageError.value = new ExamStorageError()
        break
      }
    }
    try {
      nextQueue.mergeServer(response.questions.map((question) => ({
        index: question.index,
        selectedOptionId: question.selectedOptionId,
        revision: question.revision,
      })))
    } catch (cause) {
      storageError.value = cause instanceof ExamStorageConflict ? cause : new ExamStorageError()
      locked.value = true
      throw cause
    }
    const queued = new Map(nextQueue.entries.map((entry) => [entry.questionIndex, entry]))
    activeAttempt.value = {
      ...response,
      questions: response.questions.map((question) => {
        const local = queued.get(question.index)
        return local ? {
          ...question,
          selectedOptionId: local.selectedOptionId,
          revision: local.revision,
        } : question
      }),
    }
    queue = nextQueue
    operations = nextOperations
    unsyncedCount.value = nextQueue.entries.length
    locked.value = response.effectiveStatus !== 'IN_PROGRESS' || response.finalizationRequired
    frozenUnsyncedCount = locked.value ? unsyncedCount.value : null
  }

  function beginUserContext(userId: string): UserContext {
    invalidate()
    ownerId.value = userId
    return { generation, userId }
  }

  function operationConflict(cause: unknown): never {
    if (cause instanceof ExamStorageConflict) throw new ExamInteractionConflict()
    throw cause
  }

  function start(input: StartExamInput): Promise<ExamAttemptResponse> {
    const identity = requestIdentity(input)
    if (startPending) {
      if (startPending.identity === identity) return startPending.request
      throw new ExamInteractionConflict()
    }
    const userId = auth.user?.id
    if (!userId || userId !== ownerId.value) throw new ExamContextInvalidated()
    const context = beginUserContext(userId)
    installLifecycle()
    const activeStartOperations = createExamOperationStore({ userId, scope: 'new' })
    startOperations = activeStartOperations
    storageError.value = activeStartOperations.quarantineError
    let operation: ExamPendingOperation
    try {
      operation = activeStartOperations.ensure({ kind: 'START', body: input })
    } catch (cause) {
      return operationConflict(cause)
    }
    const timing = beginTiming()
    const request = examApi.start(input, operation.idempotencyKey, controller.signal).then((response) => {
      assertUser(context)
      activeStartOperations.accept(operation)
      if (startOperations === activeStartOperations) startOperations = null
      installAttempt(response, userId)
      acceptTiming(context, response.attemptId, response.serverNow, timing)
      return response
    }).catch((cause) => {
      assertUser(context, cause)
      if (isTerminal(cause)) {
        activeStartOperations.accept(operation)
        if (startOperations === activeStartOperations) startOperations = null
        removeLifecycle()
      }
      throw cause
    }).finally(() => {
      if (startPending?.request === request) startPending = null
    })
    startPending = { identity, request }
    return request
  }

  function resume(attemptId: string): Promise<ExamAttemptResponse> {
    const userId = auth.user?.id
    if (!userId || userId !== ownerId.value) throw new ExamContextInvalidated()
    const context = beginUserContext(userId)
    installLifecycle()
    const timing = beginTiming()
    return examApi.resume(attemptId, controller.signal).then((response) => {
      assertUser(context)
      installAttempt(response, userId)
      acceptTiming(context, response.attemptId, response.serverNow, timing)
      return activeAttempt.value ?? response
    }).catch((cause) => {
      assertUser(context, cause)
      throw cause
    })
  }

  async function refreshAttempt(context: Context): Promise<void> {
    const timing = beginTiming()
    const response = await examApi.resume(context.attemptId, controller.signal)
    assertAttempt(context)
    if (examResult.value) return
    const frozenBeforeInstall = frozenUnsyncedCount
    installAttempt(response, context.userId)
    if (frozenBeforeInstall !== null) {
      locked.value = true
      frozenUnsyncedCount = frozenBeforeInstall
      unsyncedCount.value = frozenBeforeInstall
    }
    acceptTiming(context, response.attemptId, response.serverNow, timing)
  }

  function acceptResult(context: Context, response: ExamResultResponse): ExamResultResponse {
    assertAttempt(context)
    if (examResult.value) return examResult.value
    const remaining = frozenUnsyncedCount ?? queue?.entries.length ?? 0
    resultUnsyncedCount.value = remaining
    queue?.clear()
    operations?.clear()
    unsyncedCount.value = 0
    examResult.value = response
    answerReconciliation.value = null
    answerRejection.value = null
    locked.value = true
    return response
  }

  async function loadCanonicalResult(context: Context): Promise<ExamResultResponse> {
    if (examResult.value) return examResult.value
    const timing = beginTiming()
    const response = await examApi.result(context.attemptId, controller.signal)
    assertAttempt(context)
    acceptTiming(context, response.attemptId, response.serverNow, timing)
    return acceptResult(context, response)
  }

  function loadResult(): Promise<ExamResultResponse> {
    if (examResult.value) return Promise.resolve(examResult.value)
    return loadCanonicalResult(captureAttempt())
  }

  async function dispatchAnswer(context: Context, queued: ExamQueuedAnswer): Promise<void> {
    const activeQueue = queue
    if (!activeQueue) throw new ExamContextInvalidated()
    assertAttempt(context)
    if (locked.value || answerReconciliation.value) throw new ExamInteractionConflict()
    const timing = beginTiming()
    const response = await examApi.saveAnswer(
      context.attemptId,
      queued.questionIndex,
      { selectedOptionId: queued.selectedOptionId, revision: queued.revision },
      queued.idempotencyKey,
      controller.signal,
    )
    assertAttempt(context)
    acceptTiming(context, response.attemptId, response.serverNow, timing)
    const local = activeQueue.entries.find((candidate) => candidate.questionIndex === queued.questionIndex)
    if (!locked.value && !examResult.value && (!local || local.revision <= response.revision)) {
      replaceQuestion(response.questionIndex, (question) => ({
        ...question,
        selectedOptionId: response.selectedOptionId,
        revision: response.revision,
      }))
    }
  }

  async function recoverAnswerFailure(context: Context, cause: unknown): Promise<void> {
    assertAttempt(context, cause)
    if (cause instanceof ExamStorageConflict) {
      storageError.value = cause
      locked.value = true
    } else if (cause instanceof ExamApiError && cause.code === 'EXAM_ANSWER_STALE') {
      try { await refreshAttempt(context) } catch (refreshCause) {
        if (refreshCause instanceof ExamStorageConflict) {
          storageError.value = refreshCause
          locked.value = true
        }
        else throw refreshCause
      }
    } else if (cause instanceof ExamApiError && cause.code === 'EXAM_FINISHED') {
      await loadCanonicalResult(context)
    }
  }

  function reconcileRejectedAnswer(
    context: Context,
    rejection: Pick<ExamAnswerReconciliation, 'questionIndex' | 'code'>,
  ): Promise<void> {
    if (reconciliationPending) return reconciliationPending
    answerReconciliation.value = { ...rejection, message: ANSWER_RECONCILIATION_MESSAGE }
    const request = refreshAttempt(context).then(() => {
      assertAttempt(context)
      if (examResult.value) {
        answerReconciliation.value = null
        return
      }
      answerRejection.value = { questionIndex: rejection.questionIndex, code: rejection.code }
      answerReconciliation.value = null
    }).catch((cause) => {
      assertAttempt(context, cause)
      answerReconciliation.value = { ...rejection, message: ANSWER_RECONCILIATION_MESSAGE }
      throw cause
    }).finally(() => {
      if (reconciliationPending === request) reconciliationPending = null
    })
    reconciliationPending = request
    return request
  }

  function retryAnswerReconciliation(): Promise<void> {
    if (reconciliationPending) return reconciliationPending
    const rejection = answerReconciliation.value
    if (!rejection) throw new ExamInteractionConflict()
    return reconcileRejectedAnswer(captureAttempt(), rejection)
  }

  async function sendAnswer(context: Context, entry: ExamQueuedAnswer): Promise<void> {
    const activeQueue = queue
    if (!activeQueue) throw new ExamContextInvalidated()
    try {
      await activeQueue.flushQuestion(entry.questionIndex, (queued) => dispatchAnswer(context, queued))
    } catch (cause) {
      if (isTerminal(cause)) {
        await reconcileRejectedAnswer(context, { questionIndex: entry.questionIndex, code: cause.code })
      } else await recoverAnswerFailure(context, cause)
      throw cause
    } finally {
      if (currentAttempt(context)) unsyncedCount.value = queue?.entries.length ?? 0
    }
  }

  function saveAnswer(questionIndex: number, selectedOptionId: string): Promise<void> {
    if (locked.value || answerReconciliation.value) throw new ExamInteractionConflict()
    const context = captureAttempt()
    const question = activeAttempt.value?.questions.find((candidate) => candidate.index === questionIndex)
    if (!question || !question.options.some((option) => option.id === selectedOptionId) || !queue) {
      throw new ExamInteractionConflict()
    }
    if (answerRejection.value?.questionIndex === questionIndex) answerRejection.value = null
    const entry = queue.select(questionIndex, selectedOptionId, question.revision)
    unsyncedCount.value = queue.entries.length
    replaceQuestion(questionIndex, (current) => ({
      ...current,
      selectedOptionId: entry.selectedOptionId,
      revision: entry.revision,
    }))
    const pending = answerPending.get(questionIndex)
    if (pending?.key === entry.idempotencyKey) return pending.request
    const launch = (): Promise<void> => {
      assertAttempt(context)
      const latest = queue?.entries.find((candidate) => candidate.questionIndex === questionIndex)
      if (!latest || latest.idempotencyKey !== entry.idempotencyKey) return Promise.resolve()
      return sendAnswer(context, latest)
    }
    const request = (pending
      ? pending.request.catch(() => undefined).then(launch)
      : launch()
    ).finally(() => {
      if (answerPending.get(questionIndex)?.request === request) answerPending.delete(questionIndex)
    })
    answerPending.set(questionIndex, { key: entry.idempotencyKey, request })
    return request
  }

  function flushQueue(): Promise<{ sent: number; remaining: number }> {
    if (locked.value || answerReconciliation.value) throw new ExamInteractionConflict()
    if (flushPending) return flushPending
    const context = captureAttempt()
    const activeQueue = queue
    if (!activeQueue) throw new ExamContextInvalidated()
    let rejectedQuestionIndex: number | null = null
    const request = activeQueue.flush((entry) => dispatchAnswer(context, entry).catch((cause) => {
      if (isTerminal(cause)) rejectedQuestionIndex = entry.questionIndex
      throw cause
    })).then((summary) => {
      assertAttempt(context)
      unsyncedCount.value = activeQueue.entries.length
      return summary
    }).catch(async (cause) => {
      assertAttempt(context, cause)
      try {
        if (isTerminal(cause) && rejectedQuestionIndex !== null) {
          await reconcileRejectedAnswer(context, { questionIndex: rejectedQuestionIndex, code: cause.code })
        } else await recoverAnswerFailure(context, cause)
      } finally {
        if (currentAttempt(context)) unsyncedCount.value = activeQueue.entries.length
      }
      throw cause
    }).finally(() => {
      if (flushPending === request) flushPending = null
    })
    flushPending = request
    return request
  }

  function play(questionIndex: number): Promise<ExamPlayResponse> {
    if (locked.value || answerReconciliation.value) throw new ExamInteractionConflict()
    const context = captureAttempt()
    const identity = `PLAY:${questionIndex}`
    if (playPending) {
      if (playPending.identity === identity) return playPending.request
      throw new ExamInteractionConflict()
    }
    if (!activeAttempt.value?.questions.some((question) => question.index === questionIndex) || !operations) {
      throw new ExamInteractionConflict()
    }
    let operation: ExamPendingOperation
    try { operation = operations.ensure({ kind: 'PLAY', questionIndex }) } catch (cause) { return operationConflict(cause) }
    const timing = beginTiming()
    const request = examApi.play(
      context.attemptId,
      questionIndex,
      operation.idempotencyKey,
      controller.signal,
    ).then((response) => {
      assertAttempt(context)
      acceptTiming(context, context.attemptId, response.serverNow, timing)
      operations?.accept(operation)
      if (!locked.value && !examResult.value) {
        lastPlay.value = { questionIndex, response }
        replaceQuestion(questionIndex, (question) => ({ ...question, playCount: response.playCount }))
      }
      return response
    }).catch(async (cause) => {
      assertAttempt(context, cause)
      if (cause instanceof ExamApiError && cause.code === 'EXAM_FINISHED') await loadCanonicalResult(context)
      else if (isTerminal(cause)) operations?.accept(operation)
      throw cause
    }).finally(() => {
      if (playPending?.request === request) playPending = null
    })
    playPending = { identity, request }
    return request
  }

  function submitInternal(finalizing: boolean): Promise<ExamResultResponse> {
    if (!finalizing && answerReconciliation.value) throw new ExamInteractionConflict()
    if (submitPending) {
      if (finalizing && !submitPending.finalizing && !submitPending.dispatched) {
        submitPending.finalizing = true
        submitPending.promote()
      }
      return submitPending.request
    }
    const context = captureAttempt()
    let promote!: () => void
    const promoted = new Promise<void>((resolve) => { promote = resolve })
    const pending = {
      finalizing,
      dispatched: false,
      promoted,
      promote,
    } as SubmitPending
    const request = (async (): Promise<ExamResultResponse> => {
      if (!pending.finalizing && answerPending.size > 0) {
        const answersSettled = Promise.allSettled([...answerPending.values()].map(({ request }) => request))
        await Promise.race([answersSettled, pending.promoted])
        assertAttempt(context)
        if (examResult.value) return examResult.value
      }
      if (!pending.finalizing && (queue?.entries.length ?? 0) > 0) {
        const flush = flushQueue()
        const flushOutcome = await Promise.race([
          flush.then(
            () => ({ state: 'settled' as const }),
            (cause: unknown) => ({ state: 'failed' as const, cause }),
          ),
          pending.promoted.then(() => ({ state: 'promoted' as const })),
        ])
        assertAttempt(context)
        if (examResult.value) return examResult.value
        if (!pending.finalizing && flushOutcome.state === 'failed') {
          const { cause } = flushOutcome
          if ((queue?.entries.length ?? 0) > 0) throw new ExamOfflinePending(cause)
          throw cause
        }
      }
      if (!pending.finalizing && (queue?.entries.length ?? 0) > 0) throw new ExamOfflinePending()
      if (!pending.finalizing && answerReconciliation.value) throw new ExamInteractionConflict()
      if (!operations) throw new ExamContextInvalidated()
      let operation: ExamPendingOperation
      try { operation = operations.ensure({ kind: 'SUBMIT' }) } catch (cause) { return operationConflict(cause) }
      try {
        const timing = beginTiming()
        pending.dispatched = true
        const response = await examApi.submit(context.attemptId, operation.idempotencyKey, controller.signal)
        assertAttempt(context)
        acceptTiming(context, response.attemptId, response.serverNow, timing)
        operations?.accept(operation)
        return acceptResult(context, response)
      } catch (cause) {
        assertAttempt(context, cause)
        if (cause instanceof ExamApiError && cause.code === 'EXAM_FINISHED') return loadCanonicalResult(context)
        if (isTerminal(cause)) operations?.accept(operation)
        throw cause
      }
    })().finally(() => {
      if (submitPending === pending) submitPending = null
    })
    pending.request = request
    submitPending = pending
    return request
  }

  function submit(): Promise<ExamResultResponse> {
    if (examResult.value) return Promise.resolve(examResult.value)
    return submitInternal(false)
  }

  function expire(): Promise<ExamResultResponse> {
    captureAttempt()
    if (examResult.value) return Promise.resolve(examResult.value)
    if (!locked.value) {
      locked.value = true
      frozenUnsyncedCount = queue?.entries.length ?? 0
      unsyncedCount.value = frozenUnsyncedCount
    }
    return submitInternal(true)
  }

  function retryFinalization(): Promise<ExamResultResponse> {
    if (!locked.value || frozenUnsyncedCount === null) throw new ExamInteractionConflict()
    if (examResult.value) return Promise.resolve(examResult.value)
    return submitInternal(true)
  }

  function handleStorageEvent(event: StorageEvent): void {
    const userId = ownerId.value
    if (userId && event.key === operationStorageKey(userId, 'new') && startOperations) {
      try { startOperations.syncFromStorage() } catch (cause) {
        const error = cause instanceof ExamStorageConflict ? cause : new ExamStorageError()
        controller.abort(error)
        controller = new AbortController()
        generation += 1
        startPending = null
        startOperations = null
        storageError.value = error
      }
      return
    }
    const attempt = activeAttempt.value
    if (!attempt || !queue) return
    if (event.key === operationStorageKey(ownerId.value ?? '', attempt.attemptId)) {
      try { operations?.syncFromStorage() } catch (cause) {
        storageError.value = cause instanceof ExamStorageConflict ? cause : new ExamStorageError()
        locked.value = true
      }
      return
    }
    try {
      const entries = queue.handleStorageEvent(event, attempt.questions.map((question) => ({
        index: question.index,
        selectedOptionId: question.selectedOptionId,
        revision: question.revision,
      })))
      for (const entry of entries) {
        replaceQuestion(entry.questionIndex, (question) => ({
          ...question,
          selectedOptionId: entry.selectedOptionId,
          revision: entry.revision,
        }))
      }
      unsyncedCount.value = entries.length
    } catch (cause) {
      storageError.value = cause instanceof ExamStorageConflict ? cause : new ExamStorageError()
      locked.value = true
    }
  }

  onScopeDispose(() => {
    removeLifecycle()
    controller.abort(new ExamContextInvalidated())
    generation += 1
  })

  return {
    activeAttempt,
    examResult,
    lastPlay,
    storageError,
    answerRejection,
    answerReconciliation,
    locked,
    unsyncedCount,
    resultUnsyncedCount,
    timeSample,
    start,
    resume,
    saveAnswer,
    flushQueue,
    play,
    submit,
    expire,
    retryFinalization,
    retryAnswerReconciliation,
    loadResult,
    handleStorageEvent,
    reset,
  }
})
