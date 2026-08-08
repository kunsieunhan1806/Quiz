import { expect, test, type BrowserContext, type Page, type Response } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { reservedSourceTracks } from '../../scripts/sync-hsk1-media.js'
import { assertCoursePreSubmitPrivacy } from './course-content-privacy.js'
import { assertRuntimeMediaManifestClassifications, verifyRuntimeMediaAsset } from './course-content-media.js'

const password = 'Hanzi-e2e-course-password-2026'

const lessons = [
  { id: 'hsk1-lesson-01', order: 1, title: 'Xin chào' },
  { id: 'hsk1-lesson-02', order: 2, title: 'Cảm ơn bạn' },
  { id: 'hsk1-lesson-03', order: 3, title: 'Bạn tên là gì?' },
  { id: 'hsk1-lesson-04', order: 4, title: 'Cô ấy là giáo viên tiếng Trung của tôi' },
  { id: 'hsk1-lesson-05', order: 5, title: 'Con gái cô ấy năm nay hai mươi tuổi' },
  { id: 'hsk1-lesson-06', order: 6, title: 'Tôi biết nói tiếng Trung' },
  { id: 'hsk1-lesson-07', order: 7, title: 'Hôm nay ngày mấy?' },
  { id: 'hsk1-lesson-08', order: 8, title: 'Tôi muốn uống trà' },
  { id: 'hsk1-lesson-09', order: 9, title: 'Con trai bạn làm việc ở đâu?' },
  { id: 'hsk1-lesson-10', order: 10, title: 'Tôi có thể ngồi đây không?' },
  { id: 'hsk1-lesson-11', order: 11, title: 'Bây giờ là mấy giờ?' },
  { id: 'hsk1-lesson-12', order: 12, title: 'Thời tiết ngày mai thế nào?' },
  { id: 'hsk1-lesson-13', order: 13, title: 'Anh ấy đang học nấu món Trung Quốc' },
  { id: 'hsk1-lesson-14', order: 14, title: 'Cô ấy đã mua khá nhiều quần áo' },
  { id: 'hsk1-lesson-15', order: 15, title: 'Tôi đến bằng máy bay' },
] as const

const checkpoints = [
  { id: 'hsk1-checkpoint-01', order: 1, title: 'Checkpoint 1: Bài 1-5' },
  { id: 'hsk1-checkpoint-02', order: 2, title: 'Checkpoint 2: Bài 1-10' },
  { id: 'hsk1-checkpoint-03', order: 3, title: 'Checkpoint 3: Tổng kết HSK 1' },
] as const

const stageLessons = [
  {
    id: 'hsk1-lesson-02',
    title: 'Cảm ơn bạn',
    vocabularyStep: 'Từ vựng cảm ơn và tạm biệt',
    writingStep: 'Phát âm và luyện viết',
    writingCharacter: '谢',
    deckId: '10000000-0000-4000-8102-000000000001',
    audioPath: '/course-media/hsk1/course/02-01.mp3',
  },
  {
    id: 'hsk1-lesson-08',
    title: 'Tôi muốn uống trà',
    vocabularyStep: 'Từ vựng ăn uống và mua sắm',
    writingStep: 'Phát âm và luyện viết',
    writingCharacter: '茶',
    deckId: '10000000-0000-4000-8108-000000000001',
    audioPath: '/course-media/hsk1/course/08-01.mp3',
  },
  {
    id: 'hsk1-lesson-15',
    title: 'Tôi đến bằng máy bay',
    vocabularyStep: 'Từ vựng quen biết và đi lại',
    writingStep: 'Tổ hợp ba âm tiết và luyện viết',
    writingCharacter: '飞',
    deckId: '10000000-0000-4000-8115-000000000001',
    audioPath: '/course-media/hsk1/course/15-01.mp3',
  },
] as const

type MediaAsset = Readonly<{ id: string; sourcePath: string; runtimePath: string; sha256: string }>
type MediaManifest = Readonly<{ assets: MediaAsset[] }>
type SourceManifest = Readonly<{ verificationSnapshot: { orderedPaths: string[] } }>

function readLockedJson<T>(path: string, classification: string): T {
  try { return JSON.parse(readFileSync(resolve(path), 'utf8')) as T } catch {
    throw new Error(`Locked ${classification} manifest could not be loaded`)
  }
}

const mediaManifest = readLockedJson<MediaManifest>('content/courses/hsk1/media-manifest.json', 'media')
const sourceManifest = readLockedJson<SourceManifest>('content/courses/hsk1/source-manifest.json', 'source')

type PrivacyAudit = Readonly<{ finish: () => Promise<void> }>

function isPreSubmitCourseResponse(response: Response): boolean {
  const path = new URL(response.url()).pathname
  if (path.startsWith('/api/v1/courses')) return true
  if (!path.startsWith('/api/v1/course-assessments/')) return false
  return !path.endsWith('/submit') && !path.endsWith('/result')
}

function attachCoursePrivacyAudit(page: Page): PrivacyAudit {
  const pending: Promise<void>[] = []
  const failures: Error[] = []
  const listener = (response: Response): void => {
    if (!isPreSubmitCourseResponse(response)) return
    const audit = (async () => {
      let value: unknown
      try { value = await response.json() as unknown } catch {
        throw new Error('Pre-submit course privacy audit could not inspect JSON')
      }
      assertCoursePreSubmitPrivacy(value, sourceManifest.verificationSnapshot.orderedPaths, new URL(response.url()).pathname)
    })().catch((cause: unknown) => {
      failures.push(cause instanceof Error ? cause : new Error('Pre-submit course privacy audit failed closed'))
    })
    pending.push(audit)
  }
  page.on('response', listener)
  return {
    finish: async () => {
      page.off('response', listener)
      await Promise.all(pending)
      if (failures[0]) throw failures[0]
    },
  }
}

async function register(page: Page, label: string): Promise<string> {
  const email = `course-${randomUUID().slice(0, 12)}@example.test`
  await page.goto('/register')
  await page.getByLabel('Tên hiển thị').fill(label)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Mật khẩu').fill(password)
  await Promise.all([
    page.waitForURL('**/app'),
    page.getByRole('button', { name: 'Tạo tài khoản' }).click(),
  ])
  return email
}

async function openRoadmap(page: Page): Promise<void> {
  await page.getByTestId('course-nav').click()
  await expect(page.getByRole('heading', { name: 'Khóa học' })).toBeVisible()
  await page.getByTestId('course-card-hsk1').click()
  await expect(page.getByRole('heading', { name: 'HSK 1', exact: true })).toBeVisible()
}

async function assertExactRoadmap(page: Page): Promise<void> {
  await expect(page.locator('[data-testid^="lesson-card-"]')).toHaveCount(15)
  for (const lesson of lessons) {
    const card = page.getByTestId(`lesson-card-${lesson.id}`)
    await expect(card).toHaveCount(1)
    await expect(card).toContainText(`Bài ${lesson.order}`)
    await expect(card).toContainText(lesson.title)
    await expect(card).toHaveAttribute('href', `/courses/hsk1/lessons/${lesson.id}`)
  }
  await expect(page.locator('[data-testid^="checkpoint-hsk1-"]')).toHaveCount(3)
  for (const checkpoint of checkpoints) {
    const card = page.getByTestId(`checkpoint-${checkpoint.id}`)
    await expect(card).toHaveCount(1)
    await expect(card).toContainText(`Checkpoint ${checkpoint.order}`)
    await expect(card).toContainText(checkpoint.title)
    await expect(card).toHaveAttribute('href', `/courses/hsk1/checkpoints/${checkpoint.id}`)
  }
}

async function playStageAudio(page: Page, audioPath: string, stage: number): Promise<void> {
  const origin = new URL(page.url()).origin
  const audioResponse = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.origin === origin && url.pathname === audioPath && response.request().method() === 'GET'
  })
  await page.getByRole('button', { name: 'Phát bản ghi âm 1' }).click()
  const response = await audioResponse
  if (response.status() !== 200 && response.status() !== 206) throw new Error(`Stage ${stage} browser media response had an invalid status`)
  if (!/^audio\/(?:mpeg|mp3)(?:;|$)/iu.test(response.headers()['content-type'] ?? '')) throw new Error(`Stage ${stage} browser media response had an invalid MIME classification`)
  const pause = page.getByRole('button', { name: 'Tạm dừng bản ghi âm 1' })
  await expect(pause).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await pause.click()
  await expect(page.getByRole('button', { name: 'Phát bản ghi âm 1' })).toBeVisible()
}

async function exerciseDirectLesson(page: Page, stage: typeof stageLessons[number], stageNumber: number): Promise<void> {
  await page.getByTestId(`lesson-card-${stage.id}`).click()
  await expect(page.getByRole('heading', { name: stage.title })).toBeVisible()
  await page.getByRole('button', { name: stage.vocabularyStep }).click()
  await playStageAudio(page, stage.audioPath, stageNumber)

  await page.getByRole('button', { name: 'Flashcards', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/study/${stage.deckId}/flashcards$`, 'u'))
  await openRoadmap(page)
  await page.getByTestId(`lesson-card-${stage.id}`).click()
  await page.getByRole('button', { name: stage.writingStep }).click()
  const writingTarget = page.getByRole('button', { name: `Luyện viết ${stage.writingCharacter}`, exact: true })
  await expect(writingTarget).toBeVisible()
  await writingTarget.click()
  await expect(page.getByTestId('writing-character')).toHaveText(stage.writingCharacter)
  await openRoadmap(page)
}

async function masterLessonOne(page: Page): Promise<void> {
  await page.getByTestId('lesson-card-hsk1-lesson-01').click()
  await page.getByRole('button', { name: 'Kiểm tra cuối bài' }).click()
  await page.getByRole('button', { name: 'Bắt đầu hoặc tiếp tục kiểm tra' }).click()
  const questions = page.getByRole('article')
  await expect(questions).toHaveCount(4)
  for (const [index, answer] of ['您好！', '没关系！', '你们', 'ní hǎo'].entries()) {
    const option = questions.nth(index).getByLabel(answer, { exact: true })
    const response = page.waitForResponse((candidate) => new URL(candidate.url()).pathname.endsWith(`/answers/${index}`)
      && candidate.request().method() === 'PUT')
    await option.click()
    if (!(await response).ok()) throw new Error(`Lesson assessment answer ${index} was not accepted`)
    await expect(option).toBeChecked()
  }
  await page.getByRole('button', { name: 'Nộp bài' }).click()
  const result = page.getByTestId('assessment-result')
  await expect(result).toContainText('Kết quả do máy chủ chấm')
  await expect(result).toContainText(/(?:8\d|9\d|100)%/u)
  await page.getByRole('link', { name: 'Quay lại lộ trình' }).click()
  await expect(page.getByTestId('lesson-card-hsk1-lesson-01')).toContainText('Nắm vững')
}

async function completeCheckpointWithoutPrivateKnowledge(page: Page): Promise<{ lessonId: string; title: string }> {
  await page.getByTestId('checkpoint-hsk1-checkpoint-01').click()
  await expect(page.getByRole('heading', { name: 'Checkpoint 1: Bài 1-5' })).toBeVisible()
  await expect(page.getByText('Bài 5: Con gái cô ấy năm nay hai mươi tuổi')).toBeVisible()
  await page.getByRole('button', { name: 'Bắt đầu hoặc tiếp tục checkpoint' }).click()
  const questions = page.getByRole('article')
  await expect(questions).toHaveCount(20)
  for (let index = 0; index < 20; index += 1) {
    const option = questions.nth(index).getByRole('radio').first()
    const answerResponse = page.waitForResponse((candidate) => new URL(candidate.url()).pathname.endsWith(`/answers/${index}`)
      && candidate.request().method() === 'PUT')
    await option.click()
    if (!(await answerResponse).ok()) throw new Error(`Checkpoint answer ${index} was not accepted`)
    await expect(option).toBeChecked()
  }
  await page.getByRole('button', { name: 'Nộp bài' }).click()
  const result = page.getByTestId('assessment-result')
  await expect(result).toContainText('Kết quả do máy chủ chấm')
  await expect(result).toContainText(/\d+%/u)
  const weakLinks = page.getByTestId('weak-lesson-link')
  await expect(weakLinks.first()).toBeVisible()
  const href = await weakLinks.first().getAttribute('href')
  const weakLesson = lessons.slice(0, 5).find((lesson) => href === `/courses/hsk1/lessons/${lesson.id}`)
  if (!weakLesson) throw new Error('Checkpoint weak-lesson result did not map to an exact covered lesson')
  await weakLinks.first().click()
  await expect(page.getByRole('heading', { name: weakLesson.title })).toBeVisible()
  return { lessonId: weakLesson.id, title: weakLesson.title }
}

async function verifyRuntimeMedia(context: BrowserContext, origin: string): Promise<void> {
  const assets = mediaManifest.assets
  assertRuntimeMediaManifestClassifications(assets)
  if (
    reservedSourceTracks.length !== 1
    || reservedSourceTracks[0].classification !== 'reserved-for-hsk1-mock'
  ) throw new Error('Runtime media manifest failed reserved mock classification')

  let nextIndex = 0
  const workers = Array.from({ length: 8 }, async () => {
    while (nextIndex < assets.length) {
      const index = nextIndex
      nextIndex += 1
      const asset = assets[index]!
      await verifyRuntimeMediaAsset(context.request, origin, asset, index)
    }
  })
  const outcomes = await Promise.allSettled(workers)
  const failed = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
  if (failed) throw failed.reason instanceof Error ? failed.reason : new Error('Runtime media audit failed closed')
}

test.describe.configure({ mode: 'serial' })

test('complete HSK1 course: public content, privacy, media, persistence, and account isolation', async ({ browser }) => {
  const learnerContext = await browser.newContext()
  const learner = await learnerContext.newPage()
  const learnerAudit = attachCoursePrivacyAudit(learner)
  const otherContext = await browser.newContext()
  const other = await otherContext.newPage()
  const otherAudit = attachCoursePrivacyAudit(other)
  let journeyFailure: unknown
  try {
    const learnerEmail = await register(learner, 'HSK Complete Learner')

    await test.step('lock the exact public roadmap and open every stage without prerequisites', async () => {
      await openRoadmap(learner)
      await assertExactRoadmap(learner)
      for (const [index, stage] of stageLessons.entries()) await exerciseDirectLesson(learner, stage, index + 1)
    })

    await test.step('audit lesson assessment privacy and create visible mastery', async () => {
      await masterLessonOne(learner)
    })

    await test.step('answer a real early checkpoint without private knowledge and follow its weak lesson', async () => {
      await completeCheckpointWithoutPrivateKnowledge(learner)
    })

    await test.step('persist an exact non-first lesson cursor through visible logout and login', async () => {
      await openRoadmap(learner)
      await learner.getByTestId('lesson-card-hsk1-lesson-08').click()
      await learner.getByRole('button', { name: 'Khởi động và mục tiêu' }).click()
      const overviewSaved = learner.waitForResponse((response) => response.request().method() === 'PUT'
        && new URL(response.url()).pathname === '/api/v1/courses/hsk1/lessons/hsk1-lesson-08/steps/hsk1-lesson-08-step-overview/progress')
      await learner.getByRole('button', { name: 'Hoàn thành bước' }).click()
      expect((await overviewSaved).ok()).toBe(true)
      await learner.getByRole('button', { name: 'Từ vựng ăn uống và mua sắm' }).click()
      const vocabularySaved = learner.waitForResponse((response) => response.request().method() === 'PUT'
        && new URL(response.url()).pathname === '/api/v1/courses/hsk1/lessons/hsk1-lesson-08/steps/hsk1-lesson-08-step-vocabulary/progress')
      await learner.getByRole('button', { name: 'Hoàn thành bước' }).click()
      expect((await vocabularySaved).ok()).toBe(true)

      await Promise.all([
        learner.waitForURL('**/login'),
        learner.getByRole('button', { name: 'Đăng xuất' }).click(),
      ])
      await learner.getByLabel('Email').fill(learnerEmail)
      await learner.getByLabel('Mật khẩu').fill(password)
      await Promise.all([
        learner.waitForURL('**/app'),
        learner.getByRole('button', { name: 'Đăng nhập', exact: true }).click(),
      ])
      const resume = learner.getByTestId('continue-course')
      await expect(resume).toHaveText(/Tiếp tục Bài 8/u)
      await resume.click()
      await expect(learner.getByRole('heading', { name: 'Tôi muốn uống trà' })).toBeVisible()
      await expect(learner.getByRole('button', { name: 'Ba hội thoại về mong muốn và giá tiền' })).toHaveAttribute('aria-current', 'step')
    })

    await test.step('verify all 122 runtime MP3s by bounded exact fetch and SHA-256', async () => {
      await verifyRuntimeMedia(learnerContext, new URL(learner.url()).origin)
    })

    await test.step('prove a fresh second learner has no checkpoint, mastery, cursor, or weak-result crossover', async () => {
      await register(other, 'HSK Isolated Learner')
      await expect(other.getByTestId('continue-course')).toHaveCount(0)
      await openRoadmap(other)
      await expect(other.getByText('Nắm vững', { exact: true })).toHaveCount(0)
      await expect(other.getByTestId('checkpoint-hsk1-checkpoint-01')).toContainText('Chưa bắt đầu')
      await other.getByTestId('checkpoint-hsk1-checkpoint-01').click()
      await expect(other.getByTestId('checkpoint-history')).toContainText('0 lượt đã nộp')
      await expect(other.getByTestId('weak-lesson-link')).toHaveCount(0)
    })
  } catch (cause) {
    journeyFailure = cause
  }

  let auditFailure: unknown
  try {
    await Promise.all([learnerAudit.finish(), otherAudit.finish()])
  } catch (cause) {
    auditFailure = cause
  } finally {
    await Promise.allSettled([learnerContext.close(), otherContext.close()])
  }
  if (journeyFailure) throw journeyFailure
  if (auditFailure) throw auditFailure
})
