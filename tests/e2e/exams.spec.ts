import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test'
import type { AuthResponse, ExamAttemptResponse, ExamPlayResponse, ExamResultResponse } from '@hanzi/shared'
import { hsk1Starter } from '../../prisma/seed/hsk1-starter.js'
import {
  collectContainingStringOccurrences,
  hasPrivateDomSubstring,
  type DomStringOccurrence,
} from './exam-privacy.js'
import {
  assertE2ELoginRetryBudget,
  provisionExamTestAccounts,
  type E2ETestAccount,
} from './test-account.js'
import { testClockFetch, testClockHeaders } from './test-clock.js'

test.describe.configure({ mode: 'serial' })

const appOrigin = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8080'
const standardStartKey = '71000000-0000-4000-8000-000000000001'
const offlineStartKey = '71000000-0000-4000-8000-000000000002'
const expiryStartKey = '71000000-0000-4000-8000-000000000003'
const lifecycleStartKey = '71000000-0000-4000-8000-000000000004'
const hiddenQuestionFields = ['correctOptionId', 'explanation', 'isCorrect', 'sourceCardId', 'speechText'] as const
const sourceCardIds = hsk1Starter.map((card) => card.id)

type SpeechEvent =
  | { kind: 'play-response'; ordinal: number; playCount: number; speechText: string; key: string }
  | { kind: 'speech'; text: string; lang: string; rate: number }
  | { kind: 'cancel' }

let context: BrowserContext
let page: Page
let learner: AuthResponse
let primaryAccount: E2ETestAccount
let secondAccount: E2ETestAccount
let authBridge: AuthRefreshBridge
let externalRequests: string[] = []
let realLoginRequests = 0

function bearer(accessToken: string): Record<string, string> {
  return { authorization: `Bearer ${accessToken}` }
}

function parseJson<T>(raw: string): T {
  return JSON.parse(raw) as T
}

type AuthRefreshBridge = Readonly<{
  acceptValidatedLogin: (session: AuthResponse, account: E2ETestAccount) => void
  clear: () => void
  install: (target: BrowserContext) => Promise<void>
  mark: () => number
  rejectedMark: () => number
  rejectedSince: (mark: number) => number
  statusesSince: (mark: number) => readonly number[]
  assertNoBackendRefresh: (expectedRejectedVariants?: number) => void
}>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validatedLoginResponse(raw: string, account: E2ETestAccount): AuthResponse {
  let candidate: unknown
  try { candidate = parseJson<unknown>(raw) } catch { throw new Error('Real E2E login returned invalid JSON') }
  if (!isRecord(candidate) || Object.keys(candidate).sort().join(',') !== 'accessToken,user') {
    throw new Error('Real E2E login returned an invalid session shape')
  }
  if (typeof candidate.accessToken !== 'string' || candidate.accessToken.length === 0 || !isRecord(candidate.user)) {
    throw new Error('Real E2E login returned an invalid session shape')
  }
  if (Object.keys(candidate.user).sort().join(',') !== 'displayName,email,id,timezone') {
    throw new Error('Real E2E login returned an invalid user shape')
  }
  if (
    candidate.user.id !== account.id
    || candidate.user.email !== account.email
    || candidate.user.displayName !== account.displayName
    || typeof candidate.user.timezone !== 'string'
    || candidate.user.timezone.length === 0
  ) {
    throw new Error('Real E2E login returned the wrong account')
  }
  return candidate as AuthResponse
}

function createAuthRefreshBridge(allowedAccounts: readonly E2ETestAccount[]): AuthRefreshBridge {
  const refreshUrl = new URL('/api/v1/auth/refresh', appOrigin).href
  const refreshPath = new URL(refreshUrl).pathname
  const allowedAccountIds = new Set(allowedAccounts.map((account) => account.id))
  const statuses: number[] = []
  let activeSession: AuthResponse | null = null
  let refreshRequests = 0
  let bridgedRefreshRequests = 0
  let rejectedRefreshVariants = 0
  let backendRefreshResponses = 0
  const isRefreshFamily = (url: URL): boolean => (
    url.origin === appOrigin
    && (url.pathname === refreshPath || url.pathname.startsWith(`${refreshPath}/`))
  )

  return {
    acceptValidatedLogin: (session, account) => {
      if (!allowedAccountIds.has(account.id) || session.user.id !== account.id || session.user.email !== account.email) {
        throw new Error('Refusing an unvalidated E2E login session')
      }
      activeSession = session
    },
    clear: () => { activeSession = null },
    install: async (target) => {
      target.on('response', (response) => {
        if (
          isRefreshFamily(new URL(response.url()))
          && response.headers()['x-hanzi-e2e-auth-bridge'] !== '1'
        ) backendRefreshResponses += 1
      })
      await target.route((url) => isRefreshFamily(url), async (route) => {
        const request = route.request()
        if (request.url() !== refreshUrl || request.method() !== 'POST') {
          rejectedRefreshVariants += 1
          await route.abort('blockedbyclient')
          return
        }
        refreshRequests += 1
        const session = activeSession
        const status = session ? 200 : 401
        statuses.push(status)
        await route.fulfill({
          status,
          contentType: 'application/json',
          headers: { 'x-hanzi-e2e-auth-bridge': '1' },
          body: JSON.stringify(session ?? {
            error: {
              code: 'AUTH_REQUIRED',
              message: 'Authentication is required',
              details: null,
              requestId: '74000000-0000-4000-8000-000000000401',
            },
          }),
        })
        bridgedRefreshRequests += 1
      })
    },
    mark: () => statuses.length,
    rejectedMark: () => rejectedRefreshVariants,
    rejectedSince: (mark) => rejectedRefreshVariants - mark,
    statusesSince: (mark) => statuses.slice(mark),
    assertNoBackendRefresh: (expectedRejectedVariants = 0) => {
      expect(rejectedRefreshVariants).toBe(expectedRejectedVariants)
      expect(refreshRequests - bridgedRefreshRequests).toBe(0)
      expect(backendRefreshResponses).toBe(0)
    },
  }
}

async function expectBridgedStatuses(
  bridge: AuthRefreshBridge,
  mark: number,
  expected: readonly number[],
): Promise<void> {
  await expect.poll(() => bridge.statusesSince(mark)).toEqual(expected)
}

function parseNestedJson(value: string): unknown | undefined {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try { return parseJson<unknown>(trimmed) } catch { return undefined }
}

function assertNoHiddenFields(value: unknown, path = '$', allowed = new Set<string>()): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => { assertNoHiddenFields(entry, `${path}[${index}]`, allowed) })
    return
  }
  if (typeof value === 'string') {
    const nested = parseNestedJson(value)
    if (nested !== undefined) assertNoHiddenFields(nested, `${path}<json>`, allowed)
    return
  }
  if (typeof value !== 'object' || value === null) return
  for (const [key, entry] of Object.entries(value)) {
    if (!allowed.has(key)) expect(hiddenQuestionFields, `hidden exam field at ${path}.${key}`).not.toContain(key)
    assertNoHiddenFields(entry, `${path}.${key}`, allowed)
  }
}

function assertRawPreSubmitSafe(rawPayloads: readonly string[], html: string): void {
  for (const raw of rawPayloads) {
    assertNoHiddenFields(parseJson<unknown>(raw))
    for (const field of hiddenQuestionFields) expect(raw, `pre-submit response must not contain ${field}`).not.toContain(field)
  }
  for (const field of hiddenQuestionFields) {
    expect(html, `pre-submit HTML must not contain ${field}`).not.toContain(field)
  }
}

function assertRevealedValuesWerePrivate(
  rawPayloads: readonly string[],
  html: string,
  domStrings: readonly DomStringOccurrence[],
  result: ExamResultResponse,
): void {
  const parsed = rawPayloads.map((raw) => parseJson<unknown>(raw))
  const alwaysPrivateValues = new Set([
    ...sourceCardIds,
    ...result.questions.map((question) => question.explanation),
  ])
  for (const value of alwaysPrivateValues) {
    for (const payload of parsed) {
      expect(
        collectContainingStringOccurrences(payload, value),
        `hidden value ${JSON.stringify(value)} leaked before submit`,
      ).toEqual([])
    }
    expect(html, `hidden value ${JSON.stringify(value)} leaked into pre-submit HTML`).not.toContain(value)
    expect(
      domStrings.filter((occurrence) => occurrence.value.includes(value)),
      `hidden value ${JSON.stringify(value)} leaked into a pre-submit DOM scalar`,
    ).toEqual([])
  }

  // A listening source can independently be a public distractor in another
  // question. Its lexical text may therefore occur, but only in a public
  // prompt/option slot—not in a transcript-bearing or serialized hidden field.
  // A short source can also be contained in a longer public option (for example,
  // 有 inside 没有), so containment must be checked with the same path rules.
  for (const speechText of new Set(result.questions.flatMap((question) => question.speechText ? [question.speechText] : []))) {
    for (const payload of parsed) {
      const occurrences = collectContainingStringOccurrences(payload, speechText)
      expect(occurrences.every(({ path }) => (
        /\.questions\[\d+\]\.options\[\d+\]\.text$/u.test(path)
        || /\.questions\[\d+\]\.promptVi$/u.test(path)
      )), `speech text acquired a private pre-submit path: ${occurrences.map(({ path }) => path).join(', ')}`).toBe(true)
    }
    expect(
      hasPrivateDomSubstring(domStrings, speechText),
      `hidden speech text ${JSON.stringify(speechText)} leaked outside public prompt/option DOM text`,
    ).toBe(false)
  }

  // Correct option UUIDs are necessarily present as opaque public option IDs (and
  // sometimes as the learner's selectedOptionId). They must never acquire a
  // correctness-bearing path before finalization, including in nested JSON strings.
  for (const correctOptionId of new Set(result.questions.map((question) => question.correctOptionId))) {
    for (const payload of parsed) {
      const occurrences = collectContainingStringOccurrences(payload, correctOptionId)
      expect(occurrences.every(({ path, value }) => (
        value === correctOptionId
        && (
          /\.questions\[\d+\]\.options\[\d+\]\.id$/u.test(path)
          || /\.selectedOptionId$/u.test(path)
        )
      )), `correct option acquired a semantic pre-submit path: ${occurrences.map(({ path }) => path).join(', ')}`).toBe(true)
    }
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
    await route.fallback()
  })
}

async function capturePreSubmitDomStrings(target: Page): Promise<DomStringOccurrence[]> {
  return target.evaluate(() => {
    const output: DomStringOccurrence[] = []
    const nodePath = (node: Node): string => {
      const segments: string[] = []
      let current: Node | null = node
      while (current && current !== document) {
        const parent: Node | null = current.parentNode
        const index = parent ? Array.from(parent.childNodes).indexOf(current) : 0
        segments.push(`${current.nodeType === Node.TEXT_NODE ? '#text' : (current as Element).tagName.toLowerCase()}[${index}]`)
        current = parent
      }
      return `$.${segments.reverse().join('.')}`
    }
    const publicTextNode = (node: Node): boolean => {
      const parent = node.parentElement
      if (!parent) return false
      if (parent.closest('[data-testid^="question-option-"]')) return true
      const heading = parent.closest('h2')
      return Boolean(heading?.closest('.exam-question'))
    }
    const walker = document.createTreeWalker(
      document.documentElement,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    )
    let current: Node | null = walker.currentNode
    while (current) {
      if (current.nodeType === Node.TEXT_NODE) {
        const value = current.nodeValue ?? ''
        if (value.length > 0) output.push({ path: nodePath(current), value, publicExamText: publicTextNode(current) })
      } else if (current instanceof Element) {
        for (const attribute of current.attributes) {
          output.push({
            path: `${nodePath(current)}.@${attribute.name}`,
            value: attribute.value,
            publicExamText: false,
          })
        }
      }
      current = walker.nextNode()
    }
    return output
  })
}

function recordRealLoginRequest(): void {
  realLoginRequests += 1
  expect(realLoginRequests, 'exam suite exceeded its retry-safe real-login budget').toBeLessThanOrEqual(2)
}

async function loginThroughApi(
  target: BrowserContext,
  account: E2ETestAccount,
  bridge: AuthRefreshBridge,
): Promise<AuthResponse> {
  recordRealLoginRequest()
  const response = await target.request.post('/api/v1/auth/login', {
    data: { email: account.email, password: account.password },
  })
  const raw = await response.text()
  expect(response.status(), raw).toBe(200)
  expect(response.headers()['x-hanzi-e2e-auth-bridge']).toBeUndefined()
  const session = validatedLoginResponse(raw, account)
  bridge.acceptValidatedLogin(session, account)
  return session
}

async function loginThroughPage(
  target: Page,
  account: E2ETestAccount,
  bridge: AuthRefreshBridge,
): Promise<AuthResponse> {
  recordRealLoginRequest()
  const loginUrl = new URL('/api/v1/auth/login', appOrigin).href
  const responsePromise = target.waitForResponse((response) => (
    response.url() === loginUrl
    && response.request().method() === 'POST'
  ))
  await target.getByLabel('Email').fill(account.email)
  await target.getByLabel('Mật khẩu').fill(account.password)
  await target.getByRole('button', { name: 'Đăng nhập', exact: true }).click()
  const response = await responsePromise
  const raw = await response.text()
  expect(response.status()).toBe(200)
  expect(response.headers()['x-hanzi-e2e-auth-bridge']).toBeUndefined()
  const session = validatedLoginResponse(raw, account)
  bridge.acceptValidatedLogin(session, account)
  return session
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
  const refreshMark = authBridge.mark()
  await page.goto('/exams')
  await expectBridgedStatuses(authBridge, refreshMark, [200])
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
  realLoginRequests = 0
  const [provisionedPrimary, alternateAccount] = provisionExamTestAccounts()
  primaryAccount = provisionedPrimary
  secondAccount = alternateAccount
  context = await browser.newContext({ baseURL: appOrigin })
  authBridge = createAuthRefreshBridge([primaryAccount, secondAccount])
  await authBridge.install(context)
  await installSpeechStub(context)
  learner = await loginThroughApi(context, primaryAccount, authBridge)
  page = await context.newPage()
  observeLocalRequests(page)
  const refreshMark = authBridge.mark()
  await page.goto('/exams')
  await expectBridgedStatuses(authBridge, refreshMark, [200])
  await expect(page.getByTestId('exam-setup-page')).toBeVisible()

  const rejectedMark = authBridge.rejectedMark()
  const rejected = await page.evaluate(async () => {
    try {
      await fetch('/api/v1/auth/refresh?hanzi-e2e-invalid=1', { method: 'POST' })
      return false
    } catch {
      return true
    }
  })
  expect(rejected).toBe(true)
  expect(authBridge.rejectedSince(rejectedMark)).toBe(1)
})

test.afterAll(async () => {
  try {
    expect(assertE2ELoginRetryBudget(realLoginRequests)).toBeLessThanOrEqual(5)
    authBridge?.assertNoBackendRefresh(1)
  } finally {
    await context?.close()
  }
})

test('completes a private HSK1 exam with idempotent two-play speech and exact scores', async () => {
  const preSubmitRaw: string[] = []
  const preSubmitDom: DomStringOccurrence[] = []
  const playRaw: string[] = []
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
    const playResponse = parseJson<ExamPlayResponse>(body)
    const { playCount, speechText } = playResponse
    expect(response.status(), body).toBe(200)
    expect(playCount).toBeGreaterThanOrEqual(1)
    expect(speechText.length).toBeGreaterThan(0)
    playRaw.push(body)
    await page.evaluate(({ ordinal, count, text, idempotencyKey }) => {
      const target = window as Window & typeof globalThis & { __examSpeechEvents: SpeechEvent[] }
      target.__examSpeechEvents.push({
        kind: 'play-response', ordinal, playCount: count, speechText: text, key: idempotencyKey,
      })
    }, { ordinal: playOrdinal, count: playCount, text: speechText, idempotencyKey: key })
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
  const successfulPlayResponses = ordered.filter((event): event is Extract<SpeechEvent, { kind: 'play-response' }> => (
    event.kind === 'play-response' && event.ordinal > 1
  ))
  const spoken = ordered.filter((event): event is Extract<SpeechEvent, { kind: 'speech' }> => event.kind === 'speech')
  expect(spoken).toEqual([
    expect.objectContaining({ lang: 'zh-CN', rate: 0.85 }),
    expect.objectContaining({ lang: 'zh-CN', rate: 0.85 }),
  ])
  expect(spoken.map((event) => event.text)).toEqual(successfulPlayResponses.map((event) => event.speechText))
  expect(successfulPlayResponses[0]!.key).toBe(playKeys[1])
  expect(successfulPlayResponses[1]!.key).toBe(playKeys[2])
  expect(ordered[0]).toMatchObject({ kind: 'play-response', speechText: successfulPlayResponses[0]!.speechText })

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
    preSubmitDom.push(...await capturePreSubmitDomStrings(page))
    if (index < attempt.questions.length - 1) await page.getByTestId('next-question').click()
  }
  const preSubmitHtml = await page.content()
  assertRawPreSubmitSafe(preSubmitRaw, preSubmitHtml)
  for (const raw of playRaw) assertNoHiddenFields(parseJson<unknown>(raw), '$play', new Set(['speechText']))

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
    Math.round((questions.filter((question) => question.selectedOptionId === question.correctOptionId).length / questions.length) * 100)
  )
  for (const question of result.questions) {
    expect(question.isCorrect, `question ${question.index} correctness`).toBe(
      question.selectedOptionId === question.correctOptionId,
    )
  }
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
  assertRevealedValuesWerePrivate(preSubmitRaw, preSubmitHtml, preSubmitDom, result)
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
    expect(storedBeforeReload).not.toContain(primaryAccount.password)

    const resumePromise = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/v1/exams/${attempt.attemptId}`
      && response.request().method() === 'GET'
    ))
    const refreshMark = authBridge.mark()
    await page.reload()
    await expectBridgedStatuses(authBridge, refreshMark, [200])
    const resumeResponse = await resumePromise
    expect(resumeResponse.status(), await resumeResponse.text()).toBe(200)
    expect(new URL(page.url()).pathname).toBe(`/exams/${attempt.attemptId}`)
    expect(new URL(page.url()).search).toBe('')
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
    if (!page.isClosed()) await page.unroute(`**/api/v1/exams/${attempt.attemptId}/answers/*`, answerRoute)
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
    const headers = testClockHeaders(requestNow, route.request().headers())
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
    const refreshMark = authBridge.mark()
    await page.reload()
    await expectBridgedStatuses(authBridge, refreshMark, [200])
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
  const primaryQueue = await page.evaluate((key) => localStorage.getItem(key), realQueueKey)
  expect(primaryQueue).not.toBeNull()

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
  const primaryResumeMark = authBridge.mark()
  await page.goto(`/exams/${attempt.attemptId}`)
  await expectBridgedStatuses(authBridge, primaryResumeMark, [200])
  const resumeResponse = await resumePromise
  expect(resumeResponse.status(), await resumeResponse.text()).toBe(200)
  await expect(page.getByTestId('exam-content')).toBeVisible()
  await expect(page.getByTestId('question-option-0')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('question-option-3')).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByTestId('question-status')).toContainText('1 câu chưa đồng bộ')
  expect(await page.evaluate((key) => localStorage.getItem(key), realQueueKey)).toBe(primaryQueue)

  const noSpeechContext = await browser.newContext({ baseURL: appOrigin })
  const noSpeechAuthBridge = createAuthRefreshBridge([primaryAccount, secondAccount])
  noSpeechAuthBridge.acceptValidatedLogin(learner, primaryAccount)
  await noSpeechAuthBridge.install(noSpeechContext)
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
    await route.fallback()
  })
  try {
    const signedInMark = noSpeechAuthBridge.mark()
    await noSpeechPage.goto('/exams')
    await expectBridgedStatuses(noSpeechAuthBridge, signedInMark, [200])
    await expect(noSpeechPage.getByTestId('speech-unavailable')).toContainText('Cần trình duyệt hỗ trợ')
    await expect(noSpeechPage.getByTestId('start-exam')).toBeDisabled()
    await noSpeechPage.getByTestId('start-exam').evaluate((button: HTMLButtonElement) => button.click())
    await noSpeechPage.waitForTimeout(100)
    expect(startRequests).toEqual([])
    expect(noSpeechExternal, 'no-speech exam E2E must not request any external origin').toEqual([])
  } finally {
    noSpeechAuthBridge.assertNoBackendRefresh()
    await noSpeechContext.close()
  }

  let releasePendingPlay = (): void => undefined
  let markPendingPlay = (): void => undefined
  const pendingPlaySeen = new Promise<void>((resolve) => { markPendingPlay = resolve })
  const pendingPlayGate = new Promise<void>((resolve) => { releasePendingPlay = resolve })
  const pendingPlayRoute = async (route: Route): Promise<void> => {
    markPendingPlay()
    await pendingPlayGate
    try { await route.continue() } catch { /* The account transition must abort this request. */ }
  }
  const pendingPlayPattern = `**/api/v1/exams/${attempt.attemptId}/questions/0/play`
  await page.route(pendingPlayPattern, pendingPlayRoute)
  const speechBeforeAccountSwitch = await page.evaluate(() => (
    (window as Window & typeof globalThis & { __examSpeechEvents: SpeechEvent[] })
      .__examSpeechEvents.filter((event) => event.kind === 'speech').length
  ))
  await page.getByTestId('play-question').click()
  await pendingPlaySeen

  try {
    authBridge.clear()
    await page.getByRole('button', { name: 'Đăng xuất' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByTestId('exam-page')).toHaveCount(0)
    expect(await page.evaluate((key) => localStorage.getItem(key), realQueueKey)).toBe(primaryQueue)

    await loginThroughPage(page, secondAccount, authBridge)
    await expect(page).toHaveURL(/\/app$/)
    await expect(page.getByTestId('layout-user')).toContainText(secondAccount.displayName)
  } finally {
    releasePendingPlay()
    await page.unroute(pendingPlayPattern, pendingPlayRoute)
  }

  await expect.poll(async () => page.evaluate(() => (
    (window as Window & typeof globalThis & { __examSpeechEvents: SpeechEvent[] })
      .__examSpeechEvents.filter((event) => event.kind === 'speech').length
  ))).toBe(speechBeforeAccountSwitch)
  expect(await page.evaluate((key) => localStorage.getItem(key), realQueueKey)).toBe(primaryQueue)

  const secondAccountSetupMark = authBridge.mark()
  await page.goto('/exams')
  await expectBridgedStatuses(authBridge, secondAccountSetupMark, [200])
  await expect(page.getByTestId('exam-setup-page')).toBeVisible()
  await expect(page.getByTestId('exam-content')).toHaveCount(0)
  expect(await page.content()).not.toContain(attempt.attemptId)
  expect(await page.content()).not.toContain(currentOption)
  expect(await page.evaluate((key) => localStorage.getItem(key), realQueueKey)).toBe(primaryQueue)

  const foreignAttemptResponse = page.waitForResponse((response) => (
    new URL(response.url()).pathname === `/api/v1/exams/${attempt.attemptId}`
    && response.request().method() === 'GET'
  ))
  const foreignAttemptMark = authBridge.mark()
  await page.goto(`/exams/${attempt.attemptId}`)
  await expectBridgedStatuses(authBridge, foreignAttemptMark, [200])
  expect((await foreignAttemptResponse).status()).toBe(404)
  await expect(page.getByTestId('exam-content')).toHaveCount(0)
  expect(await page.content()).not.toContain(currentOption)
  expect(await page.evaluate((key) => localStorage.getItem(key), realQueueKey)).toBe(primaryQueue)

  authBridge.clear()
  await page.getByRole('button', { name: 'Đăng xuất' }).click()
  const signedOutMark = authBridge.mark()
  await page.goto(`/exams/${attempt.attemptId}?resume=e2e#question-1`)
  await expectBridgedStatuses(authBridge, signedOutMark, [401])
  await expect(page).toHaveURL(/\/login\?/)
  const loginUrl = new URL(page.url())
  expect(loginUrl.searchParams.get('redirect')).toBe(`/exams/${attempt.attemptId}?resume=e2e#question-1`)
  await page.evaluate((key) => localStorage.removeItem(key), realQueueKey)
  expect(externalRequests, 'lifecycle exam E2E must not request any external origin').toEqual([])
})
