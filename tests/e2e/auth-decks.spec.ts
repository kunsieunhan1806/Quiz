import { expect, test, type Page } from '@playwright/test'

test.describe.configure({ mode: 'serial' })

const password = 'Hanzi-e2e-password-2026'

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
  const runId = `${Date.now().toString(36)}-${test.info().workerIndex}`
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
    await expect(bob.getByRole('button', { name: 'Chỉnh sửa' })).toHaveCount(0)
  } finally {
    await Promise.allSettled([aliceContext.close(), bobContext.close()])
  }
})
