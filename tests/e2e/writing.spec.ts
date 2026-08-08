import {
  extractCjkCharacters,
  validateHanziCharacterData,
  type CreateDeckAggregateInput,
  type DashboardStats,
  type DeckDetail,
  type HanziCharacterData,
} from '@hanzi/shared'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

test.describe.configure({ mode: 'serial' })
test.setTimeout(1_200_000)

const appOrigin = 'http://127.0.0.1:8080'
const officialDeckId = '00000000-0000-4000-8000-000000000001'
const officialWritingCharacters = [
  '你', '好', '谢', '再', '见', '请', '对', '不', '起', '没', '关', '系', '我', '他', '她',
  '是', '有', '人', '中', '国', '越', '南', '学', '生', '老', '师', '习', '汉', '语', '名',
  '字', '什', '么', '谁', '哪', '儿', '多', '少', '今', '天', '明', '喜', '欢', '朋', '友',
] as const
const officialWritingCharacterCount = officialWritingCharacters.length
const browserFetchTimeoutMs = 30_000
const password = 'Hanzi-e2e-writing-password-2026'
const writerPadding = 14

type AuthResponse = {
  accessToken: string
  user: { id: string; email: string; displayName: string }
}

type BrowserFetchInput = {
  accessToken?: string
  jsonBody?: unknown
  method?: 'GET' | 'POST'
  path: string
}

type BrowserFetchResult = {
  body: string
  contentType: string | null
  status: number
}

type ExpectedWritingEntry = {
  cardId: string
  character: string
}

let authenticatedContext: BrowserContext | null = null
let authenticatedPage: Page | null = null
let assertAuthenticatedLocalRequests: (() => void) | null = null
let unsupportedDeck: DeckDetail | null = null
let noCjkDeck: DeckDetail | null = null

function requireFixture<T>(fixture: T | null, label: string): T {
  if (fixture === null) throw new Error(`${label} was not prepared by the supported writing test`)
  return fixture
}

function assertExactWritingCoverage(actualCharacters: string[]): void {
  expect(actualCharacters.length, 'the writing queue must be non-vacuous').toBeGreaterThan(0)
  expect(actualCharacters).toHaveLength(officialWritingCharacterCount)
  expect(
    new Set(actualCharacters).size,
    'every supported writing character must be visited exactly once',
  ).toBe(officialWritingCharacterCount)
  expect(actualCharacters).toEqual([...officialWritingCharacters])
}

function parseExactDashboardCount(text: string): number {
  const normalized = text.trim()
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`Dashboard attempt count is not an exact integer: ${JSON.stringify(text)}`)
  }
  return Number(normalized)
}

test('exact writing coverage guard rejects a repeated character and a missing asset', () => {
  const faultyCharacters = [...officialWritingCharacters]
  faultyCharacters[faultyCharacters.length - 1] = faultyCharacters[0]
  expect(() => assertExactWritingCoverage(faultyCharacters)).toThrow()
})

test('exact dashboard count guard rejects substring lookalikes', () => {
  expect(parseExactDashboardCount('45')).toBe(officialWritingCharacterCount)
  expect(() => parseExactDashboardCount('145 lượt học')).toThrow()
})

async function fetchFromBrowser(page: Page, input: BrowserFetchInput): Promise<BrowserFetchResult> {
  return page.evaluate(async ({ request, timeoutMs }) => {
    const method = request.method ?? 'GET'
    const diagnostic = `${method} ${request.path} exceeded ${timeoutMs}ms`
    const controller = new AbortController()
    const timeoutId = window.setTimeout(() => {
      controller.abort(new DOMException(diagnostic, 'TimeoutError'))
    }, timeoutMs)
    try {
      const headers: Record<string, string> = {}
      if (request.accessToken) headers.authorization = `Bearer ${request.accessToken}`
      if (request.jsonBody !== undefined) headers['content-type'] = 'application/json'
      const response = await fetch(request.path, {
        method,
        headers,
        body: request.jsonBody === undefined ? undefined : JSON.stringify(request.jsonBody),
        signal: controller.signal,
      })
      return {
        body: await response.text(),
        contentType: response.headers.get('content-type'),
        status: response.status,
      }
    } catch (cause) {
      if (controller.signal.aborted) throw new Error(diagnostic, { cause })
      const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause)
      throw new Error(`${method} ${request.path} failed before ${timeoutMs}ms: ${detail}`, { cause })
    } finally {
      window.clearTimeout(timeoutId)
    }
  }, { request: input, timeoutMs: browserFetchTimeoutMs })
}

async function enforceLocalRequestOrigin(page: Page): Promise<() => void> {
  const externalRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== appOrigin) externalRequests.push(request.url())
  })
  await page.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin !== appOrigin) {
      externalRequests.push(route.request().url())
      await route.abort('blockedbyclient')
      return
    }
    await route.continue()
  })
  return () => expect(externalRequests, 'writing E2E must not request any external origin').toEqual([])
}

async function register(page: Page, label: string): Promise<AuthResponse> {
  const suffix = randomUUID().slice(0, 12)
  const emailLabel = label.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  const registration = page.waitForResponse((response) => (
    new URL(response.url()).pathname === '/api/v1/auth/register'
    && response.request().method() === 'POST'
  ), { timeout: 30_000 })
  await page.goto('/register')
  await page.getByLabel('Tên hiển thị').fill(`${label} ${suffix}`)
  await page.getByLabel('Email').fill(`${emailLabel}-${suffix}@example.test`)
  await page.getByLabel('Mật khẩu').fill(password)
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click()
  const response = await registration
  const body = await response.text()
  expect(response.status(), body).toBe(201)
  await expect(page).toHaveURL(/\/app$/, { timeout: 20_000 })
  return JSON.parse(body) as AuthResponse
}

async function loadDashboardStats(page: Page, accessToken: string): Promise<DashboardStats> {
  const result = await fetchFromBrowser(page, {
    accessToken,
    path: '/api/v1/users/me/stats',
  })
  expect(result.status, result.body).toBe(200)
  return JSON.parse(result.body) as DashboardStats
}

async function expectExactDashboardAttemptCount(page: Page, expectedCount: number): Promise<void> {
  const value = page.getByTestId('attempt-total').locator('strong')
  await expect(value).toHaveText(String(expectedCount))
  expect(parseExactDashboardCount(await value.innerText())).toBe(expectedCount)
}

async function loadDeck(
  page: Page,
  accessToken: string,
  deckId: string,
): Promise<DeckDetail> {
  const result = await fetchFromBrowser(page, {
    accessToken,
    path: `/api/v1/decks/${deckId}`,
  })
  expect(result.status, result.body).toBe(200)
  return JSON.parse(result.body) as DeckDetail
}

async function createDeck(
  page: Page,
  accessToken: string,
  input: CreateDeckAggregateInput,
): Promise<DeckDetail> {
  const result = await fetchFromBrowser(page, {
    accessToken,
    jsonBody: input,
    method: 'POST',
    path: '/api/v1/decks/aggregate',
  })
  expect(result.status, result.body).toBe(201)
  return JSON.parse(result.body) as DeckDetail
}

function createExpectedWritingQueue(deck: DeckDetail): ExpectedWritingEntry[] {
  const seen = new Set<string>()
  const queue: ExpectedWritingEntry[] = []
  for (const card of deck.cards) {
    for (const character of extractCjkCharacters(card.hanzi)) {
      if (seen.has(character)) continue
      seen.add(character)
      queue.push({ cardId: card.id, character })
    }
  }
  assertExactWritingCoverage(queue.map((entry) => entry.character))
  return queue
}

async function openOfficialDeck(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Khám phá', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Khám phá bộ thẻ' })).toBeVisible()
  await page.getByLabel('Tìm bộ thẻ').fill('HSK 1 — Khởi đầu')
  await page.getByRole('button', { name: 'Lọc bộ thẻ' }).click()
  await page.getByRole('link', { name: 'HSK 1 — Khởi đầu', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'HSK 1 — Khởi đầu' })).toBeVisible()
}

async function openOwnedDeck(page: Page, deck: DeckDetail): Promise<void> {
  await page.getByRole('link', { name: 'Bộ thẻ', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Bộ thẻ của tôi' })).toBeVisible()
  await page.getByRole('link', { name: deck.title, exact: true }).click()
  await expect(page.getByRole('heading', { name: deck.title })).toBeVisible()
}

async function loadLocalCharacterData(page: Page, character: string): Promise<HanziCharacterData> {
  const assetPath = `/hanzi-data/${encodeURIComponent(character)}.json`
  const result = await fetchFromBrowser(page, { path: assetPath })
  expect(result.status, result.body).toBe(200)
  expect(result.contentType).toContain('application/json')
  const data = validateHanziCharacterData(JSON.parse(result.body) as unknown, assetPath)
  expect(data.strokes.length, `${character} must have real local strokes`).toBeGreaterThan(0)
  expect(data.medians.length, `${character} must have one median per stroke`).toBe(data.strokes.length)
  expect(
    data.medians.every((median) => median.length > 1),
    `${character} medians must contain drawable paths`,
  ).toBe(true)
  return data
}

async function waitForRealQuizReady(page: Page, strokeCount: number): Promise<void> {
  const characterGroups = page.getByTestId('writing-canvas').locator('svg > g > g')
  await expect.poll(async () => characterGroups.evaluateAll((groups, expectedStrokeCount) => {
    const hiddenCharacterGroups = groups.filter((group) => {
      const strokePaths = [...group.children].filter((child) => child.tagName.toLowerCase() === 'path')
      return strokePaths.length === expectedStrokeCount
        && strokePaths.every((path) => getComputedStyle(path).opacity === '0')
    })
    return groups.length >= 3 && hiddenCharacterGroups.length >= 2
  }, strokeCount), {
    message: 'the real Hanzi Writer must finish animation and enter quiz mode',
    timeout: 120_000,
  }).toBe(true)
}

async function drawCharacterFromLocalMedians(
  page: Page,
  data: HanziCharacterData,
): Promise<void> {
  const canvas = page.getByTestId('writing-canvas')
  const bounds = await canvas.boundingBox()
  expect(bounds, 'the real Hanzi Writer canvas must be measurable').not.toBeNull()
  if (!bounds) return

  const size = Math.min(bounds.width, bounds.height)
  const drawingSize = size - (2 * writerPadding)
  const toScreenPoint = ([x, y]: [number, number]): { x: number; y: number } => ({
    x: bounds.x + writerPadding + ((x / 1024) * drawingSize),
    y: bounds.y + writerPadding + (((900 - y) / 1024) * drawingSize),
  })
  const status = page.locator('[data-testid="writing-canvas"] + [role="status"]')

  for (let strokeIndex = 0; strokeIndex < data.medians.length; strokeIndex += 1) {
    const median = data.medians[strokeIndex]
    const firstPoint = median?.[0]
    if (!median || !firstPoint) throw new Error(`Missing median points for stroke ${strokeIndex + 1}`)

    const start = toScreenPoint(firstPoint)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    for (const point of median.slice(1)) {
      const screenPoint = toScreenPoint(point)
      await page.mouse.move(screenPoint.x, screenPoint.y, { steps: 4 })
    }
    await page.mouse.up()

    if (strokeIndex < data.medians.length - 1) {
      await expect(status).toContainText(`Đã viết đúng nét ${strokeIndex + 1}.`)
    } else {
      await expect(status).toContainText('Đã hoàn thành chữ')
    }
  }
}

test('completes the official writing deck with real local medians and persists exact progress', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const assertLocalRequests = await enforceLocalRequestOrigin(page)
  let retainAuthenticatedFixture = false

  try {
    const learner = await register(page, 'Writing supported')
    const initialStats = await loadDashboardStats(page, learner.accessToken)
    expect(initialStats.attemptsLastSevenDays).toBe(0)
    const officialDeck = await loadDeck(page, learner.accessToken, officialDeckId)
    const expectedWritingQueue = createExpectedWritingQueue(officialDeck)

    unsupportedDeck = await createDeck(page, learner.accessToken, {
      title: `Unsupported writing ${randomUUID().slice(0, 8)}`,
      description: 'E2E missing local stroke data',
      visibility: 'PRIVATE',
      hskLevel: null,
      tags: ['writing-e2e'],
      cards: [{
        id: randomUUID(),
        hanzi: '龘',
        pinyin: 'dá',
        meaningVi: 'ba con rồng',
      }],
    })
    noCjkDeck = await createDeck(page, learner.accessToken, {
      title: `No CJK writing ${randomUUID().slice(0, 8)}`,
      description: 'E2E deck without Chinese characters',
      visibility: 'PRIVATE',
      hskLevel: null,
      tags: ['writing-e2e'],
      cards: [{
        id: randomUUID(),
        hanzi: 'Hello',
        pinyin: 'hello',
        meaningVi: 'xin chào bằng tiếng Anh',
      }],
    })

    await openOfficialDeck(page)
    const sessionStart = page.waitForResponse((response) => (
      new URL(response.url()).pathname === '/api/v1/study/sessions'
      && response.request().method() === 'POST'
    ), { timeout: 30_000 })
    await page.getByRole('button', { name: 'Luyện viết' }).click()
    const sessionResponse = await sessionStart
    const sessionBody = await sessionResponse.text()
    expect(sessionResponse.status(), sessionBody).toBe(201)
    const sessionId = (JSON.parse(sessionBody) as { id: unknown }).id
    if (typeof sessionId !== 'string') throw new Error(`Writing session response has no string id: ${sessionBody}`)
    await expect(page.getByRole('heading', { name: 'Luyện viết chữ Hán' })).toBeVisible()
    await expect(page.getByTestId('writing-progress-copy')).toHaveText(
      `Chữ 1 / ${officialWritingCharacterCount}`,
    )
    const visitedCharacters: string[] = []

    for (let index = 0; index < officialWritingCharacterCount; index += 1) {
      await expect(page.getByTestId('writing-progress-copy')).toHaveText(
        `Chữ ${index + 1} / ${officialWritingCharacterCount}`,
      )
      const character = await page.getByTestId('writing-character').innerText()
      const expectedEntry = expectedWritingQueue[index]
      if (!expectedEntry) throw new Error(`Missing canonical writing entry ${index + 1}`)
      expect(character).toBe(expectedEntry.character)
      visitedCharacters.push(character)
      const data = await loadLocalCharacterData(page, character)
      await waitForRealQuizReady(page, data.strokes.length)

      if (index === 0) {
        await page.getByTestId('writing-hint').click()
        await expect(page.locator('[data-testid="writing-canvas"] + [role="status"]')).toContainText(
          'Đã hiển thị gợi ý cho nét hiện tại.',
        )
      }

      const savedAttempt = page.waitForResponse((response) => (
        new URL(response.url()).pathname === '/api/v1/writing/attempts'
        && response.request().method() === 'POST'
      ))
      await drawCharacterFromLocalMedians(page, data)
      const attemptResponse = await savedAttempt
      const attemptBody = attemptResponse.request().postDataJSON() as Record<string, unknown>
      expect(attemptResponse.status(), await attemptResponse.text()).toBe(200)
      expect(attemptBody).toEqual({
        sessionId,
        deckId: officialDeckId,
        cardId: expectedEntry.cardId,
        character,
        mistakes: 0,
        completed: true,
        hints: index === 0 ? 1 : 0,
        strokeCount: data.strokes.length,
      })
      await expect(page.getByRole('progressbar', { name: 'Tiến độ luyện viết' })).toHaveAttribute(
        'value',
        String(index + 1),
      )

      await page.getByTestId('writing-next').click()
    }
    assertExactWritingCoverage(visitedCharacters)

    await expect(page.getByTestId('writing-summary')).toContainText(
      `Bạn đã hoàn thành ${officialWritingCharacterCount} chữ.`,
    )
    const finalStats = await loadDashboardStats(page, learner.accessToken)
    expect(finalStats.attemptsLastSevenDays).toBe(
      initialStats.attemptsLastSevenDays + officialWritingCharacterCount,
    )

    await page.getByRole('link', { name: 'Tổng quan', exact: true }).click()
    await expectExactDashboardAttemptCount(page, officialWritingCharacterCount)
    await page.reload()
    await expectExactDashboardAttemptCount(page, officialWritingCharacterCount)
    authenticatedContext = context
    authenticatedPage = page
    assertAuthenticatedLocalRequests = assertLocalRequests
    retainAuthenticatedFixture = true
  } finally {
    try {
      assertLocalRequests()
    } finally {
      if (!retainAuthenticatedFixture) await context.close()
    }
  }
})

test('returns a real Nginx 404 and records an unavailable character as incomplete', async () => {
  requireFixture(authenticatedContext, 'authenticated browser context')
  const page = requireFixture(authenticatedPage, 'authenticated page')
  const assertLocalRequests = requireFixture(
    assertAuthenticatedLocalRequests,
    'local-origin assertion',
  )
  const deck = requireFixture(unsupportedDeck, 'unsupported-character deck')

  try {
    await openOwnedDeck(page, deck)
    const missingAsset = page.waitForResponse((response) => (
      new URL(response.url()).pathname === '/hanzi-data/%E9%BE%98.json'
    ), { timeout: 30_000 })
    const sessionStart = page.waitForResponse((response) => (
      new URL(response.url()).pathname === '/api/v1/study/sessions'
      && response.request().method() === 'POST'
    ), { timeout: 30_000 })
    await page.getByRole('button', { name: 'Luyện viết' }).click()
    const sessionResponse = await sessionStart
    expect(sessionResponse.status(), await sessionResponse.text()).toBe(201)
    await expect(page.getByRole('heading', { name: 'Luyện viết chữ Hán' })).toBeVisible()
    const missingResponse = await missingAsset
    const missingBody = await missingResponse.text()
    expect(missingResponse.status(), missingBody).toBe(404)
    expect(missingResponse.headers()['server']).toContain('nginx')
    expect(missingBody).toContain('404 Not Found')
    expect(missingBody).not.toContain('id="app"')

    await expect(page.getByTestId('writing-unavailable')).toHaveText('Không có dữ liệu nét cho chữ 龘.')
    await expect(page.getByTestId('writing-retry-data')).toHaveText('Thử tải lại')
    await expect(page.getByTestId('writing-skip')).toHaveText('Bỏ qua')

    const savedAttempt = page.waitForResponse((response) => (
      new URL(response.url()).pathname === '/api/v1/writing/attempts'
      && response.request().method() === 'POST'
    ))
    await page.getByTestId('writing-skip').click()
    const attemptResponse = await savedAttempt
    expect(attemptResponse.status(), await attemptResponse.text()).toBe(200)
    expect(attemptResponse.request().postDataJSON()).toEqual({
      sessionId: expect.any(String),
      deckId: deck.id,
      cardId: deck.cards[0]?.id,
      character: '龘',
      strokeCount: 0,
      mistakes: 0,
      hints: 0,
      completed: false,
    })
    await expect(page.getByRole('progressbar', { name: 'Tiến độ luyện viết' })).toHaveAttribute('value', '1')

    const completedSession = page.waitForResponse((response) => (
      /\/api\/v1\/study\/sessions\/[0-9a-f-]+\/complete$/.test(new URL(response.url()).pathname)
      && response.request().method() === 'POST'
    ))
    await page.getByTestId('writing-next').click()
    const completionResponse = await completedSession
    expect(completionResponse.status(), await completionResponse.text()).toBe(200)
    expect(completionResponse.request().postDataJSON()).toEqual({ completedItems: 0 })
    await expect(page.getByTestId('writing-all-unavailable')).toContainText(
      'Không có kết quả hoàn thành nào được tính.',
    )
  } finally {
    assertLocalRequests()
  }
})

test('shows a separate zero state without starting a session when a deck has no CJK', async () => {
  const context = requireFixture(authenticatedContext, 'authenticated browser context')
  const page = requireFixture(authenticatedPage, 'authenticated page')
  const assertLocalRequests = requireFixture(
    assertAuthenticatedLocalRequests,
    'local-origin assertion',
  )
  const deck = requireFixture(noCjkDeck, 'no-CJK deck')

  try {
    const sessionStartRequests: string[] = []
    page.on('request', (request) => {
      if (
        new URL(request.url()).pathname === '/api/v1/study/sessions'
        && request.method() === 'POST'
      ) sessionStartRequests.push(request.url())
    })

    await openOwnedDeck(page, deck)
    await page.getByRole('button', { name: 'Luyện viết' }).click()
    const zeroState = page.getByTestId('writing-no-cjk')
    await expect(zeroState).toContainText('Chưa có chữ Hán để luyện')
    await expect(zeroState).toContainText('Bộ thẻ này chưa có chữ Hán để luyện viết.')
    expect(sessionStartRequests, 'a no-CJK deck must not create a writing session').toEqual([])
    await expect(page.getByTestId('writing-canvas')).toHaveCount(0)
  } finally {
    try {
      assertLocalRequests()
    } finally {
      authenticatedContext = null
      authenticatedPage = null
      assertAuthenticatedLocalRequests = null
      await context.close()
    }
  }
})

test('preserves the full signed-out target and routes a public writing CTA through login', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const assertLocalRequests = await enforceLocalRequestOrigin(page)

  try {
    const fullTarget = `/write/${officialDeckId}?source=e2e#canvas`
    await page.goto(fullTarget)
    await expect(page).toHaveURL(/\/login\?/)
    let loginUrl = new URL(page.url())
    expect(loginUrl.pathname).toBe('/login')
    expect(loginUrl.searchParams.get('redirect')).toBe(fullTarget)

    await page.goto(`/decks/${officialDeckId}`)
    await expect(page.getByRole('heading', { name: 'HSK 1 — Khởi đầu' })).toBeVisible()
    await expect(page.getByText('Tạo bởi', { exact: false })).toBeVisible()
    await page.getByRole('button', { name: 'Luyện viết' }).click()
    await expect(page).toHaveURL(/\/login\?/)
    loginUrl = new URL(page.url())
    expect(loginUrl.pathname).toBe('/login')
    expect(loginUrl.searchParams.get('redirect')).toBe(`/write/${officialDeckId}`)
  } finally {
    try {
      assertLocalRequests()
    } finally {
      await context.close()
    }
  }
})
