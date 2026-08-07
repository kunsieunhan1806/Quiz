import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test'
import type { ExamAttemptResponse, ExamResultResponse } from '@hanzi/shared'
import { randomUUID } from 'node:crypto'
import { testClockFetch } from './test-clock.js'

test.describe.configure({ mode: 'serial' })

const appOrigin = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8080'
const password = 'Hanzi-e2e-exam-password-2026'
const standardStartKey = '71000000-0000-4000-8000-000000000001'
const offlineStartKey = '71000000-0000-4000-8000-000000000002'
const expiryStartKey = '71000000-0000-4000-8000-000000000003'
const lifecycleStartKey = '71000000-0000-4000-8000-000000000004'
const testClockSecret = 'hanzi-e2e-clock-gate-2026-isolated-only-8f4d2c'
const hiddenQuestionFields = ['correctOptionId', 'explanation', 'isCorrect', 'sourceCardId', 'speechText'] as const

type AuthResponse = {
  accessToken: string
  user: { id: string; email: string; displayName: string }
}

type SpeechEvent =
  | { kind: 'play-response'; ordinal: number; playCount: number; key: string }
  | { kind: 'speech'; text: string; lang: string; rate: number }
  | { kind: 'cancel' }

let context: BrowserContext
let page: Page
let learner: AuthResponse
let externalRequests: string[] = []

function bearer(accessToken: string): Record<string, string> {
  return { authorization: `Bearer ${accessToken}` }
}

function parseJson<T>(raw: string): T {
  return JSON.parse(raw) as T
}

function assertNoHiddenFields(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => { assertNoHiddenFields(entry, `${path}[${index}]`) })
    return
  }
  if (typeof value !== 'object' || value === null) return
  for (const [key, entry] of Object.entries(value)) {
    expect(hiddenQuestionFields, `hidden exam field at ${path}.${key}`).not.toContain(key)
    assertNoHiddenFields(entry, `${path}.${key}`)
  }
}

function assertRawPreSubmitSafe(rawPayloads: readonly string[], html: string): void {
  for (const raw of rawPayloads) assertNoHiddenFields(parseJson<unknown>(raw))
  for (const field of hiddenQuestionFields) {
    expect(html, `pre-submit HTML must not contain ${field}`).not.toContain(field)
  }
}

async function installSpeechStub(target: BrowserContext): Promise<void> {
  await target.addInitScript(() => {
    type MutableWindow = Window & typeof globalThis & { __examSpeechEvents: SpeechEvent[] }
    const mutableWindow = window as MutableWindow
    mutableWindow.__examSpeechEvents = []
    class DeterministicUtterance {
      lang = ''
      rate = 1
      voice: SpeechSynthesisVoice | null = null
      constructor(readonly text: string) {}
    }
    const voice = { lang: 'zh-CN', name: 'Deterministic E2E voice' } as SpeechSynthesisVoice
    const listeners = new Set<EventListener>()
    const synthesis = {
      cancel: () => { mutableWindow.__examSpeechEvents.push({ kind: 'cancel' }) },
      speak: (utterance: DeterministicUtterance) => {
        mutableWindow.__examSpeechEvents.push({
          kind: 'speech', text: utterance.text, lang: utterance.lang, rate: utterance.rate,
        })
      },
      getVoices: () => [voice],
      addEventListener: (_type: string, listener: EventListener) => { listeners.add(listener) },
      removeEventListener: (_type: string, listener: EventListener) => { listeners.delete(listener) },
    }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: DeterministicUtterance })
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synthesis })
  })
}

function observeLocalRequests(target: Page): void {
  externalRequests = []
  target.on('request', (request) => {
    if (new URL(request.url()).origin !== appOrigin) externalRequests.push(request.url())
  })
  void target.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin !== appOrigin) {
      externalRequests.push(route.request().url())
      await route.abort('blockedbyclient')
      return
    }
    await route.continue()
  })
}

async function seedStartOperation(startKey: string, questionCount: 10 | 20): Promise<void> {
  await page.evaluate(({ userId, key, count }) => {
    localStorage.setItem(`hanzi:exam-ops:${userId}:new`, JSON.stringify({
      version: 1,
      operations: [{
        kind: 'START',
        body: { hskLevel: 'HSK1', questionCount: count },
        idempotencyKey: key,
        createdAt: '2026-08-07T00:00:00.000Z',
      }],
    }))
  }, { userId: learner.user.id, key: startKey, count: questionCount })
}

async function startExam(startKey: string, questionCount: 10 | 20 = 10): Promise<{
  attempt: ExamAttemptResponse
  raw: string
}> {
  await page.goto('/exams')
  await expect(page.getByTestId('exam-setup-page')).toBeVisible()
  await seedStartOperation(startKey, questionCount)
  if (questionCount === 20) await page.getByLabel('20 câu · 20 phút').check()
  const responsePromise = page.waitForResponse((response) => (
    new URL(response.url()).pathname === '/api/v1/exams' && response.request().method() === 'POST'
  ))
  await page.getByTestId('start-exam').click()
  const response = await responsePromise
  const raw = await response.text()
  expect(response.status(), raw).toBe(201)
  expect(response.request().headers()['idempotency-key']).toBe(startKey)
  const attempt = parseJson<ExamAttemptResponse>(raw)
  expect(attempt).toMatchObject({ hskLevel: 'HSK1', questionCount, status: 'IN_PROGRESS' })
  expect(attempt.questions).toHaveLength(questionCount)
  await expect(page).toHaveURL(new RegExp(`/exams/${attempt.attemptId}$`))
  await expect(page.getByTestId('exam-content')).toBeVisible()
  return { attempt, raw }
}

async function answerCurrentQuestion(questionIndex: number): Promise<string> {
  const responsePromise = page.waitForResponse((response) => (
    new URL(response.url()).pathname.endsWith(`/answers/${questionIndex}`)
    && response.request().method() === 'PUT'
  ))
  await page.getByTestId('question-option-0').click()
  const response = await responsePromise
  const raw = await response.text()
  expect(response.status(), raw).toBe(200)
  await expect(page.getByTestId('question-status')).toHaveText('Đã lưu')
  return raw
}

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ baseURL: appOrigin })
  await installSpeechStub(context)
  const suffix = randomUUID().slice(0, 12)
  const response = await context.request.post('/api/v1/auth/register', {
    data: {
      displayName: `Exam learner ${suffix}`,
      email: `exam-${suffix}@example.test`,
      password,
    },
  })
  const raw = await response.text()
  expect(response.status(), raw).toBe(201)
  learner = parseJson<AuthResponse>(raw)
  page = await context.newPage()
  observeLocalRequests(page)
})

test.afterAll(async () => {
  await context?.close()
})

test('completes a private HSK1 exam with idempotent two-play speech and exact scores', async () => {
  const preSubmitRaw: string[] = []
  const { attempt, raw: startRaw } = await startExam(standardStartKey)
  preSubmitRaw.push(startRaw)

  const getResponse = await context.request.get(`/api/v1/exams/${attempt.attemptId}`, {
    headers: bearer(learner.accessToken),
  })
  const getRaw = await getResponse.text()
  expect(getResponse.status(), getRaw).toBe(200)
  preSubmitRaw.push(getRaw)

  const playKeys: string[] = []
  let playOrdinal = 0
  await page.route(`**/api/v1/exams/${attempt.attemptId}/questions/0/play`, async (route) => {
    playOrdinal += 1
    const key = route.request().headers()['idempotency-key'] ?? ''
    playKeys.push(key)
    const response = await route.fetch()
    const body = await response.text()
    const playCount = (parseJson<{ playCount?: unknown }>(body)).playCount
    expect(response.status(), body).toBe(200)
    expect(typeof playCount).toBe('number')
    await page.evaluate(({ ordinal, count, idempotencyKey }) => {
      const target = window as Window & typeof globalThis & { __examSpeechEvents: SpeechEvent[] }
      target.__examSpeechEvents.push({
        kind: 'play-response', ordinal, playCount: count as number, key: idempotencyKey,
      })
    }, { ordinal: playOrdinal, count: playCount, idempotencyKey: key })
    if (playOrdinal === 1) await route.abort('connectionfailed')
    else await route.fulfill({ response, body })
  })

  await page.getByTestId('play-question').click()
  await expect(page.getByRole('alert')).toContainText('Không thể kết nối đến máy chủ')
  await page.getByTestId('play-question').click()
  await expect(page.getByTestId('play-count')).toHaveText('Đã nghe 1 / 2 lượt')
  await page.getByTestId('play-question').click()
  await expect(page.getByTestId('play-count')).toHaveText('Đã nghe 2 / 2 lượt')
  await expect(page.getByTestId('play-question')).toBeDisabled()

  expect(playKeys).toHaveLength(3)
  expect(playKeys[0]).toBe(playKeys[1])
  expect(playKeys[2]).not.toBe(playKeys[1])
  const ordered = (await page.evaluate(() => (
    (window as Window & typeof globalThis & { __examSpeechEvents: SpeechEvent[] }).__examSpeechEvents
  ))).filter((event) => event.kind !== 'cancel')
  expect(ordered.map((event) => event.kind)).toEqual([
    'play-response', 'play-response', 'speech', 'play-response', 'speech',
  ])
  expect(ordered.filter((event) => event.kind === 'play-response').map((event) => event.playCount)).toEqual([1, 1, 2])
  expect(ordered.filter((event) => event.kind === 'speech')).toEqual([
    expect.objectContaining({ lang: 'zh-CN', rate: 0.85 }),
    expect.objectContaining({ lang: 'zh-CN', rate: 0.85 }),
  ])

  const speechCountBeforeRejectedThird = ordered.filter((event) => event.kind === 'speech').length
  const rejectedThird = await context.request.post(
    `/api/v1/exams/${attempt.attemptId}/questions/0/play`,
    {
      headers: {
        ...bearer(learner.accessToken),
        'idempotency-key': '71000000-0000-4000-8000-000000000099',
      },
      data: {},
    },
  )
  expect(rejectedThird.status(), await rejectedThird.text()).toBe(409)
  expect(await page.evaluate(() => (
    (window as Window & typeof globalThis & { __examSpeechEvents: SpeechEvent[] })
      .__examSpeechEvents.filter((event) => event.kind === 'speech').length
  ))).toBe(speechCountBeforeRejectedThird)

  for (let index = 0; index < attempt.questions.length; index += 1) {
    preSubmitRaw.push(await answerCurrentQuestion(index))
    await expect(page.getByText('Đáp án đúng', { exact: true })).toHaveCount(0)
    await expect(page.getByText(/^(Đúng|Chưa đúng)$/)).toHaveCount(0)
    if (index < attempt.questions.length - 1) await page.getByTestId('next-question').click()
  }
  const preSubmitHtml = await page.content()
  assertRawPreSubmitSafe(preSubmitRaw, preSubmitHtml)

  const submitPromise = page.waitForResponse((response) => (
    new URL(response.url()).pathname === `/api/v1/exams/${attempt.attemptId}/submit`
    && response.request().method() === 'POST'
  ))
  await page.getByTestId('open-submit').click()
  await page.getByTestId('confirm-submit').click()
  const submitResponse = await submitPromise
  const submitRaw = await submitResponse.text()
  expect(submitResponse.status(), submitRaw).toBe(200)
  const result = parseJson<ExamResultResponse>(submitRaw)
  await expect(page).toHaveURL(new RegExp(`/exams/${attempt.attemptId}/result$`))

  const listening = result.questions.filter((question) => question.section === 'LISTENING')
  const reading = result.questions.filter((question) => question.section === 'READING')
  const percent = (questions: typeof result.questions): number => (
    Math.round((questions.filter((question) => question.isCorrect).length / questions.length) * 100)
  )
  expect(result).toMatchObject({
    attemptId: attempt.attemptId,
    status: 'SUBMITTED',
    totalScore: percent(result.questions),
    listeningScore: percent(listening),
    readingScore: percent(reading),
  })
  expect(listening).toHaveLength(5)
  expect(reading).toHaveLength(5)
  expect(result.questions.every((question) => question.explanation.trim().length > 0)).toBe(true)
  for (const explanation of new Set(result.questions.map((question) => question.explanation))) {
    for (const rawPayload of preSubmitRaw) expect(rawPayload).not.toContain(explanation)
    expect(preSubmitHtml).not.toContain(explanation)
  }
  await expect(page.getByTestId('result-total-score')).toHaveText(`${result.totalScore}%`)
  await expect(page.getByTestId('result-listening-score')).toHaveText(`${result.listeningScore}%`)
  await expect(page.getByTestId('result-reading-score')).toHaveText(`${result.readingScore}%`)
  await expect(page.locator('[data-testid^="result-question-"]')).toHaveCount(10)
  await expect(page.locator('.exam-result__explanation')).toHaveCount(10)
  expect(externalRequests, 'exam E2E must not request any external origin').toEqual([])
})

test('coalesces a secret-free offline queue, reloads it for the same account, and flushes latest revisions in order', async () => {
  const { attempt } = await startExam(offlineStartKey)
  const firstQuestion = attempt.questions[0]!
  const secondQuestion = attempt.questions[1]!
  const firstLatestOption = firstQuestion.options[1]!.id
  const secondOption = secondQuestion.options[2]!.id
  let answersBlocked = true
  const flushed: Array<{
    questionIndex: number
    body: { selectedOptionId: string; revision: number }
    key: string
  }> = []
  const answerRoute = async (route: Route): Promise<void> => {
    const match = new URL(route.request().url()).pathname.match(/\/answers\/(\d+)$/)
    if (!match) {
      await route.continue()
      return
    }
    if (answersBlocked) {
      await route.abort('connectionfailed')
      return
    }
    flushed.push({
      questionIndex: Number(match[1]),
      body: route.request().postDataJSON() as { selectedOptionId: string; revision: number },
      key: route.request().headers()['idempotency-key'] ?? '',
    })
    await route.continue()
  }
  await page.route(`**/api/v1/exams/${attempt.attemptId}/answers/*`, answerRoute)

  try {
    await page.getByTestId('question-option-0').click()
    await expect(page.getByTestId('question-status')).toContainText('1 câu chưa đồng bộ')
    await page.getByTestId('question-option-1').click()
    await expect(page.getByTestId('question-status')).toContainText('1 câu chưa đồng bộ')
    await page.getByTestId('next-question').click()
    await page.getByTestId('question-option-2').click()
    await expect(page.getByTestId('question-status')).toContainText('2 câu chưa đồng bộ')

    const queueKey = `hanzi:exam-queue:${learner.user.id}:${attempt.attemptId}`
    const storedBeforeReload = await page.evaluate((key) => localStorage.getItem(key), queueKey)
    expect(storedBeforeReload).not.toBeNull()
    const queue = parseJson<{
      version: number
      entries: Array<{
        questionIndex: number
        selectedOptionId: string
        revision: number
        idempotencyKey: string
        queuedAt: string
      }>
    }>(storedBeforeReload!)
    expect(Object.keys(queue).sort()).toEqual(['entries', 'version'])
    for (const entry of queue.entries) {
      expect(Object.keys(entry).sort()).toEqual([
        'idempotencyKey', 'questionIndex', 'queuedAt', 'revision', 'selectedOptionId',
      ])
    }
    expect(queue).toEqual({
      version: 1,
      entries: [
        expect.objectContaining({ questionIndex: 0, selectedOptionId: firstLatestOption, revision: 2 }),
        expect.objectContaining({ questionIndex: 1, selectedOptionId: secondOption, revision: 1 }),
      ],
    })
    assertNoHiddenFields(queue)
    expect(storedBeforeReload!.toLowerCase()).not.toContain('authorization')
    expect(storedBeforeReload!.toLowerCase()).not.toContain('bearer')
    expect(storedBeforeReload).not.toContain(learner.accessToken)
    expect(storedBeforeReload).not.toContain(password)

    const resumePromise = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/v1/exams/${attempt.attemptId}`
      && response.request().method() === 'GET'
    ))
    await page.reload()
    const resumeResponse = await resumePromise
    expect(resumeResponse.status(), await resumeResponse.text()).toBe(200)
    await expect(page.getByTestId('exam-content')).toBeVisible()
    await expect(page.getByTestId('question-option-1')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('question-status')).toContainText('2 câu chưa đồng bộ')
    await page.getByTestId('next-question').click()
    await expect(page.getByTestId('question-option-2')).toHaveAttribute('aria-checked', 'true')

    answersBlocked = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(async () => page.evaluate((key) => localStorage.getItem(key), queueKey)).toBeNull()
    await expect(page.getByTestId('question-status')).toHaveText('Đã lưu')
    expect(flushed).toEqual([
      expect.objectContaining({
        questionIndex: 0,
        body: { selectedOptionId: firstLatestOption, revision: 2 },
        key: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
      expect.objectContaining({
        questionIndex: 1,
        body: { selectedOptionId: secondOption, revision: 1 },
        key: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    ])
    expect(flushed[0]!.key).not.toBe(flushed[1]!.key)

    const submitPromise = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/v1/exams/${attempt.attemptId}/submit`
      && response.request().method() === 'POST'
    ))
    await page.getByTestId('open-submit').click()
    await page.getByTestId('confirm-submit').click()
    const submitResponse = await submitPromise
    const submitRaw = await submitResponse.text()
    expect(submitResponse.status(), submitRaw).toBe(200)
    const result = parseJson<ExamResultResponse>(submitRaw)
    expect(result.questions[0]).toMatchObject({ selectedOptionId: firstLatestOption, revision: 2 })
    expect(result.questions[1]).toMatchObject({ selectedOptionId: secondOption, revision: 1 })
    await expect(page).toHaveURL(new RegExp(`/exams/${attempt.attemptId}/result$`))
    expect(externalRequests, 'offline exam E2E must not request any external origin').toEqual([])
  } finally {
    await page.unroute(`**/api/v1/exams/${attempt.attemptId}/answers/*`, answerRoute)
  }
})

test('expires once from a request-scoped clock and replays the canonical submit with fresh transport time', async () => {
  const startedAt = '2026-08-07T02:00:00.000Z'
  let browserNow = startedAt
  const transports: Array<{
    method: string
    path: string
    requestNow: string
    status: number
    serverNow: string | null
    body: unknown
    key: string
  }> = []
  const clockRoute = async (route: Route): Promise<void> => {
    const requestNow = browserNow
    const headers = {
      ...route.request().headers(),
      'x-hanzi-test-now': requestNow,
      'x-hanzi-test-clock-secret': testClockSecret,
    }
    const response = await route.fetch({ headers })
    const raw = await response.text()
    let body: unknown = null
    let serverNow: string | null = null
    try {
      body = parseJson<unknown>(raw)
      if (typeof body === 'object' && body !== null && 'serverNow' in body) {
        const candidate = (body as { serverNow?: unknown }).serverNow
        serverNow = typeof candidate === 'string' ? candidate : null
      }
    } catch {
      // The route still forwards non-JSON failures without exposing their raw bodies.
    }
    transports.push({
      method: route.request().method(),
      path: new URL(route.request().url()).pathname,
      requestNow,
      status: response.status(),
      serverNow,
      body,
      key: route.request().headers()['idempotency-key'] ?? '',
    })
    await route.fulfill({ response, body: raw })
  }
  await page.route('**/api/v1/exams**', clockRoute)

  try {
    const { attempt } = await startExam(expiryStartKey)
    expect(attempt.serverNow).toBe(startedAt)
    expect(attempt.expiresAt).toBe('2026-08-07T02:10:00.000Z')
    await expect(page.getByLabel('Thời gian còn lại')).toHaveText('10:00')

    browserNow = attempt.expiresAt
    await page.reload()
    await expect(page).toHaveURL(new RegExp(`/exams/${attempt.attemptId}/result$`))
    await expect(page.getByTestId('exam-result-page')).toBeVisible()
    await expect(page.getByText('Hết giờ', { exact: false })).toBeVisible()

    const submitTransports = transports.filter((entry) => (
      entry.method === 'POST' && entry.path === `/api/v1/exams/${attempt.attemptId}/submit`
    ))
    expect(submitTransports).toHaveLength(1)
    const autoSubmit = submitTransports[0]!
    expect(autoSubmit.status).toBe(200)
    expect(autoSubmit.serverNow).toBe(attempt.expiresAt)
    expect(autoSubmit.key).toMatch(/^[0-9a-f-]{36}$/)
    const autoResult = autoSubmit.body as ExamResultResponse
    expect(autoResult).toMatchObject({
      attemptId: attempt.attemptId,
      status: 'EXPIRED',
      finalizedAt: attempt.expiresAt,
      serverNow: attempt.expiresAt,
    })
    await expect(page.getByTestId('result-total-score')).toHaveText(`${autoResult.totalScore}%`)

    const replayTimes = ['2026-08-07T02:10:01.000Z', '2026-08-07T02:10:02.000Z'] as const
    const replayResults: ExamResultResponse[] = []
    for (const replayNow of replayTimes) {
      const response = await testClockFetch(
        context.request,
        `/api/v1/exams/${attempt.attemptId}/submit`,
        replayNow,
        {
          method: 'POST',
          headers: {
            ...bearer(learner.accessToken),
            'idempotency-key': autoSubmit.key,
          },
          data: {},
        },
      )
      const raw = await response.text()
      expect(response.status(), raw).toBe(200)
      const replay = parseJson<ExamResultResponse>(raw)
      expect(replay.serverNow).toBe(replayNow)
      replayResults.push(replay)
    }
    const canonical = (result: ExamResultResponse): Omit<ExamResultResponse, 'serverNow'> => {
      return Object.fromEntries(
        Object.entries(result).filter(([key]) => key !== 'serverNow'),
      ) as Omit<ExamResultResponse, 'serverNow'>
    }
    expect(canonical(replayResults[0]!)).toEqual(canonical(autoResult))
    expect(canonical(replayResults[1]!)).toEqual(canonical(autoResult))

    expect(transports.length).toBeGreaterThanOrEqual(3)
    for (const transport of transports) {
      expect(transport.serverNow, `${transport.method} ${transport.path}`).toBe(transport.requestNow)
    }
    expect(externalRequests, 'expiry exam E2E must not request any external origin').toEqual([])
  } finally {
    await page.unroute('**/api/v1/exams**', clockRoute)
  }
})

test('blocks no-speech starts and isolates queued state across route, logout, and account scopes', async ({ browser }) => {
  const { attempt } = await startExam(lifecycleStartKey)
  const currentOption = attempt.questions[0]!.options[0]!.id
  const foreignOption = attempt.questions[0]!.options[3]!.id
  const answerPattern = `**/api/v1/exams/${attempt.attemptId}/answers/*`
  const abortAnswer = async (route: Route): Promise<void> => { await route.abort('connectionfailed') }
  await page.route(answerPattern, abortAnswer)
  try {
    await page.getByTestId('question-option-0').click()
    await expect(page.getByTestId('question-status')).toContainText('1 câu chưa đồng bộ')
  } finally {
    await page.unroute(answerPattern, abortAnswer)
  }

  const realQueueKey = `hanzi:exam-queue:${learner.user.id}:${attempt.attemptId}`
  const foreignUserId = '72000000-0000-4000-8000-000000000001'
  const foreignQueueKey = `hanzi:exam-queue:${foreignUserId}:${attempt.attemptId}`
  const foreignQueue = JSON.stringify({
    version: 1,
    entries: [{
      questionIndex: 0,
      selectedOptionId: foreignOption,
      revision: 99,
      idempotencyKey: '72000000-0000-4000-8000-000000000002',
      queuedAt: '2026-08-07T02:30:00.000Z',
    }],
  })
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), {
    key: foreignQueueKey,
    value: foreignQueue,
  })

  const cancellationsBeforeRoute = await page.evaluate(() => (
    (window as Window & typeof globalThis & { __examSpeechEvents: SpeechEvent[] })
      .__examSpeechEvents.filter((event) => event.kind === 'cancel').length
  ))
  await page.getByRole('link', { name: 'Tổng quan', exact: true }).click()
  await expect(page).toHaveURL(/\/app$/)
  await expect(page.getByTestId('exam-page')).toHaveCount(0)
  expect(await page.evaluate(() => (
    (window as Window & typeof globalThis & { __examSpeechEvents: SpeechEvent[] })
      .__examSpeechEvents.filter((event) => event.kind === 'cancel').length
  ))).toBeGreaterThan(cancellationsBeforeRoute)

  const resumePromise = page.waitForResponse((response) => (
    new URL(response.url()).pathname === `/api/v1/exams/${attempt.attemptId}`
    && response.request().method() === 'GET'
  ))
  await page.goto(`/exams/${attempt.attemptId}`)
  const resumeResponse = await resumePromise
  expect(resumeResponse.status(), await resumeResponse.text()).toBe(200)
  await expect(page.getByTestId('exam-content')).toBeVisible()
  await expect(page.getByTestId('question-option-0')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('question-option-3')).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByTestId('question-status')).toContainText('1 câu chưa đồng bộ')
  expect(await page.evaluate((key) => localStorage.getItem(key), foreignQueueKey)).toBe(foreignQueue)

  const authenticatedState = await context.storageState()
  const noSpeechContext = await browser.newContext({ baseURL: appOrigin, storageState: authenticatedState })
  await noSpeechContext.addInitScript(() => {
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: undefined })
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: undefined })
  })
  const noSpeechPage = await noSpeechContext.newPage()
  const noSpeechExternal: string[] = []
  const startRequests: string[] = []
  noSpeechPage.on('request', (request) => {
    const url = new URL(request.url())
    if (url.origin !== appOrigin) noSpeechExternal.push(request.url())
    if (url.pathname === '/api/v1/exams' && request.method() === 'POST') startRequests.push(request.url())
  })
  await noSpeechPage.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin !== appOrigin) {
      noSpeechExternal.push(route.request().url())
      await route.abort('blockedbyclient')
      return
    }
    await route.continue()
  })
  try {
    await noSpeechPage.goto('/exams')
    await expect(noSpeechPage.getByTestId('speech-unavailable')).toContainText('Cần trình duyệt hỗ trợ')
    await expect(noSpeechPage.getByTestId('start-exam')).toBeDisabled()
    await noSpeechPage.getByTestId('start-exam').evaluate((button: HTMLButtonElement) => button.click())
    await noSpeechPage.waitForTimeout(100)
    expect(startRequests).toEqual([])
    expect(noSpeechExternal, 'no-speech exam E2E must not request any external origin').toEqual([])
  } finally {
    await noSpeechContext.close()
  }

  await page.getByRole('button', { name: 'Đăng xuất' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByTestId('exam-page')).toHaveCount(0)
  expect(await page.evaluate((key) => localStorage.getItem(key), realQueueKey)).toContain(currentOption)
  expect(await page.evaluate((key) => localStorage.getItem(key), foreignQueueKey)).toBe(foreignQueue)

  await page.goto(`/exams/${attempt.attemptId}?resume=e2e#question-1`)
  await expect(page).toHaveURL(/\/login\?/)
  const loginUrl = new URL(page.url())
  expect(loginUrl.searchParams.get('redirect')).toBe(`/exams/${attempt.attemptId}?resume=e2e#question-1`)
  await page.evaluate((key) => localStorage.removeItem(key), foreignQueueKey)
  expect(externalRequests, 'lifecycle exam E2E must not request any external origin').toEqual([])
})
