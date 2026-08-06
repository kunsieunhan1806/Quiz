import type {
  CreateDeckQuizResult,
  QuizAnswerResult,
  RateCardResult,
  StudyAttemptResult,
  StudySessionDto,
} from '@hanzi/shared'
import { createPinia, setActivePinia } from 'pinia'
import { watch } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../auth/auth.store'
import { StudyContextInvalidated, StudyInteractionPending, useStudyStore } from './study.store'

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

  afterEach(() => vi.unstubAllGlobals())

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

  it('locks a duplicate pending rating and increments completed items once', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
      .mockImplementationOnce(() => pending.promise)
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })

    const first = store.rateCard(cardA, { sessionId: sessionA, rating: 'GOOD' })
    const duplicate = store.rateCard(cardA, { sessionId: sessionA, rating: 'GOOD' })
    await expect(duplicate).rejects.toBeInstanceOf(StudyInteractionPending)
    expect(fetch).toHaveBeenCalledTimes(2)
    pending.resolve(json(rateResult('70000000-0000-4000-8000-000000000003', cardA)))
    await expect(first).resolves.toMatchObject({ cardId: cardA })

    expect(store.completedItems).toBe(1)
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

  it('reuses an answer key after failure, locks duplicate pending answers, and changes key for the next question', async () => {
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
    await expect(store.answerQuiz(input)).rejects.toBeInstanceOf(StudyInteractionPending)
    pending.resolve(json(answerResult))
    await retry
    await store.answerQuiz({ sessionId: sessionA, questionToken: tokenB, selectedOptionId: optionB })

    expect(keyAt(2)).toBe(keyAt(1))
    expect(keyAt(3)).not.toBe(keyAt(2))
    expect(store.completedItems).toBe(2)
  })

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
    vi.mocked(fetch).mockImplementationOnce(() => pending.promise)
    const auth = useAuthStore()
    const store = useStudyStore()

    const starting = store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    auth.user = userB
    auth.accessToken = 'token-b'
    pending.resolve(json(session(sessionA, deckA, 'FLASHCARD'), 201))

    await expect(starting).rejects.toBeInstanceOf(StudyContextInvalidated)
    expect(store.activeSession).toBeNull()
  })

  it('lets only the newest start-session request publish across inverted responses', async () => {
    const oldStart = deferred<Response>()
    const newStart = deferred<Response>()
    vi.mocked(fetch)
      .mockImplementationOnce(() => oldStart.promise)
      .mockImplementationOnce(() => newStart.promise)
    const store = useStudyStore()

    const oldRequest = store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    const newRequest = store.startSession({ mode: 'QUIZ', deckId: deckB })
    newStart.resolve(json(session(sessionB, deckB, 'QUIZ'), 201))
    await expect(newRequest).resolves.toMatchObject({ id: sessionB })
    oldStart.resolve(json(session(sessionA, deckA, 'FLASHCARD'), 201))
    await expect(oldRequest).rejects.toBeInstanceOf(StudyContextInvalidated)

    expect(store.activeSession?.id).toBe(sessionB)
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

  it('does not send unload completion after logout has synchronously reset the session', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(session(sessionA, deckA, 'FLASHCARD'), 201))
    const auth = useAuthStore()
    const store = useStudyStore()
    await store.startSession({ mode: 'FLASHCARD', deckId: deckA })
    auth.user = null
    auth.accessToken = null

    store.completeSessionOnUnload()

    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
