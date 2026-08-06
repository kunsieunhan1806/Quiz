import type {
  CreateDeckQuizResult,
  QuizAnswerResult,
  RateCardResult,
  RecordWritingAttemptInput,
  StudyAttemptResult,
  StudySessionDto,
} from '@hanzi/shared'
import { createPinia, setActivePinia } from 'pinia'
import { watch } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { writingApi } from '../writing/writing.api'
import { studyApi, type AcceptedSessionCleanup } from './study.api'
import { StudyContextInvalidated, useStudyStore } from './study.store'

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
const deckA = '20000000-0000-4000-8000-000000000001'
const deckB = '20000000-0000-4000-8000-000000000002'
const cardA = '30000000-0000-4000-8000-000000000001'
const cardB = '30000000-0000-4000-8000-000000000002'
const sessionA = '40000000-0000-4000-8000-000000000001'
const sessionB = '40000000-0000-4000-8000-000000000002'
const questionA = '50000000-0000-4000-8000-000000000001'
const questionB = '50000000-0000-4000-8000-000000000002'
const optionA = '60000000-0000-4000-8000-000000000001'
const optionB = '60000000-0000-4000-8000-000000000002'
const tokenA = 'A'.repeat(43)
const tokenB = 'B'.repeat(43)
const now = '2026-08-05T17:30:00.000Z'
const writingLifecycleRepetitions = Array.from(
  { length: Math.max(1, Number.parseInt(process.env.WRITING_LIFECYCLE_REPETITIONS ?? '1', 10) || 1) },
  (_value, index) => index + 1,
)
const writingInvalidationCases = writingLifecycleRepetitions.flatMap((repetition) =>
  (['logout', 'reset', 'crossover'] as const).map((invalidation) => [invalidation, repetition] as const),
)
const writingCompletionOrderCases = writingLifecycleRepetitions.flatMap((repetition) =>
  (['completed-first', 'skip-first'] as const).map((order) => [order, repetition] as const),
)

function session(id: string, deckId: string | null, mode: StudySessionDto['mode']): StudySessionDto {
  return {
    id,
    userId: userA.id,
    deckId,
    mode,
    startedAt: now,
    endedAt: null,
    durationSeconds: null,
    completedItems: 0,
  }
}

const attempt = (id: string): StudyAttemptResult => ({ attemptId: id, answeredAt: now })
const writingAttempt = (overrides: Partial<RecordWritingAttemptInput> = {}): RecordWritingAttemptInput => ({
  sessionId: sessionA,
  deckId: deckA,
  cardId: cardA,
  character: '\u4F60',
  strokeCount: 7,
  mistakes: 1,
  hints: 0,
  completed: true,
  ...overrides,
} as RecordWritingAttemptInput)
const rateResult = (attemptId: string, cardId: string): RateCardResult => ({
  attemptId,
  answeredAt: now,
  cardId,
  rating: 'GOOD',
  dueAt: '2026-08-06T17:30:00.000Z',
  intervalDays: 1,
  easeFactor: 2.5,
  repetitions: 1,
  lapses: 0,
})
const quiz: CreateDeckQuizResult = {
  questions: [{
    questionId: questionA,
    questionToken: tokenA,
    type: 'HANZI_TO_MEANING',
    prompt: '你',
    options: [{ id: optionA, label: 'bạn' }, { id: optionB, label: 'tôi' }],
  }],
}
const answerResult: QuizAnswerResult = {
  attemptId: '70000000-0000-4000-8000-000000000001',
  answeredAt: now,
  questionId: questionA,
  isCorrect: true,
  correctOptionId: optionA,
  explanation: '你 có nghĩa là bạn.',
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  return { promise: new Promise<T>((done, fail) => { resolve = done; reject = fail }), resolve, reject }
}

function bodyAt(index: number): Record<string, unknown> {
  return JSON.parse(String(vi.mocked(fetch).mock.calls[index]?.[1]?.body)) as Record<string, unknown>
}

function keyAt(index: number): string | null {
  return new Headers(vi.mocked(fetch).mock.calls[index]?.[1]?.headers).get('idempotency-key')
}

function inspectableCleanup() {
  let released = false
  const completedItems: number[] = []
  const cleanup: AcceptedSessionCleanup = {
    complete(value) {
      if (released) return
      released = true
      completedItems.push(value)
    },
    release() { released = true },
    isReleased() { return released },
  }
  return { cleanup, completedItems }
}

type WritingStudyStore = ReturnType<typeof useStudyStore> & {
  recordWritingAttempt(input: RecordWritingAttemptInput, signal?: AbortSignal): Promise<StudyAttemptResult>
}

function writingStore(): WritingStudyStore {
  return useStudyStore() as WritingStudyStore
}

describe('study store session lifecycle and retry ownership', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = userA
    auth.accessToken = 'token-a'
    localStorage.clear()
    sessionStorage.clear()
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps the active study session and opaque quiz material in memory only', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'QUIZ'), 201))
      .mockResolvedValueOnce(json(quiz))
    const store = useStudyStore()

    await store.startSession({ mode: 'QUIZ', deckId: deckA })
    await store.startQuiz({ deckId: deckA, sessionId: sessionA, questionCount: 10 })

    expect(store.activeSession?.id).toBe(sessionA)
    expect(store.quizQuestions).toEqual(quiz.questions)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('forwards session IDs and reuses a displayed flashcard key after a network failure', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(json(attempt('70000000-0000-4000-8000-000000000002')))
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })

    await expect(store.recordFlashcardAttempt({ sessionId: sessionA, deckId: deckA, cardId: cardA })).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    await expect(store.recordFlashcardAttempt({ sessionId: sessionA, deckId: deckA, cardId: cardA })).resolves.toEqual(attempt('70000000-0000-4000-8000-000000000002'))

    expect(bodyAt(1)).toEqual({ sessionId: sessionA, deckId: deckA, cardId: cardA })
    expect(bodyAt(2)).toEqual({ sessionId: sessionA, deckId: deckA, cardId: cardA })
    expect(keyAt(1)).toMatch(/^[0-9a-f-]{36}$/)
    expect(keyAt(2)).toBe(keyAt(1))
    expect(store.completedItems).toBe(1)
  })

  it('uses a new interaction key after an explicit skip and after a new session', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(json(session(sessionB, deckB, 'FLASHCARD'), 201))
      .mockRejectedValueOnce(new Error('offline'))
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    await store.recordFlashcardAttempt({ sessionId: sessionA, deckId: deckA, cardId: cardA }).catch(() => undefined)
    const firstKey = keyAt(1)

    store.skipInteraction('flashcard', cardA)
    await store.recordFlashcardAttempt({ sessionId: sessionA, deckId: deckA, cardId: cardA }).catch(() => undefined)
    const skippedKey = keyAt(2)
    await store.startSession({ mode: 'FLASHCARD', deckId: deckB })
    await store.recordFlashcardAttempt({ sessionId: sessionB, deckId: deckB, cardId: cardA }).catch(() => undefined)

    expect(skippedKey).not.toBe(firstKey)
    expect(keyAt(4)).not.toBe(skippedKey)
  })

  it('coalesces an exact pending writing body and conflicts on every changed non-identity field', async () => {
    const pending = deferred<StudyAttemptResult>()
    vi.mocked(fetch).mockResolvedValueOnce(json(session(sessionA, deckA, 'WRITING'), 201))
    const record = vi.spyOn(writingApi, 'recordAttempt').mockReturnValueOnce(pending.promise)
    const store = writingStore()
    await store.startSession({ mode: 'WRITING', deckId: deckA })
    const input = writingAttempt()

    const first = store.recordWritingAttempt(input)
    const duplicate = store.recordWritingAttempt({ ...input })
    for (const changed of [
      { ...input, deckId: deckB },
      { ...input, strokeCount: input.strokeCount + 1 },
      { ...input, mistakes: input.mistakes + 1 },
      { ...input, hints: input.hints + 1 },
      { ...input, completed: false },
    ] as RecordWritingAttemptInput[]) {
      await expect(store.recordWritingAttempt(changed)).rejects.toMatchObject({
        code: 'STUDY_INTERACTION_CONFLICT',
      })
    }

    expect(record).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledWith(input, expect.stringMatching(/^[0-9a-f-]{36}$/), undefined)
    pending.resolve(attempt('70000000-0000-4000-8000-000000000020'))
    await expect(Promise.all([first, duplicate])).resolves.toEqual([
      attempt('70000000-0000-4000-8000-000000000020'),
      attempt('70000000-0000-4000-8000-000000000020'),
    ])
    expect(store.completedItems).toBe(1)
  })

  it('treats card and character as independent writing identities while enforcing the active session', async () => {
    const first = deferred<StudyAttemptResult>()
    const second = deferred<StudyAttemptResult>()
    const third = deferred<StudyAttemptResult>()
    vi.mocked(fetch).mockResolvedValueOnce(json(session(sessionA, deckA, 'WRITING'), 201))
    const record = vi.spyOn(writingApi, 'recordAttempt')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise)
    const store = writingStore()
    await store.startSession({ mode: 'WRITING', deckId: deckA })

    const requests = [
      store.recordWritingAttempt(writingAttempt({ completed: false, strokeCount: 0 })),
      store.recordWritingAttempt(writingAttempt({ cardId: cardB, completed: false, strokeCount: 0 })),
      store.recordWritingAttempt(writingAttempt({ character: '\u597D', completed: false, strokeCount: 0 })),
    ]
    expect(() => store.recordWritingAttempt(writingAttempt({
      sessionId: sessionB,
      completed: false,
      strokeCount: 0,
    }))).toThrow(StudyContextInvalidated)
    expect(record).toHaveBeenCalledTimes(3)

    first.resolve(attempt('70000000-0000-4000-8000-000000000021'))
    second.resolve(attempt('70000000-0000-4000-8000-000000000022'))
    third.resolve(attempt('70000000-0000-4000-8000-000000000023'))
    await Promise.all(requests)
    expect(store.completedItems).toBe(0)
  })

  it.each(writingLifecycleRepetitions)(
    'writing lifecycle retains one failed key/body, counts a successful replay once, then releases the key (repetition %i)',
    async () => {
      vi.mocked(fetch).mockResolvedValueOnce(json(session(sessionA, deckA, 'WRITING'), 201))
      const calls: Array<{ input: RecordWritingAttemptInput; key: string }> = []
      vi.spyOn(writingApi, 'recordAttempt').mockImplementation(async (request, key) => {
        calls.push({ input: request, key })
        if (calls.length === 1) throw new Error('NETWORK_ERROR')
        return attempt(`70000000-0000-4000-8000-${String(30 + calls.length).padStart(12, '0')}`)
      })
      const store = writingStore()
      await store.startSession({ mode: 'WRITING', deckId: deckA })
      const input = writingAttempt({ mistakes: 2, hints: 1 })

      await expect(store.recordWritingAttempt(input)).rejects.toThrow('NETWORK_ERROR')
      await expect(store.recordWritingAttempt({ ...input })).resolves.toEqual(
        attempt('70000000-0000-4000-8000-000000000032'),
      )
      expect(calls[1]?.key).toBe(calls[0]?.key)
      expect(calls[1]?.input).toEqual(calls[0]?.input)
      expect(store.completedItems).toBe(1)

      await store.recordWritingAttempt({ ...input })
      expect(calls[2]?.key).not.toBe(calls[1]?.key)
      expect(store.completedItems).toBe(2)
      expect(JSON.stringify(store.$state)).not.toContain('token-a')
    },
  )

  it('coalesces an identical pending rating and increments completed items once', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
      .mockImplementationOnce(() => pending.promise)
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })

    const first = store.rateCard(cardA, { sessionId: sessionA, rating: 'GOOD' })
    const duplicate = store.rateCard(cardA, { sessionId: sessionA, rating: 'GOOD' })
    expect(fetch).toHaveBeenCalledTimes(2)
    pending.resolve(json(rateResult('70000000-0000-4000-8000-000000000003', cardA)))
    const settled = await Promise.allSettled([first, duplicate])

    expect(settled).toEqual([
      { status: 'fulfilled', value: rateResult('70000000-0000-4000-8000-000000000003', cardA) },
      { status: 'fulfilled', value: rateResult('70000000-0000-4000-8000-000000000003', cardA) },
    ])
    expect(store.completedItems).toBe(1)
  })

  it('rejects a changed rating while the current display mutation is pending', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'REVIEW'), 201))
      .mockImplementationOnce(() => pending.promise)
    const store = useStudyStore()
    await store.startSession({ mode: 'REVIEW', deckId: deckA })

    const first = store.rateCard(cardA, { sessionId: sessionA, rating: 'GOOD' })
    await expect(store.rateCard(cardA, { sessionId: sessionA, rating: 'HARD' })).rejects.toMatchObject({
      code: 'STUDY_INTERACTION_CONFLICT',
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    pending.resolve(json(rateResult('70000000-0000-4000-8000-000000000008', cardA)))
    await first
  })

  it('sends a later rating invocation with its changed payload and a fresh key after success', async () => {
    const easy = {
      ...rateResult('70000000-0000-4000-8000-000000000009', cardA),
      rating: 'EASY' as const,
      dueAt: '2026-08-08T17:30:00.000Z',
      intervalDays: 3,
      easeFactor: 2.65,
    }
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'REVIEW'), 201))
      .mockResolvedValueOnce(json(rateResult('70000000-0000-4000-8000-000000000010', cardA)))
      .mockResolvedValueOnce(json(easy))
    const store = useStudyStore()
    await store.startSession({ mode: 'REVIEW', deckId: deckA })

    await store.rateCard(cardA, { sessionId: sessionA, rating: 'GOOD' })
    const firstKey = keyAt(1)
    await expect(store.rateCard(cardA, { sessionId: sessionA, rating: 'EASY' })).resolves.toEqual(easy)

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(bodyAt(1)).toEqual({ sessionId: sessionA, rating: 'GOOD' })
    expect(bodyAt(2)).toEqual({ sessionId: sessionA, rating: 'EASY' })
    expect(keyAt(2)).not.toBe(firstKey)
    expect(store.completedItems).toBe(2)
  })

  it('records a later flashcard invocation with a fresh key instead of replaying a successful local result', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
      .mockResolvedValueOnce(json(attempt('70000000-0000-4000-8000-000000000011')))
      .mockResolvedValueOnce(json(attempt('70000000-0000-4000-8000-000000000012')))
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    const input = { sessionId: sessionA, deckId: deckA, cardId: cardA }

    await store.recordFlashcardAttempt(input)
    const firstKey = keyAt(1)
    await expect(store.recordFlashcardAttempt(input)).resolves.toEqual(attempt('70000000-0000-4000-8000-000000000012'))

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(keyAt(2)).not.toBe(firstKey)
    expect(store.completedItems).toBe(2)
  })

  it('reuses the rating key after failure but changes it for a different displayed card', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'REVIEW'), 201))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(json(rateResult('70000000-0000-4000-8000-000000000004', cardA)))
      .mockResolvedValueOnce(json(rateResult('70000000-0000-4000-8000-000000000005', cardB)))
    const store = useStudyStore()
    await store.startSession({ mode: 'REVIEW', deckId: deckA })

    await store.rateCard(cardA, { sessionId: sessionA, rating: 'GOOD' }).catch(() => undefined)
    await store.rateCard(cardA, { sessionId: sessionA, rating: 'GOOD' })
    await store.rateCard(cardB, { sessionId: sessionA, rating: 'GOOD' })

    expect(keyAt(2)).toBe(keyAt(1))
    expect(keyAt(3)).not.toBe(keyAt(2))
  })

  it('suppresses pending and sequential duplicate completion and keeps the first completed count', async () => {
    const pending = deferred<Response>()
    const closed = { ...session(sessionA, deckA, 'FLASHCARD'), endedAt: now, durationSeconds: 42, completedItems: 3 }
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
      .mockImplementationOnce(() => pending.promise)
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    store.completedItems = 3

    const first = store.completeSession()
    const duplicatePending = store.completeSession()
    expect(fetch).toHaveBeenCalledTimes(2)
    pending.resolve(json(closed))
    await expect(Promise.all([first, duplicatePending])).resolves.toEqual([closed, closed])
    store.completedItems = 99
    await expect(store.completeSession()).resolves.toEqual(closed)

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(bodyAt(1)).toEqual({ completedItems: 3 })
    expect(store.activeSession).toEqual(closed)
  })

  it('releases and drops accepted cleanup state after normal completion succeeds', async () => {
    const accepted = session(sessionA, deckA, 'FLASHCARD')
    const closed = { ...accepted, endedAt: now, durationSeconds: 42, completedItems: 3 }
    const state = inspectableCleanup()
    vi.spyOn(studyApi, 'startSession').mockImplementationOnce(async (_input, _signal, onAccepted) => {
      onAccepted?.(accepted, state.cleanup)
      return accepted
    })
    vi.spyOn(studyApi, 'completeSession').mockResolvedValueOnce(closed)
    const store = useStudyStore()

    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    expect(state.cleanup.isReleased()).toBe(false)
    store.completedItems = 3
    await store.completeSession()

    expect(state.cleanup.isReleased()).toBe(true)
    store.completeSessionOnUnload()
    expect(state.completedItems).toEqual([])
  })

  it('retains accepted cleanup after normal completion failure, then moves and releases it on unload', async () => {
    const accepted = session(sessionA, deckA, 'REVIEW')
    const state = inspectableCleanup()
    vi.spyOn(studyApi, 'startSession').mockImplementationOnce(async (_input, _signal, onAccepted) => {
      onAccepted?.(accepted, state.cleanup)
      return accepted
    })
    vi.spyOn(studyApi, 'completeSession').mockRejectedValueOnce(new Error('completion offline'))
    const store = useStudyStore()

    await store.startSession({ mode: 'REVIEW', deckId: deckA })
    store.completedItems = 4
    await expect(store.completeSession()).rejects.toThrow('completion offline')
    expect(state.cleanup.isReleased()).toBe(false)

    store.completeSessionOnUnload()
    store.completeSessionOnUnload()

    expect(state.cleanup.isReleased()).toBe(true)
    expect(state.completedItems).toEqual([4])
  })

  it('retries quiz issuance with one session key/body and ignores the older late publication', async () => {
    const firstIssuance = deferred<Response>()
    const secondIssuance = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'QUIZ'), 201))
      .mockImplementationOnce(() => firstIssuance.promise)
      .mockImplementationOnce(() => secondIssuance.promise)
      .mockResolvedValueOnce(json(answerResult))
    const store = useStudyStore()
    await store.startSession({ mode: 'QUIZ', deckId: deckA })
    let publications = 0
    const stop = watch(() => store.quizQuestions, () => { publications += 1 }, { flush: 'sync' })

    const first = store.startQuiz({ deckId: deckA, sessionId: sessionA, questionCount: 10 })
    const retry = store.startQuiz({ deckId: deckA, sessionId: sessionA, questionCount: 10 })
    expect(bodyAt(1)).toEqual(bodyAt(2))
    expect(keyAt(1)).toBe(keyAt(2))
    secondIssuance.resolve(json(quiz))
    await expect(retry).resolves.toEqual(quiz)
    firstIssuance.resolve(json(quiz))
    await expect(first).resolves.toEqual(quiz)

    expect(store.quizQuestions).toEqual(quiz.questions)
    expect(publications).toBe(1)
    await store.answerQuiz({ sessionId: sessionA, questionToken: store.quizQuestions[0]!.questionToken, selectedOptionId: optionA })
    expect(bodyAt(3)).toMatchObject({ sessionId: sessionA, questionToken: tokenA, selectedOptionId: optionA })
    stop()
  })

  it('rejects a changed quiz issuance body locally before reusing the committed session key', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'QUIZ'), 201))
      .mockResolvedValueOnce(json(quiz))
    const store = useStudyStore()
    await store.startSession({ mode: 'QUIZ', deckId: deckA })
    await store.startQuiz({ deckId: deckA, sessionId: sessionA, questionCount: 10 })

    await expect(store.startQuiz({ deckId: deckA, sessionId: sessionA, questionCount: 9 })).rejects.toMatchObject({
      code: 'QUIZ_ISSUANCE_REQUEST_MISMATCH',
    })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('never publishes a late quiz issuance after a newer session replaces its context', async () => {
    const oldIssuance = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'QUIZ'), 201))
      .mockImplementationOnce(() => oldIssuance.promise)
      .mockResolvedValueOnce(json(session(sessionB, deckB, 'QUIZ'), 201))
    const store = useStudyStore()
    await store.startSession({ mode: 'QUIZ', deckId: deckA })
    const stale = store.startQuiz({ deckId: deckA, sessionId: sessionA, questionCount: 10 })

    await store.startSession({ mode: 'QUIZ', deckId: deckB })
    oldIssuance.resolve(json(quiz))

    await expect(stale).rejects.toBeInstanceOf(StudyContextInvalidated)
    expect(store.activeSession?.id).toBe(sessionB)
    expect(store.quizQuestions).toEqual([])
  })

  it('reuses an answer key after failure, coalesces duplicate pending answers, and changes key for the next question', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'QUIZ'), 201))
      .mockRejectedValueOnce(new Error('lost answer'))
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(json({ ...answerResult, questionId: questionB, attemptId: '70000000-0000-4000-8000-000000000006' }))
    const store = useStudyStore()
    await store.startSession({ mode: 'QUIZ', deckId: deckA })
    const input = { sessionId: sessionA, questionToken: tokenA, selectedOptionId: optionA }
    await store.answerQuiz(input).catch(() => undefined)
    const retry = store.answerQuiz(input)
    const duplicate = store.answerQuiz(input)
    pending.resolve(json(answerResult))
    await expect(Promise.all([retry, duplicate])).resolves.toEqual([answerResult, answerResult])
    await store.answerQuiz({ sessionId: sessionA, questionToken: tokenB, selectedOptionId: optionB })

    expect(keyAt(2)).toBe(keyAt(1))
    expect(keyAt(3)).not.toBe(keyAt(2))
    expect(store.completedItems).toBe(2)
  })

  it('sends a later answer selection with a fresh key instead of returning the prior local result', async () => {
    const changedAnswer = {
      ...answerResult,
      attemptId: '70000000-0000-4000-8000-000000000013',
      isCorrect: false,
    }
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'QUIZ'), 201))
      .mockResolvedValueOnce(json(answerResult))
      .mockResolvedValueOnce(json(changedAnswer))
    const store = useStudyStore()
    await store.startSession({ mode: 'QUIZ', deckId: deckA })

    await store.answerQuiz({ sessionId: sessionA, questionToken: tokenA, selectedOptionId: optionA })
    const firstKey = keyAt(1)
    await expect(store.answerQuiz({ sessionId: sessionA, questionToken: tokenA, selectedOptionId: optionB })).resolves.toEqual(changedAnswer)

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(bodyAt(2)).toEqual({ sessionId: sessionA, questionToken: tokenA, selectedOptionId: optionB })
    expect(keyAt(2)).not.toBe(firstKey)
    expect(store.lastQuizAnswer).toEqual(changedAnswer)
    expect(store.completedItems).toBe(2)
  })

  it('reuses the same answer key after a lost response so a changed retry reaches server conflict', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'QUIZ'), 201))
      .mockRejectedValueOnce(new Error('lost response'))
      .mockResolvedValueOnce(json({
        error: {
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'Khóa idempotency đã được dùng cho một yêu cầu khác.',
          details: null,
          requestId: '70000000-0000-4000-8000-000000000014',
        },
      }, 409))
    const store = useStudyStore()
    await store.startSession({ mode: 'QUIZ', deckId: deckA })

    await store.answerQuiz({ sessionId: sessionA, questionToken: tokenA, selectedOptionId: optionA }).catch(() => undefined)
    await expect(store.answerQuiz({ sessionId: sessionA, questionToken: tokenA, selectedOptionId: optionB })).rejects.toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
    })

    expect(keyAt(2)).toBe(keyAt(1))
    expect(bodyAt(2)).toEqual({ sessionId: sessionA, questionToken: tokenA, selectedOptionId: optionB })
  })

  it.each(writingInvalidationCases)(
    'writing lifecycle releases retry ownership and suppresses a late result after %s (repetition %i)',
    async (invalidation) => {
      const oldCleanup = inspectableCleanup()
      const newCleanup = inspectableCleanup()
      const oldResult = deferred<StudyAttemptResult>()
      const acceptedA = session(sessionA, deckA, 'WRITING')
      const nextUser = invalidation === 'crossover' ? userB : userA
      const acceptedNext = { ...acceptedA, userId: nextUser.id }
      vi.spyOn(studyApi, 'startSession')
        .mockImplementationOnce(async (_input, _signal, onAccepted) => {
          onAccepted?.(acceptedA, oldCleanup.cleanup)
          return acceptedA
        })
        .mockImplementationOnce(async (_input, _signal, onAccepted) => {
          onAccepted?.(acceptedNext, newCleanup.cleanup)
          return acceptedNext
        })
      const calls: Array<{ input: RecordWritingAttemptInput; key: string }> = []
      vi.spyOn(writingApi, 'recordAttempt').mockImplementation((request, key) => {
        calls.push({ input: request, key })
        return calls.length === 1
          ? oldResult.promise
          : Promise.resolve(attempt('70000000-0000-4000-8000-000000000040'))
      })
      const auth = useAuthStore()
      const store = writingStore()
      const input = writingAttempt()
      await store.startSession({ mode: 'WRITING', deckId: deckA })
      store.completedItems = 2
      const staleError = store.recordWritingAttempt(input).catch((cause) => cause)

      if (invalidation === 'logout') {
        vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }))
        await auth.logout()
        auth.user = userA
        auth.accessToken = 'token-a-next'
      } else if (invalidation === 'reset') {
        store.reset()
      } else {
        auth.user = userB
        auth.accessToken = 'token-b'
      }

      expect(oldCleanup.cleanup.isReleased()).toBe(true)
      expect(oldCleanup.completedItems).toEqual([2])
      expect(store.activeSession).toBeNull()
      expect(store.completedItems).toBe(0)

      await store.startSession({ mode: 'WRITING', deckId: deckA })
      await expect(store.recordWritingAttempt({ ...input })).resolves.toEqual(
        attempt('70000000-0000-4000-8000-000000000040'),
      )
      oldResult.resolve(attempt('70000000-0000-4000-8000-000000000041'))
      const invalidated = await staleError

      expect(invalidated).toBeInstanceOf(StudyContextInvalidated)
      expect(String(invalidated)).not.toContain('token-a')
      expect(JSON.stringify(invalidated)).not.toContain('token-a')
      expect(calls[1]?.input).toEqual(calls[0]?.input)
      expect(calls[1]?.key).not.toBe(calls[0]?.key)
      expect(store.completedItems).toBe(1)
      expect(JSON.stringify(store.$state)).not.toContain('token-a')
      expect(newCleanup.cleanup.isReleased()).toBe(false)
    },
  )

  it.each(writingCompletionOrderCases)(
    'writing lifecycle counts completed once and zero-stroke skip never, with %s settlement (repetition %i)',
    async (order) => {
      const acceptedCleanup = inspectableCleanup()
      const accepted = session(sessionA, deckA, 'WRITING')
      const completed = deferred<StudyAttemptResult>()
      const skipped = deferred<StudyAttemptResult>()
      vi.spyOn(studyApi, 'startSession').mockImplementationOnce(async (_input, _signal, onAccepted) => {
        onAccepted?.(accepted, acceptedCleanup.cleanup)
        return accepted
      })
      vi.spyOn(writingApi, 'recordAttempt').mockImplementation((request) => (
        request.completed ? completed.promise : skipped.promise
      ))
      const closed = { ...accepted, endedAt: now, durationSeconds: 15, completedItems: 1 }
      const complete = vi.spyOn(studyApi, 'completeSession').mockResolvedValueOnce(closed)
      const store = writingStore()
      await store.startSession({ mode: 'WRITING', deckId: deckA })

      const completedRequest = store.recordWritingAttempt(writingAttempt())
      const skippedRequest = store.recordWritingAttempt(writingAttempt({
        cardId: cardB,
        character: '\u597D',
        strokeCount: 0,
        mistakes: 0,
        hints: 0,
        completed: false,
      }))
      if (order === 'completed-first') {
        completed.resolve(attempt('70000000-0000-4000-8000-000000000050'))
        await completedRequest
        expect(store.completedItems).toBe(1)
        skipped.resolve(attempt('70000000-0000-4000-8000-000000000051'))
        await skippedRequest
      } else {
        skipped.resolve(attempt('70000000-0000-4000-8000-000000000051'))
        await skippedRequest
        expect(store.completedItems).toBe(0)
        completed.resolve(attempt('70000000-0000-4000-8000-000000000050'))
        await completedRequest
      }

      expect(store.completedItems).toBe(1)
      await expect(store.completeSession()).resolves.toEqual(closed)
      expect(complete).toHaveBeenCalledWith(sessionA, { completedItems: 1 }, undefined)
      expect(acceptedCleanup.cleanup.isReleased()).toBe(true)
    },
  )

  it('drops late session, due, attempt, and quiz results after logout and clears all memory state', async () => {
    const due = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'QUIZ'), 201))
      .mockImplementationOnce(() => due.promise)
    const auth = useAuthStore()
    const store = useStudyStore()
    await store.startSession({ mode: 'QUIZ', deckId: deckA })
    store.quizQuestions = quiz.questions
    store.completedItems = 4
    const loading = store.loadDue({ deckId: deckA })

    auth.user = null
    auth.accessToken = null
    due.resolve(json({ serverNow: now, items: [{ deck: { id: deckA, title: 'A' }, card: { id: cardA, position: 1, hanzi: '你', pinyin: 'nǐ', meaningVi: 'bạn' }, dueAt: now, intervalDays: 0, easeFactor: 2.5, repetitions: 0, lapses: 0 }] }))

    await expect(loading).rejects.toBeInstanceOf(StudyContextInvalidated)
    expect(store.activeSession).toBeNull()
    expect(store.dueItems).toEqual([])
    expect(store.quizQuestions).toEqual([])
    expect(store.completedItems).toBe(0)
  })

  it('does not count or publish a rating that settles after logout', async () => {
    const rating = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'REVIEW'), 201))
      .mockImplementationOnce(() => rating.promise)
    const auth = useAuthStore()
    const store = useStudyStore()
    await store.startSession({ mode: 'REVIEW', deckId: deckA })
    const stale = store.rateCard(cardA, { sessionId: sessionA, rating: 'GOOD' })

    auth.user = null
    auth.accessToken = null
    rating.resolve(json(rateResult('70000000-0000-4000-8000-000000000007', cardA)))

    await expect(stale).rejects.toBeInstanceOf(StudyContextInvalidated)
    expect(store.completedItems).toBe(0)
    expect(store.activeSession).toBeNull()
  })

  it('does not publish a previous user result after direct account crossover', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(json({ ...session(sessionA, deckA, 'FLASHCARD'), endedAt: now, completedItems: 5 }))
    const auth = useAuthStore()
    const store = useStudyStore()

    const starting = store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    auth.user = userB
    auth.accessToken = 'token-b'
    pending.resolve(json({ ...session(sessionA, deckA, 'FLASHCARD'), completedItems: 5 }, 201))

    await expect(starting).rejects.toBeInstanceOf(StudyContextInvalidated)
    expect(store.activeSession).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(String(vi.mocked(fetch).mock.calls[1]?.[0])).toContain(sessionA)
    expect(vi.mocked(fetch).mock.calls[1]?.[1]).toMatchObject({ keepalive: true, credentials: 'omit' })
    expect(new Headers(vi.mocked(fetch).mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer token-a')
    expect(bodyAt(1)).toEqual({ completedItems: 5 })
  })

  it('cleans an accepted start when its page lifecycle is stale without publishing it', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(json({ ...session(sessionA, deckA, 'FLASHCARD'), endedAt: now, completedItems: 0 }))
    const store = useStudyStore()
    let pageIsCurrent = true

    const starting = store.startSession(
      { mode: 'FLASHCARD', deckId: deckA },
      undefined,
      () => pageIsCurrent,
    )
    pageIsCurrent = false
    pending.resolve(json(session(sessionA, deckA, 'FLASHCARD'), 201))

    await expect(starting).rejects.toBeInstanceOf(StudyContextInvalidated)
    expect(store.activeSession).toBeNull()
    expect(store.completedItems).toBe(0)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(bodyAt(1)).toEqual({ completedItems: 0 })
  })

  it('does not attempt cleanup when a stale page start is rejected before acceptance', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockImplementationOnce(() => pending.promise)
    const store = useStudyStore()
    let pageIsCurrent = true

    const starting = store.startSession(
      { mode: 'REVIEW', deckId: null },
      undefined,
      () => pageIsCurrent,
    )
    pageIsCurrent = false
    pending.reject(new Error('start rejected'))

    await expect(starting).rejects.toBeInstanceOf(StudyContextInvalidated)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(store.activeSession).toBeNull()
  })

  it('lets only the newest start-session request publish across inverted responses', async () => {
    const oldStart = deferred<Response>()
    const newStart = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => oldStart.promise)
      .mockImplementationOnce(() => newStart.promise)
      .mockResolvedValueOnce(json({ ...session(sessionA, deckA, 'FLASHCARD'), endedAt: now, completedItems: 0 }))
    const store = useStudyStore()

    const oldRequest = store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    const newRequest = store.startSession({ mode: 'QUIZ', deckId: deckB })
    newStart.resolve(json(session(sessionB, deckB, 'QUIZ'), 201))
    await expect(newRequest).resolves.toMatchObject({ id: sessionB })
    oldStart.resolve(json(session(sessionA, deckA, 'FLASHCARD'), 201))
    await expect(oldRequest).rejects.toBeInstanceOf(StudyContextInvalidated)

    expect(store.activeSession?.id).toBe(sessionB)
    expect(store.completedItems).toBe(0)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(String(vi.mocked(fetch).mock.calls[2]?.[0])).toContain(sessionA)
    expect(String(vi.mocked(fetch).mock.calls[2]?.[0])).not.toContain(sessionB)
    expect(bodyAt(2)).toEqual({ completedItems: 0 })
  })

  it('sends unload completion once with the last committed count and never publishes over a newer session', async () => {
    const unload = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
      .mockImplementationOnce(() => unload.promise)
      .mockResolvedValueOnce(json(session(sessionB, deckB, 'QUIZ'), 201))
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    store.completedItems = 6

    store.completeSessionOnUnload()
    expect(vi.mocked(fetch).mock.calls[1]?.[1]).toMatchObject({ keepalive: true })
    expect(bodyAt(1)).toEqual({ completedItems: 6 })
    await store.startSession({ mode: 'QUIZ', deckId: deckB })
    unload.resolve(json({ ...session(sessionA, deckA, 'FLASHCARD'), endedAt: now, durationSeconds: 9, completedItems: 6 }))
    await Promise.resolve()

    expect(store.activeSession?.id).toBe(sessionB)
    expect(store.completedItems).toBe(0)
    store.completeSessionOnUnload()
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(String(vi.mocked(fetch).mock.calls[3]?.[0])).toContain(sessionB)
  })

  it('dispatches keepalive completion while ordinary completion is pending without publishing across a newer session', async () => {
    const normalCompletion = deferred<Response>()
    const unloadCompletion = deferred<Response>()
    const closed = { ...session(sessionA, deckA, 'FLASHCARD'), endedAt: now, durationSeconds: 9, completedItems: 5 }
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
      .mockImplementationOnce(() => normalCompletion.promise)
      .mockImplementationOnce(() => unloadCompletion.promise)
      .mockResolvedValueOnce(json(session(sessionB, deckB, 'QUIZ'), 201))
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    store.completedItems = 5

    const normal = store.completeSession()
    store.completeSessionOnUnload()

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(vi.mocked(fetch).mock.calls[1]?.[1]?.keepalive).toBeUndefined()
    expect(vi.mocked(fetch).mock.calls[2]?.[1]?.keepalive).toBe(true)
    expect(String(vi.mocked(fetch).mock.calls[1]?.[0])).toContain(sessionA)
    expect(String(vi.mocked(fetch).mock.calls[2]?.[0])).toContain(sessionA)
    expect(bodyAt(1)).toEqual({ completedItems: 5 })
    expect(bodyAt(2)).toEqual({ completedItems: 5 })

    await store.startSession({ mode: 'QUIZ', deckId: deckB })
    unloadCompletion.resolve(json(closed))
    normalCompletion.resolve(json(closed))

    await expect(normal).rejects.toBeInstanceOf(StudyContextInvalidated)
    await Promise.resolve()
    expect(store.activeSession?.id).toBe(sessionB)
    expect(store.completedItems).toBe(0)
  })

  it('cleans a published session with captured authority before logout reset and never sends it twice', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
      .mockResolvedValueOnce(json({ ...session(sessionA, deckA, 'FLASHCARD'), endedAt: now, completedItems: 4 }))
    const auth = useAuthStore()
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    store.completedItems = 4
    auth.user = null
    auth.accessToken = null

    store.completeSessionOnUnload()

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetch).mock.calls[1]?.[1]).toMatchObject({ keepalive: true, credentials: 'omit' })
    expect(new Headers(vi.mocked(fetch).mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer token-a')
    expect(bodyAt(1)).toEqual({ completedItems: 4 })
    expect(store.activeSession).toBeNull()
    expect(store.completedItems).toBe(0)
  })
})
