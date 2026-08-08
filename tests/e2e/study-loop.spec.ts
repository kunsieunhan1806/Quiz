import { expect, test, type APIRequestContext, type APIResponse, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { testClockFetch } from './test-clock.js'

test.describe.configure({ mode: 'serial' })

const officialDeckId = '00000000-0000-4000-8000-000000000001'
const password = 'Hanzi-e2e-study-password-2026'
const t0 = '2026-08-05T10:00:00.000Z'
const againDueAt = '2026-08-05T10:10:00.000Z'
const completedAt = '2026-08-05T10:11:00.000Z'
const replayedCompletionAt = '2026-08-05T10:12:00.000Z'
const goodDueAt = '2026-08-06T10:10:00.000Z'

type AuthResponse = {
  accessToken: string
  user: { id: string; email: string; displayName: string }
}

type StudySession = {
  id: string
  userId: string
  deckId: string | null
  mode: 'FLASHCARD' | 'QUIZ' | 'REVIEW' | 'WRITING'
  startedAt: string
  endedAt: string | null
  durationSeconds: number | null
  completedItems: number
}

type RateResult = {
  attemptId: string
  answeredAt: string
  cardId: string
  rating: 'AGAIN' | 'HARD' | 'GOOD' | 'EASY'
  dueAt: string
  intervalDays: number
  easeFactor: number
  repetitions: number
  lapses: number
}

type DueResponse = {
  serverNow: string
  items: Array<{
    deck: { id: string; title: string }
    card: { id: string; hanzi: string; pinyin: string; meaningVi: string }
    dueAt: string
    intervalDays: number
    easeFactor: number
    repetitions: number
    lapses: number
  }>
}

type QuizResult = {
  questions: Array<{
    questionId: string
    questionToken: string
    type: string
    prompt: string
    options: Array<{ id: string; label: string }>
  }>
}

type DashboardStats = {
  asOf: string
  dueCount: number
  currentStreak: number
  studiedMinutesLastSevenDays: number
  attemptsLastSevenDays: number
  accuracyPercent: number | null
  sevenDaySeries: Array<{ date: string; studiedMinutes: number; attempts: number }>
  recentDecks: Array<{ id: string; title: string; cardCount: number; dueCount: number; lastStudiedAt: string }>
}

function bearer(accessToken: string, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${accessToken}`, ...extra }
}

async function json<T>(response: APIResponse, expectedStatus = 200): Promise<T> {
  const body = await response.text()
  expect(response.status(), body).toBe(expectedStatus)
  return JSON.parse(body) as T
}

async function registerApi(request: APIRequestContext, label: string): Promise<AuthResponse & { password: string }> {
  const suffix = randomUUID().slice(0, 12)
  const email = `${label}-${suffix}@example.test`
  const response = await request.post('/api/v1/auth/register', {
    data: { email, password, displayName: `Learner ${label}` },
  })
  return { ...(await json<AuthResponse>(response, 201)), password }
}

async function clockJson<T>(
  request: APIRequestContext,
  url: string,
  now: string,
  accessToken: string,
  options: Parameters<APIRequestContext['fetch']>[1] = {},
  expectedStatus = 200,
): Promise<T> {
  const headers = { ...Object.fromEntries(new Headers(options.headers).entries()), ...bearer(accessToken) }
  return json<T>(await testClockFetch(request, url, now, { ...options, headers }), expectedStatus)
}

async function startSession(
  request: APIRequestContext,
  now: string,
  accessToken: string,
  mode: StudySession['mode'],
  deckId: string | null,
): Promise<StudySession> {
  return clockJson<StudySession>(request, '/api/v1/study/sessions', now, accessToken, {
    method: 'POST',
    data: { mode, deckId },
  }, 201)
}

test('persists the exact study schedule, idempotent retries, first close, quiz, and login reload', async ({ browser }) => {
  const context = await browser.newContext()
  const request = context.request
  try {
    const learner = await registerApi(request, 'study-loop')
    const accessToken = learner.accessToken
    const deck = await json<{
      id: string
      title: string
      cards: Array<{ id: string; hanzi: string; pinyin: string; meaningVi: string }>
    }>(await request.get(`/api/v1/decks/${officialDeckId}`, { headers: bearer(accessToken) }))
    expect(deck).toMatchObject({ id: officialDeckId, title: 'HSK 1 — Khởi đầu' })
    expect(deck.cards).toHaveLength(30)
    const card = deck.cards[0]!

    const initialStats = await clockJson<DashboardStats>(
      request, '/api/v1/users/me/stats', t0, accessToken,
    )
    expect(initialStats).toMatchObject({ attemptsLastSevenDays: 0, studiedMinutesLastSevenDays: 0 })

    const flashcard = await startSession(request, t0, accessToken, 'FLASHCARD', officialDeckId)
    expect(flashcard).toMatchObject({
      userId: learner.user.id,
      deckId: officialDeckId,
      mode: 'FLASHCARD',
      startedAt: t0,
      endedAt: null,
      durationSeconds: null,
      completedItems: 0,
    })

    const againKey = randomUUID()
    const again = await clockJson<RateResult>(
      request,
      `/api/v1/review/${card.id}/rate`,
      t0,
      accessToken,
      {
        method: 'POST',
        headers: { 'idempotency-key': againKey },
        data: { sessionId: flashcard.id, rating: 'AGAIN' },
      },
    )
    expect(again).toEqual({
      attemptId: expect.any(String),
      answeredAt: t0,
      cardId: card.id,
      rating: 'AGAIN',
      dueAt: againDueAt,
      intervalDays: 0,
      easeFactor: 2.3,
      repetitions: 0,
      lapses: 1,
    })

    const review = await startSession(request, againDueAt, accessToken, 'REVIEW', null)
    expect(review).toMatchObject({
      userId: learner.user.id,
      deckId: null,
      mode: 'REVIEW',
      startedAt: againDueAt,
      endedAt: null,
    })
    expect(new Set([flashcard.id, review.id]).size).toBe(2)

    const dueAtTenMinutes = await clockJson<DueResponse>(
      request, '/api/v1/review/due?limit=100', againDueAt, accessToken,
    )
    expect(dueAtTenMinutes.serverNow).toBe(againDueAt)
    expect(dueAtTenMinutes.items).toEqual([
      expect.objectContaining({
        deck: { id: officialDeckId, title: 'HSK 1 — Khởi đầu' },
        card: expect.objectContaining({ id: card.id }),
        dueAt: againDueAt,
        intervalDays: 0,
        easeFactor: 2.3,
        repetitions: 0,
        lapses: 1,
      }),
    ])

    const goodKey = randomUUID()
    const goodRequest = {
      method: 'POST',
      headers: { 'idempotency-key': goodKey },
      data: { sessionId: review.id, rating: 'GOOD' },
    } as const
    const good = await clockJson<RateResult>(
      request, `/api/v1/review/${card.id}/rate`, againDueAt, accessToken, goodRequest,
    )
    expect(good).toEqual({
      attemptId: expect.any(String),
      answeredAt: againDueAt,
      cardId: card.id,
      rating: 'GOOD',
      dueAt: goodDueAt,
      intervalDays: 1,
      easeFactor: 2.3,
      repetitions: 1,
      lapses: 1,
    })

    const goodReplay = await clockJson<RateResult>(
      request, `/api/v1/review/${card.id}/rate`, againDueAt, accessToken, goodRequest,
    )
    expect(goodReplay).toEqual(good)

    const changed = await clockJson<{ error: { code: string; message: string; details: null; requestId: string } }>(
      request,
      `/api/v1/review/${card.id}/rate`,
      againDueAt,
      accessToken,
      {
        method: 'POST',
        headers: { 'idempotency-key': goodKey },
        data: { sessionId: review.id, rating: 'HARD' },
      },
      409,
    )
    expect(changed.error).toEqual({
      code: 'IDEMPOTENCY_CONFLICT',
      details: null,
      message: expect.any(String),
      requestId: expect.any(String),
    })

    const afterReplay = await clockJson<DashboardStats>(
      request, '/api/v1/users/me/stats', againDueAt, accessToken,
    )
    expect(afterReplay).toMatchObject({
      attemptsLastSevenDays: 2,
      studiedMinutesLastSevenDays: 0,
      dueCount: 0,
      currentStreak: 1,
    })
    expect(afterReplay.sevenDaySeries.reduce((sum, point) => sum + point.attempts, 0)).toBe(2)

    const firstClose = await clockJson<StudySession>(
      request,
      `/api/v1/study/sessions/${flashcard.id}/complete`,
      completedAt,
      accessToken,
      { method: 'POST', data: { completedItems: 1 } },
    )
    expect(firstClose).toEqual({
      ...flashcard,
      endedAt: completedAt,
      durationSeconds: 660,
      completedItems: 1,
    })
    const duplicateClose = await clockJson<StudySession>(
      request,
      `/api/v1/study/sessions/${flashcard.id}/complete`,
      replayedCompletionAt,
      accessToken,
      { method: 'POST', data: { completedItems: 99 } },
    )
    expect(duplicateClose).toEqual(firstClose)

    const afterDuplicateClose = await clockJson<DashboardStats>(
      request, '/api/v1/users/me/stats', replayedCompletionAt, accessToken,
    )
    expect(afterDuplicateClose.studiedMinutesLastSevenDays).toBe(11)
    expect(afterDuplicateClose.sevenDaySeries.reduce((sum, point) => sum + point.studiedMinutes, 0)).toBe(11)
    expect(afterDuplicateClose.attemptsLastSevenDays).toBe(2)

    const quizSession = await startSession(request, replayedCompletionAt, accessToken, 'QUIZ', officialDeckId)
    expect(quizSession).toMatchObject({
      deckId: officialDeckId,
      mode: 'QUIZ',
      startedAt: replayedCompletionAt,
      endedAt: null,
    })
    expect(new Set([flashcard.id, review.id, quizSession.id]).size).toBe(3)

    const issuanceKey = randomUUID()
    const issuanceBody = { deckId: officialDeckId, sessionId: quizSession.id, questionCount: 3 }
    const issuanceOptions = {
      method: 'POST',
      headers: bearer(accessToken, { 'idempotency-key': issuanceKey }),
      data: issuanceBody,
    } as const
    const lostIssuanceResponse = await testClockFetch(
      request, '/api/v1/study/quiz', replayedCompletionAt, issuanceOptions,
    )
    expect(lostIssuanceResponse.status()).toBe(200)
    const recoveredIssuanceResponse = await testClockFetch(
      request, '/api/v1/study/quiz', replayedCompletionAt, issuanceOptions,
    )
    const recoveredIssuance = await json<QuizResult>(recoveredIssuanceResponse)
    const originalIssuance = await json<QuizResult>(lostIssuanceResponse)
    expect(recoveredIssuance).toEqual(originalIssuance)
    expect(recoveredIssuance.questions).toHaveLength(3)
    for (const question of recoveredIssuance.questions) {
      expect(question.questionToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(question.options.length).toBeGreaterThanOrEqual(2)
    }

    const firstQuestion = recoveredIssuance.questions[0]!
    const quizAnswer = await clockJson<{
      attemptId: string
      answeredAt: string
      questionId: string
      isCorrect: boolean
      correctOptionId: string
      explanation: string
    }>(request, '/api/v1/study/quiz/answer', replayedCompletionAt, accessToken, {
      method: 'POST',
      headers: { 'idempotency-key': randomUUID() },
      data: {
        sessionId: quizSession.id,
        questionToken: firstQuestion.questionToken,
        selectedOptionId: firstQuestion.options[0]!.id,
      },
    })
    expect(quizAnswer).toMatchObject({
      attemptId: expect.any(String),
      answeredAt: replayedCompletionAt,
      questionId: firstQuestion.questionId,
      isCorrect: expect.any(Boolean),
      correctOptionId: expect.any(String),
      explanation: expect.any(String),
    })

    const beforeDue = new Date(new Date(goodDueAt).getTime() - 1).toISOString()
    const oneMillisecondEarly = await clockJson<DueResponse>(
      request, '/api/v1/review/due?limit=100', beforeDue, accessToken,
    )
    expect(oneMillisecondEarly.serverNow).toBe(beforeDue)
    expect(oneMillisecondEarly.items.map((item) => item.card.id)).not.toContain(card.id)

    const exactlyDue = await clockJson<DueResponse>(
      request, '/api/v1/review/due?limit=100', goodDueAt, accessToken,
    )
    expect(exactlyDue.serverNow).toBe(goodDueAt)
    expect(exactlyDue.items).toContainEqual(expect.objectContaining({
      deck: { id: officialDeckId, title: 'HSK 1 — Khởi đầu' },
      card: expect.objectContaining({ id: card.id }),
      dueAt: goodDueAt,
      intervalDays: 1,
      repetitions: 1,
      lapses: 1,
    }))

    const persisted = await clockJson<DashboardStats>(
      request, '/api/v1/users/me/stats', goodDueAt, accessToken,
    )
    expect(persisted).toMatchObject({
      asOf: goodDueAt,
      dueCount: 1,
      currentStreak: 1,
      studiedMinutesLastSevenDays: 11,
      attemptsLastSevenDays: 3,
    })
    expect(persisted.sevenDaySeries.reduce((sum, point) => sum + point.attempts, 0)).toBe(3)
    expect(persisted.sevenDaySeries.reduce((sum, point) => sum + point.studiedMinutes, 0)).toBe(11)
    expect(persisted.recentDecks).toContainEqual(expect.objectContaining({ id: officialDeckId }))

    const page = await context.newPage()
    const renewedSession = await test.step('reloads, logs out, and logs back in through the UI', async () => {
      await page.goto('/app')
      await expect(page.getByRole('heading', { name: `Chào ${learner.user.displayName}` })).toBeVisible()
      await page.reload()
      await expect(page.getByRole('heading', { name: `Chào ${learner.user.displayName}` })).toBeVisible()
      await page.getByRole('link', { name: 'Hồ sơ', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Hồ sơ của bạn' })).toBeVisible()
      await page.getByTestId('profile-logout').click({ noWaitAfter: true })
      await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible()
      expect(new URL(page.url()).pathname).toBe('/login')
      await page.getByLabel('Email').fill(learner.user.email)
      await page.getByLabel('Mật khẩu').fill(learner.password)
      const loginResponsePromise = page.waitForResponse((response) => (
        new URL(response.url()).pathname === '/api/v1/auth/login'
        && response.request().method() === 'POST'
      ))
      const [, loginResponse] = await Promise.all([
        page.waitForURL('**/app'),
        loginResponsePromise,
        page.getByRole('button', { name: 'Đăng nhập' }).click(),
      ])
      const loginBody = await loginResponse.text()
      expect(loginResponse.status(), loginBody).toBe(200)
      await expect(page.getByRole('heading', { name: `Chào ${learner.user.displayName}` })).toBeVisible()
      return JSON.parse(loginBody) as AuthResponse
    })

    await test.step('verifies the persisted state through the renewed session', async () => {
      const afterLogin = await clockJson<DashboardStats>(
        request, '/api/v1/users/me/stats', goodDueAt, renewedSession.accessToken,
      )
      expect(afterLogin).toMatchObject({
        dueCount: 1,
        studiedMinutesLastSevenDays: 11,
        attemptsLastSevenDays: 3,
      })
      expect((await clockJson<DueResponse>(
        request, '/api/v1/review/due?limit=100', goodDueAt, renewedSession.accessToken,
      )).items.map((item) => item.card.id)).toContain(card.id)
    })
  } finally {
    await Promise.allSettled([context.close()])
  }
})

test('keeps text study and attempt recording usable without browser speech synthesis', async ({ browser }) => {
  const context = await browser.newContext()
  await context.addInitScript(() => {
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: undefined })
  })
  const page = await context.newPage()
  try {
    const suffix = randomUUID().slice(0, 12)
    await registerUi(page, `Speech ${suffix}`, `speech-${suffix}@example.test`)
    await page.getByRole('link', { name: 'Khám phá', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Khám phá bộ thẻ' })).toBeVisible()
    await page.getByLabel('Tìm bộ thẻ').fill('HSK 1 — Khởi đầu')
    await page.getByRole('button', { name: 'Lọc bộ thẻ' }).click()
    await page.getByRole('link', { name: 'HSK 1 — Khởi đầu', exact: true }).click()
    await page.getByRole('button', { name: 'Học flashcard' }).click()
    await expect(page.getByRole('heading', { name: 'Học từng thẻ, nhớ thật lâu' })).toBeVisible()

    await page.getByTestId('speaker-button').click()
    await expect(page.getByTestId('study-status')).toContainText(
      'Trình duyệt chưa hỗ trợ phát âm tiếng Trung. Bạn vẫn có thể tiếp tục học bằng văn bản.',
    )

    await page.getByTestId('study-card-surface').click()
    await expect(page.getByTestId('revealed-heading')).toBeVisible()
    const savedAttempt = page.waitForResponse((response) => (
      response.url().endsWith('/api/v1/study/attempts') && response.request().method() === 'POST'
    ))
    await page.getByTestId('next-card').click()
    expect((await savedAttempt).status()).toBe(200)
    await expect(page.getByTestId('progress-copy')).toContainText('Thẻ 2 / 30')
  } finally {
    await context.close()
  }
})

test('redirects every protected learning route while leaving the official deck readable', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  try {
    for (const path of [
      `/study/${officialDeckId}/flashcards`,
      `/study/${officialDeckId}/quiz`,
      '/review',
      '/app',
      '/profile',
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible()
      const redirected = new URL(page.url())
      expect(redirected.pathname).toBe('/login')
      expect(redirected.searchParams.get('redirect')).toBe(path)
    }

    await page.goto(`/decks/${officialDeckId}`)
    await expect(page.getByRole('heading', { name: 'HSK 1 — Khởi đầu' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Danh sách thẻ' })).toContainText('你')
    await page.getByRole('button', { name: 'Học flashcard' }).click()
    await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible()
    const redirected = new URL(page.url())
    expect(redirected.pathname).toBe('/login')
    expect(redirected.searchParams.get('redirect')).toBe(`/study/${officialDeckId}/flashcards`)
  } finally {
    await context.close()
  }
})

async function registerUi(page: Page, displayName: string, email: string): Promise<void> {
  await page.goto('/register')
  await page.getByLabel('Tên hiển thị').fill(displayName)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Mật khẩu').fill(password)
  await Promise.all([
    page.waitForURL('**/app'),
    page.getByRole('button', { name: 'Tạo tài khoản' }).click(),
  ])
}
