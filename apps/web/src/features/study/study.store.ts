import type {
  AnswerDeckQuizInput,
  CreateDeckQuizInput,
  CreateDeckQuizResult,
  DueReviewItem,
  DueReviewQuery,
  DueReviewResponse,
  QuizAnswerResult,
  RateCardInput,
  RateCardResult,
  RecordFlashcardAttemptInput,
  RecordWritingAttemptInput,
  StartStudySessionInput,
  StudyAttemptResult,
  StudySessionDto,
} from '@hanzi/shared'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { useAuthStore } from '../auth/auth.store'
import { writingApi } from '../writing/writing.api'
import { studyApi, type AcceptedSessionCleanup } from './study.api'

export class StudyContextInvalidated extends Error {
  readonly code = 'STUDY_CONTEXT_INVALIDATED'
  constructor(readonly cause?: unknown) { super('STUDY_CONTEXT_INVALIDATED') }
}

export class StudyInteractionConflict extends Error {
  readonly code = 'STUDY_INTERACTION_CONFLICT'
  constructor() { super('STUDY_INTERACTION_CONFLICT') }
}

export class StudyStoreError extends Error {
  constructor(readonly code: string, message = code) { super(message) }
}

type ActiveContext = {
  generation: number
  sessionId: string
  userId: string
}

type UserContext = {
  generation: number
  userId: string
}

type InteractionKind = 'flashcard' | 'rate' | 'quiz-answer' | 'writing'

function quizRequestIdentity(input: CreateDeckQuizInput): string {
  return JSON.stringify({
    deckId: input.deckId,
    sessionId: input.sessionId,
    questionCount: input.questionCount,
  })
}

export const useStudyStore = defineStore('study', () => {
  const auth = useAuthStore()
  const activeSession = ref<StudySessionDto | null>(null)
  const completedItems = ref(0)
  const dueItems = ref<DueReviewItem[]>([])
  const dueServerNow = ref<string | null>(null)
  const quizQuestions = ref<CreateDeckQuizResult['questions']>([])
  const lastQuizAnswer = ref<QuizAnswerResult | null>(null)
  const ownerId = ref(auth.user?.id ?? null)

  let contextGeneration = 0
  let dueRequestGeneration = 0
  let quizRequestGeneration = 0
  let issuanceIdempotencyKey: string | null = null
  let issuanceRequestIdentity: string | null = null
  let completionPending: Promise<StudySessionDto> | null = null
  let completionResult: StudySessionDto | null = null
  let unloadCompletionSent = false
  let activeSessionCleanup: AcceptedSessionCleanup | null = null
  const interactionKeys = new Map<string, string>()
  const interactionPending = new Map<string, { payloadIdentity: string; request: Promise<unknown> }>()

  function clearMemoryState(): void {
    activeSessionCleanup?.release()
    activeSessionCleanup = null
    activeSession.value = null
    completedItems.value = 0
    dueItems.value = []
    dueServerNow.value = null
    quizQuestions.value = []
    lastQuizAnswer.value = null
    issuanceIdempotencyKey = null
    issuanceRequestIdentity = null
    completionPending = null
    completionResult = null
    unloadCompletionSent = false
    interactionKeys.clear()
    interactionPending.clear()
    dueRequestGeneration += 1
    quizRequestGeneration += 1
  }

  function reset(): void {
    cleanupActiveSession()
    contextGeneration += 1
    clearMemoryState()
    ownerId.value = auth.user?.id ?? null
  }

  watch(() => auth.user?.id ?? null, (userId) => {
    if (userId !== ownerId.value) reset()
  }, { flush: 'sync' })

  function captureUserContext(): UserContext {
    const userId = auth.user?.id
    if (!userId || userId !== ownerId.value) throw new StudyContextInvalidated()
    return { generation: contextGeneration, userId }
  }

  function isCurrentUser(context: UserContext): boolean {
    return context.generation === contextGeneration
      && context.userId === ownerId.value
      && context.userId === auth.user?.id
  }

  function captureActiveContext(expectedSessionId?: string): ActiveContext {
    const user = captureUserContext()
    const session = activeSession.value
    if (!session || (expectedSessionId !== undefined && session.id !== expectedSessionId)) {
      throw new StudyContextInvalidated()
    }
    return { ...user, sessionId: session.id }
  }

  function isCurrentActive(context: ActiveContext): boolean {
    return isCurrentUser(context) && activeSession.value?.id === context.sessionId
  }

  function assertCurrentUser(context: UserContext, cause?: unknown): void {
    if (!isCurrentUser(context)) throw new StudyContextInvalidated(cause)
  }

  function assertCurrentActive(context: ActiveContext, cause?: unknown): void {
    if (!isCurrentActive(context)) throw new StudyContextInvalidated(cause)
  }

  function cleanupActiveSession(): void {
    const session = activeSession.value
    const cleanup = activeSessionCleanup
    if (!session || session.endedAt || completionResult || unloadCompletionSent || !cleanup) return
    activeSessionCleanup = null
    unloadCompletionSent = true
    cleanup.complete(completedItems.value)
  }

  async function startSession(
    input: StartStudySessionInput,
    signal?: AbortSignal,
    isPageCurrent?: () => boolean,
  ): Promise<StudySessionDto> {
    const userId = auth.user?.id
    if (!userId || userId !== ownerId.value) throw new StudyContextInvalidated()
    contextGeneration += 1
    clearMemoryState()
    const context: UserContext = { generation: contextGeneration, userId }
    let acceptedCleanup: AcceptedSessionCleanup | null = null
    let acceptedCompletedItems: number | null = null
    const pageIsCurrent = (): boolean => {
      try { return isPageCurrent?.() ?? true } catch { return false }
    }
    const cleanupAcceptedSession = (): void => {
      const cleanup = acceptedCleanup
      const count = acceptedCompletedItems
      if (!cleanup || count === null) return
      acceptedCleanup = null
      acceptedCompletedItems = null
      cleanup.complete(count)
    }
    try {
      const result = await studyApi.startSession(input, signal, (accepted, cleanup) => {
        acceptedCleanup = cleanup
        acceptedCompletedItems = accepted.completedItems
      })
      if (!isCurrentUser(context) || !pageIsCurrent()) {
        cleanupAcceptedSession()
        throw new StudyContextInvalidated()
      }
      activeSession.value = result
      activeSessionCleanup = acceptedCleanup
      acceptedCleanup = null
      acceptedCompletedItems = null
      completedItems.value = result.completedItems
      if (result.mode === 'QUIZ') issuanceIdempotencyKey = crypto.randomUUID()
      return result
    } catch (cause) {
      if (!isCurrentUser(context) || !pageIsCurrent()) {
        cleanupAcceptedSession()
        throw new StudyContextInvalidated(cause)
      }
      throw cause
    }
  }

  function completeSession(signal?: AbortSignal): Promise<StudySessionDto> {
    const context = captureActiveContext()
    if (completionResult) return Promise.resolve(completionResult)
    if (completionPending) return completionPending
    const countAtFirstCall = completedItems.value
    const cleanupAtFirstCall = activeSessionCleanup
    const request = studyApi.completeSession(
      context.sessionId,
      { completedItems: countAtFirstCall },
      signal,
    ).then((result) => {
      cleanupAtFirstCall?.release()
      if (activeSessionCleanup === cleanupAtFirstCall) activeSessionCleanup = null
      assertCurrentActive(context)
      completionResult = result
      activeSession.value = result
      completedItems.value = result.completedItems
      return result
    }).catch((cause) => {
      assertCurrentActive(context, cause)
      throw cause
    }).finally(() => {
      if (completionPending === request) completionPending = null
    })
    completionPending = request
    return request
  }

  function completeSessionOnUnload(): void {
    const session = activeSession.value
    if (!session || session.endedAt || completionResult || unloadCompletionSent) return
    if (activeSessionCleanup) {
      cleanupActiveSession()
      return
    }
    try {
      captureActiveContext(session.id)
    } catch {
      return
    }
    unloadCompletionSent = true
    const countAtUnload = completedItems.value
    void studyApi.completeSession(
      session.id,
      { completedItems: countAtUnload },
      undefined,
      { keepalive: true },
    ).catch(() => undefined)
  }

  async function loadDue(query: DueReviewQuery = {}, signal?: AbortSignal): Promise<DueReviewResponse> {
    const context = captureUserContext()
    const requestGeneration = ++dueRequestGeneration
    try {
      const result = await studyApi.loadDue(query, signal)
      assertCurrentUser(context)
      if (requestGeneration !== dueRequestGeneration) throw new StudyContextInvalidated()
      dueItems.value = result.items
      dueServerNow.value = result.serverNow
      return result
    } catch (cause) {
      assertCurrentUser(context, cause)
      throw cause
    }
  }

  function interactionIdentity(kind: InteractionKind, sessionId: string, itemId: string): string {
    return `${kind}:${sessionId}:${itemId}`
  }

  function runInteraction<T>(
    identity: string,
    payloadIdentity: string,
    expectedSessionId: string,
    operation: (idempotencyKey: string) => Promise<T>,
    countsCompleted: (result: T) => boolean,
    publish: (result: T) => void,
  ): Promise<T> {
    const context = captureActiveContext(expectedSessionId)
    const pending = interactionPending.get(identity)
    if (pending) {
      if (pending.payloadIdentity === payloadIdentity) return pending.request as Promise<T>
      return Promise.reject(new StudyInteractionConflict())
    }
    const idempotencyKey = interactionKeys.get(identity) ?? crypto.randomUUID()
    interactionKeys.set(identity, idempotencyKey)
    const request = operation(idempotencyKey).then((result) => {
      assertCurrentActive(context)
      if (countsCompleted(result)) completedItems.value += 1
      publish(result)
      interactionKeys.delete(identity)
      return result
    }).catch((cause) => {
      assertCurrentActive(context, cause)
      throw cause
    }).finally(() => {
      if (interactionPending.get(identity)?.request === request) interactionPending.delete(identity)
    })
    interactionPending.set(identity, { payloadIdentity, request })
    return request
  }

  function recordFlashcardAttempt(
    input: RecordFlashcardAttemptInput,
    signal?: AbortSignal,
  ): Promise<StudyAttemptResult> {
    const identity = interactionIdentity('flashcard', input.sessionId, input.cardId)
    return runInteraction(
      identity,
      JSON.stringify({ sessionId: input.sessionId, deckId: input.deckId, cardId: input.cardId }),
      input.sessionId,
      (idempotencyKey) => studyApi.recordFlashcardAttempt(input, idempotencyKey, signal),
      () => true,
      () => undefined,
    )
  }

  function rateCard(
    cardId: string,
    input: RateCardInput,
    signal?: AbortSignal,
  ): Promise<RateCardResult> {
    const identity = interactionIdentity('rate', input.sessionId, cardId)
    return runInteraction(
      identity,
      JSON.stringify({ sessionId: input.sessionId, rating: input.rating }),
      input.sessionId,
      (idempotencyKey) => studyApi.rateCard(cardId, input, idempotencyKey, signal),
      () => true,
      () => undefined,
    )
  }

  async function startQuiz(input: CreateDeckQuizInput, signal?: AbortSignal): Promise<CreateDeckQuizResult> {
    const context = captureActiveContext(input.sessionId)
    if (activeSession.value?.mode !== 'QUIZ' || activeSession.value.deckId !== input.deckId) {
      throw new StudyContextInvalidated()
    }
    if (!issuanceIdempotencyKey) issuanceIdempotencyKey = crypto.randomUUID()
    const identity = quizRequestIdentity(input)
    if (issuanceRequestIdentity === null) issuanceRequestIdentity = identity
    else if (issuanceRequestIdentity !== identity) {
      throw new StudyStoreError('QUIZ_ISSUANCE_REQUEST_MISMATCH')
    }
    const requestGeneration = ++quizRequestGeneration
    try {
      const result = await studyApi.startQuiz(input, issuanceIdempotencyKey, signal)
      assertCurrentActive(context)
      if (requestGeneration === quizRequestGeneration) quizQuestions.value = result.questions
      return result
    } catch (cause) {
      assertCurrentActive(context, cause)
      throw cause
    }
  }

  function answerQuiz(input: AnswerDeckQuizInput, signal?: AbortSignal): Promise<QuizAnswerResult> {
    const identity = interactionIdentity('quiz-answer', input.sessionId, input.questionToken)
    return runInteraction(
      identity,
      JSON.stringify({
        sessionId: input.sessionId,
        questionToken: input.questionToken,
        selectedOptionId: input.selectedOptionId,
      }),
      input.sessionId,
      (idempotencyKey) => studyApi.answerQuiz(input, idempotencyKey, signal),
      () => true,
      (result) => { lastQuizAnswer.value = result },
    )
  }

  function recordWritingAttempt(
    input: RecordWritingAttemptInput,
    signal?: AbortSignal,
  ): Promise<StudyAttemptResult> {
    const payload: RecordWritingAttemptInput = {
      sessionId: input.sessionId,
      deckId: input.deckId,
      cardId: input.cardId,
      character: input.character,
      strokeCount: input.strokeCount,
      mistakes: input.mistakes,
      hints: input.hints,
      completed: input.completed,
    }
    const identity = interactionIdentity(
      'writing',
      payload.sessionId,
      `${payload.cardId}:${payload.character}`,
    )
    return runInteraction(
      identity,
      JSON.stringify(payload),
      payload.sessionId,
      (idempotencyKey) => writingApi.recordAttempt(payload, idempotencyKey, signal),
      () => payload.completed,
      () => undefined,
    )
  }

  function skipInteraction(kind: InteractionKind, itemId: string): void {
    const sessionId = activeSession.value?.id
    if (!sessionId) return
    const identity = interactionIdentity(kind, sessionId, itemId)
    if (interactionPending.has(identity)) return
    interactionKeys.delete(identity)
  }

  return {
    activeSession,
    completedItems,
    dueItems,
    dueServerNow,
    quizQuestions,
    lastQuizAnswer,
    startSession,
    completeSession,
    completeSessionOnUnload,
    loadDue,
    recordFlashcardAttempt,
    recordWritingAttempt,
    rateCard,
    startQuiz,
    answerQuiz,
    skipInteraction,
    reset,
  }
})
