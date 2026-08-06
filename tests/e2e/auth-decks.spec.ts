import { expect, test, type Page } from '@playwright/test'

test.describe.configure({ mode: 'serial' })

const password = 'Hanzi-e2e-password-2026'

test('production security headers cover SPA routes, assets, and API responses', async ({ request }) => {
  const rootResponse = await request.get('/')
  const rootHtml = await rootResponse.text()
  const assetPath = rootHtml.match(/src="([^"]+\.js)"/)?.[1]
  expect(assetPath).toBeTruthy()

  const responses = await Promise.all([
    Promise.resolve(rootResponse),
    request.get('/register'),
    request.get(assetPath!),
    request.get('/api/health'),
  ])

  for (const response of responses) {
    const headers = response.headers()
    expect(headers['content-security-policy']).toContain("default-src 'self'")
    expect(headers['content-security-policy']).toContain("script-src 'self'")
    expect(headers['content-security-policy']).toContain("connect-src 'self'")
    expect(headers['content-security-policy']).toContain("object-src 'none'")
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(headers['x-content-type-options']).toBe('nosniff')
    expect(headers['x-frame-options']).toBe('DENY')
    expect(headers['referrer-policy']).toBe('no-referrer')
    expect(headers['permissions-policy']).toContain('microphone=()')
    expect(headers['cross-origin-opener-policy']).toBe('same-origin')
    expect(headers['strict-transport-security']).toBeUndefined()
  }
})

async function register(page: Page, displayName: string, email: string): Promise<void> {
  await page.goto('/register')
  await page.getByLabel('Tên hiển thị').fill(displayName)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Mật khẩu').fill(password)
  await Promise.all([
    page.waitForURL('**/app'),
    page.getByRole('button', { name: 'Tạo tài khoản' }).click(),
  ])
}

async function searchForDeck(page: Page, title: string): Promise<void> {
  await page.goto('/explore')
  await expect(page.getByRole('heading', { name: 'Khám phá bộ thẻ' })).toBeVisible()
  await page.getByLabel('Tìm bộ thẻ').fill(title)
  await page.getByRole('button', { name: 'Lọc bộ thẻ' }).click()
}

test('private decks stay hidden until published and copies belong only to their copier', async ({ browser }) => {
  const info = test.info()
  const runId = `${info.project.name}-${info.workerIndex}-${info.parallelIndex}-r${info.retry}`.toLowerCase()
  expect(runId).toMatch(/^[a-z0-9-]+$/)
  const deckTitle = `E2E Hanzi ${runId}`
  const aliceContext = await browser.newContext()
  const bobContext = await browser.newContext()
  const alice = await aliceContext.newPage()
  const bob = await bobContext.newPage()

  try {
    await register(alice, `Alice ${runId}`, `alice-${runId}@example.test`)
    await alice.getByRole('link', { name: 'Bộ thẻ' }).click()
    await alice.getByRole('button', { name: 'Tạo bộ thẻ' }).first().click()
    await expect(alice.getByRole('heading', { name: 'Tạo bộ thẻ mới' })).toBeVisible()

    await alice.getByLabel('Tên bộ thẻ').fill(deckTitle)
    await alice.getByRole('button', { name: 'Thêm thẻ' }).click()
    await alice.getByRole('button', { name: 'Thêm thẻ' }).click()
    await alice.getByLabel('Hán tự').nth(0).fill('你')
    await alice.getByLabel('Pinyin', { exact: true }).nth(0).fill('nǐ')
    await alice.getByLabel('Nghĩa tiếng Việt').nth(0).fill('bạn')
    await alice.getByLabel('Hán tự').nth(1).fill('好')
    await alice.getByLabel('Pinyin', { exact: true }).nth(1).fill('hǎo')
    await alice.getByLabel('Nghĩa tiếng Việt').nth(1).fill('tốt')
    await alice.getByRole('button', { name: 'Lưu bộ thẻ' }).click()
    await expect(alice.getByRole('heading', { name: deckTitle })).toBeVisible()
    const aliceOriginalUrl = alice.url()

    await searchForDeck(alice, deckTitle)
    await expect(alice.getByRole('heading', { name: 'Không tìm thấy bộ thẻ phù hợp' })).toBeVisible()
    await expect(alice.getByRole('link', { name: deckTitle, exact: true })).toHaveCount(0)

    await alice.goto(aliceOriginalUrl)
    await alice.getByRole('button', { name: 'Chỉnh sửa' }).click()
    await alice.getByRole('button', { name: 'Công khai' }).click()
    await alice.getByRole('button', { name: 'Lưu bộ thẻ' }).click()
    await expect(alice.getByRole('heading', { name: deckTitle })).toBeVisible()

    await searchForDeck(alice, deckTitle)
    await expect(alice.getByRole('link', { name: deckTitle, exact: true })).toBeVisible()

    await register(bob, `Bob ${runId}`, `bob-${runId}@example.test`)
    const aliceDeckId = new URL(aliceOriginalUrl).pathname.split('/').at(-1)
    expect(aliceDeckId).toMatch(/^[0-9a-f-]{36}$/)
    const rejectedUpdate = await bob.evaluate(async ({ deckId, attemptedTitle }) => {
      const refreshResponse = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      })
      const refreshBody = await refreshResponse.json() as { accessToken?: unknown }
      if (!refreshResponse.ok || typeof refreshBody.accessToken !== 'string') {
        return { refreshStatus: refreshResponse.status, updateStatus: null, body: null }
      }

      const updateResponse = await fetch(`/api/v1/decks/${deckId}`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${refreshBody.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: attemptedTitle }),
      })
      return {
        refreshStatus: refreshResponse.status,
        updateStatus: updateResponse.status,
        body: await updateResponse.json(),
      }
    }, { deckId: aliceDeckId, attemptedTitle: `${deckTitle} — overwritten by Bob` })
    expect(rejectedUpdate.refreshStatus).toBe(200)
    expect(rejectedUpdate.updateStatus).toBe(403)
    expect(rejectedUpdate.body).toEqual({
      error: {
        code: 'DECK_FORBIDDEN',
        message: 'You do not have permission to modify this deck',
        details: null,
        requestId: expect.any(String),
      },
    })
    const unchangedOriginal = await bobContext.request.get(`/api/v1/decks/${aliceDeckId}`)
    expect(unchangedOriginal.status()).toBe(200)
    expect(await unchangedOriginal.json()).toMatchObject({
      title: deckTitle,
      cards: [
        { hanzi: '你', pinyin: 'nǐ', meaningVi: 'bạn' },
        { hanzi: '好', pinyin: 'hǎo', meaningVi: 'tốt' },
      ],
    })

    await searchForDeck(bob, deckTitle)
    const publicDeck = bob.getByRole('article').filter({
      has: bob.getByRole('link', { name: deckTitle, exact: true }),
    })
    await expect(publicDeck).toBeVisible()
    await publicDeck.getByRole('button', { name: 'Sao chép bộ thẻ' }).click()
    await expect(bob.getByRole('heading', { name: deckTitle })).toBeVisible()
    await expect(bob.getByRole('button', { name: 'Chỉnh sửa' })).toBeVisible()

    await bob.getByRole('button', { name: 'Chỉnh sửa' }).click()
    const bobTitle = `${deckTitle} — Bản của Bob`
    await bob.getByLabel('Tên bộ thẻ').fill(bobTitle)
    await bob.getByRole('button', { name: 'Lưu bộ thẻ' }).click()
    await expect(bob.getByRole('heading', { name: bobTitle })).toBeVisible()

    await bob.goto(aliceOriginalUrl)
    await expect(bob.getByRole('heading', { name: deckTitle })).toBeVisible()
    await expect(bob.getByRole('region', { name: 'Danh sách thẻ' })).toContainText('你')
    await expect(bob.getByRole('region', { name: 'Danh sách thẻ' })).toContainText('好')
    await expect(bob.getByRole('button', { name: 'Chỉnh sửa' })).toHaveCount(0)
  } finally {
    await Promise.allSettled([aliceContext.close(), bobContext.close()])
  }
})
