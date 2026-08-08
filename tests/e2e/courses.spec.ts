import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const password = 'Hanzi-e2e-course-password-2026'

async function register(page: Page, label: string): Promise<void> {
  const suffix = randomUUID().slice(0, 12)
  await page.goto('/register')
  await page.getByLabel('Tên hiển thị').fill(label)
  await page.getByLabel('Email').fill(`course-${suffix}@example.test`)
  await page.getByLabel('Mật khẩu').fill(password)
  await Promise.all([
    page.waitForURL('**/app'),
    page.getByRole('button', { name: 'Tạo tài khoản' }).click(),
  ])
}

async function openLessonOne(page: Page): Promise<void> {
  await page.getByTestId('course-nav').click()
  await expect(page.getByRole('heading', { name: 'Khóa học' })).toBeVisible()
  await page.getByTestId('course-card-hsk1').click()
  await expect(page.getByRole('heading', { name: 'HSK 1', exact: true })).toBeVisible()
  await page.getByTestId('lesson-card-hsk1-lesson-01').click()
  await expect(page.getByRole('heading', { name: 'Xin chào' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Hoàn thành bước' })).toBeVisible()
}

async function completeWithMastery(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Kiểm tra cuối bài' }).click()
  await page.getByRole('button', { name: 'Bắt đầu kiểm tra' }).click()
  const questions = page.getByRole('article')
  const assessmentAudio = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.origin === new URL(page.url()).origin
      && url.pathname === '/course-media/hsk1/workbook/01-05.mp3'
      && response.request().method() === 'GET'
  })
  const [listeningResponse] = await Promise.all([
    assessmentAudio,
    questions.nth(0).getByRole('button', { name: 'Phát bản ghi âm 2' }).click(),
  ])
  expect([200, 206]).toContain(listeningResponse.status())
  expect(listeningResponse.headers()['content-type']).toMatch(/^audio\/(?:mpeg|mp3)(?:;|$)/iu)
  for (const [index, answer] of ['您好！', '没关系！', '你们', 'ní hǎo'].entries()) {
    const option = questions.nth(index).getByLabel(answer, { exact: true })
    const [response] = await Promise.all([
      page.waitForResponse((candidate) => new URL(candidate.url()).pathname.endsWith(`/answers/${index}`)
        && candidate.request().method() === 'PUT'),
      option.click(),
    ])
    expect(response.ok()).toBe(true)
    await expect(option).toBeChecked()
  }
  await page.getByRole('button', { name: 'Nộp bài' }).click()
  const result = page.getByTestId('assessment-result')
  await expect(result).toContainText('%')
  const score = Number((await result.textContent())?.match(/(\d+)%/)?.[1] ?? 0)
  expect(score).toBeGreaterThanOrEqual(80)
}

test.describe.configure({ mode: 'serial' })

test('HSK course: preserves public learner progress, offline sync, and account isolation', async ({ browser }) => {
  const learnerContext = await browser.newContext()
  const learner = await learnerContext.newPage()
  const otherContext = await browser.newContext()
  const other = await otherContext.newPage()
  try {
    await test.step('register and open Lesson 1', async () => { await register(learner, 'HSK Learner'); await openLessonOne(learner) })

    await test.step('save offline and reconnect', async () => {
    await learnerContext.setOffline(true)
    await learner.getByRole('button', { name: 'Hoàn thành bước' }).click()
    await learner.getByRole('button', { name: 'Từ vựng chào hỏi' }).click()
    await learner.getByRole('button', { name: 'Hoàn thành bước' }).click()
    await expect(learner.getByRole('status')).toContainText('Đang chờ đồng bộ')
    await learnerContext.setOffline(false)
    await expect(learner.getByRole('status')).toContainText('Đã lưu tiến độ')
    })

    await test.step('resume, play audio, and return from exact writing target', async () => {
    await learner.reload()
    await expect(learner.getByRole('button', { name: 'Hội thoại và nghe' })).toHaveAttribute('aria-current', 'step')
    await learner.getByRole('button', { name: 'Hội thoại và nghe' }).click()
    const transcriptToggle = learner.getByRole('button', { name: 'Bản chép lời' })
    const transcript = learner.locator('.transcript')
    await expect(transcriptToggle).toHaveAttribute('aria-expanded', 'true')
    await expect(transcript).toBeVisible()
    await transcriptToggle.click()
    await expect(transcriptToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(transcript).toHaveCount(0)
    await transcriptToggle.click()
    await expect(transcriptToggle).toHaveAttribute('aria-expanded', 'true')
    await expect(transcript).toBeVisible()

    const pinyinToggle = learner.getByTestId('toggle-pinyin')
    const pinyinLines = learner.locator('[lang="zh-Latn-pinyin"]')
    await expect(pinyinToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(pinyinLines.first()).toBeVisible()
    await pinyinToggle.click()
    await expect(pinyinToggle).toHaveAttribute('aria-pressed', 'false')
    await expect(pinyinLines).toHaveCount(0)
    await pinyinToggle.click()
    await expect(pinyinToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(pinyinLines.first()).toBeVisible()

    const appOrigin = new URL(learner.url()).origin
    await expect(learner.locator('[data-testid="audio-track"]')).toHaveCount(3)
    const audioResponse = learner.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.origin === appOrigin
        && url.pathname === '/course-media/hsk1/course/01-03.mp3'
        && response.request().method() === 'GET'
    })
    const [response] = await Promise.all([
      audioResponse,
      learner.getByRole('button', { name: 'Tạm dừng bản ghi âm 3' }).waitFor({ state: 'visible' }),
      learner.getByRole('button', { name: 'Phát bản ghi âm 3' }).click(),
    ])
    expect([200, 206]).toContain(response.status())
    expect(response.ok()).toBe(true)
    expect(response.headers()['content-type']).toMatch(/^audio\/(?:mpeg|mp3)(?:;|$)/iu)
    await expect(learner.getByRole('alert')).toHaveCount(0)

    await learner.getByRole('button', { name: 'Phát âm và luyện viết' }).click()
    await learner.getByRole('button', { name: 'Luyện viết 你' }).click()
    await expect(learner.getByTestId('writing-character')).toHaveText('你')
    await learner.getByTestId('course-nav').click()
    await learner.getByTestId('course-card-hsk1').click()
    await learner.getByTestId('lesson-card-hsk1-lesson-01').click()
    await expect(learner.getByRole('heading', { name: 'Xin chào' })).toBeVisible()
    })
    await test.step('master the server-issued assessment and verify learner isolation', async () => {
    await completeWithMastery(learner)

    await learner.getByRole('link', { name: 'Quay lại lộ trình' }).click()
    await expect(learner.getByTestId('lesson-card-hsk1-lesson-01')).toContainText('Nắm vững')
    await learner.getByRole('link', { name: 'Tổng quan' }).click()
    await expect(learner.getByText('Nắm vững', { exact: true })).toBeVisible()

    await register(other, 'HSK Other')
    await openLessonOne(other)
    await expect(other.getByRole('button', { name: 'Khởi động và mục tiêu' })).toHaveAttribute('aria-current', 'step')
    await expect(other.getByText('Nắm vững', { exact: true })).toHaveCount(0)
    })
  } finally {
    await Promise.allSettled([learnerContext.close(), otherContext.close()])
  }
})
