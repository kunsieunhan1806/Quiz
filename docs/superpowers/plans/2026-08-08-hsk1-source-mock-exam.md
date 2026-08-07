# HSK 1 Source-Based Mock Exam Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the supplied 40-question, 40-minute HSK 1 mock exam with its original listening audio, source-derived images, 200-point scoring, and a link from the completed HSK 1 course.

**Architecture:** Curate a fixed private exam definition under the versioned HSK 1 content package, including 20 listening clip ranges and 20 reading questions. Extend the existing secure ExamAttempt snapshot and mutation lifecycle with an explicit source-mock variant, while preserving generated 10/20-question practice exams; the frontend renders optional images and plays server-authorized audio clips from the bundled source track.

**Tech Stack:** Node.js 24.x, TypeScript 5.9, TypeBox, Vue 3, Pinia, Fastify 5, Prisma 7, PostgreSQL 18, native HTMLAudioElement, Vitest 4, Playwright, Docker Compose.

## Global Constraints

- Start only after both `2026-08-08-hsk1-course-foundation.md` and `2026-08-08-hsk1-complete-course-content.md` meet their exit criteria.
- Treat `E:\STUDY IN HOME\Quiz\Quiz\HSK1` as read-only and leave its aggregate checksum unchanged.
- Canonical sources are workbook PDF pages 121–130, answer PDF pages 32–34, and `MP3 bài tập HSK 1\16 HSK（一级）模拟试卷.mp3`.
- The source mock has exactly 40 questions: 20 listening and 20 reading; the app allows 40 minutes and reports listening/reading scores out of 100, total out of 200, with pass threshold 120.
- Listening questions preserve four groups of five and reading questions preserve four groups of five.
- A fixed listening question uses the original audio clip; it does not fall back silently to synthetic speech.
- Preserve the two existing generated variants with exactly 10 or 20 questions and all their privacy, replay, expiry, offline queue, and scoring behavior.
- Never expose a correct option, explanation, private source reference, or future listening clip before the corresponding server-authorized operation.
- Source-derived images require meaningful Vietnamese alternative text and cannot be the only carrier of question meaning.
- Audio and images remain local Docker assets; no third-party upload or CDN.
- Do not weaken CSP, output-safety scanning, exact resource cleanup, browser-login guards, or the generic `npm run test:e2e` contract.
- Every task follows RED → minimal complete implementation → GREEN → commit.

---

## Fixed Exam Identity and Media

- Exam content ID: `hsk1-mock-01`.
- Exam variant: `HSK1_SOURCE_MOCK`.
- Runtime audio: `/course-media/hsk1/exam/hsk1-mock-01.mp3`.
- Runtime image directory: `/course-media/hsk1/exam/hsk1-mock-01/`.
- Question IDs in content: `hsk1-mock-01-q01` through `hsk1-mock-01-q40`.
- Listening groups: questions 1–5 true/false image matching, 6–10 choose an image, 11–15 choose an image from a dialogue, 16–20 choose one of three text answers.
- Reading groups: questions 21–25 image/word matching, 26–30 choose an image, 31–35 match questions and responses, 36–40 fill one blank from the supplied word bank.

### Task 1: Build reproducible source-derived exam assets

**Files:**
- Create: `scripts/extract-hsk1-mock-assets.ts`
- Create: `scripts/extract-hsk1-mock-assets.test.ts`
- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `content/courses/hsk1/exam/hsk1-mock-01-assets.json`
- Create: `apps/web/public/course-media/hsk1/exam/hsk1-mock-01.mp3`
- Create: `apps/web/public/course-media/hsk1/exam/hsk1-mock-01/*.webp`
- Modify: `content/courses/hsk1/media-manifest.json`
- Modify: `content/courses/hsk1/source-manifest.json`

**Interfaces:**
- Produces `extractMockAssets(options): Promise<MockAssetManifest>`.
- Produces one exact audio asset and the image assets referenced by Questions 1–15 and 21–30.
- Every image manifest entry contains `sourcePdfPage`, integer crop coordinates, SHA-256, width, height, and Vietnamese alt text.

- [ ] **Step 1: Add failing crop-plan and source-safety tests**

~~~ts
it('extracts only declared crops and never writes under the source root', async () => {
  const manifest = await extractMockAssets({
    sourceRoot,
    outputRoot,
    renderer: fixtureRenderer,
  })
  expect(manifest.audio.id).toBe('hsk1-mock-01-audio')
  expect(manifest.images.every(image => image.altVi.trim().length >= 8)).toBe(true)
  expect(await snapshotTree(sourceRoot)).toEqual(sourceBefore)
  expect(manifest.images.every(image => isWithin(outputRoot, image.outputPath))).toBe(true)
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npx vitest run scripts/extract-hsk1-mock-assets.test.ts`

Expected: FAIL because the extractor does not exist.

- [ ] **Step 3: Implement deterministic render/crop/copy**

Add `sharp` as a root dev dependency. The extractor accepts `POPPLER_PDFTOPPM` or a `pdftoppm` executable on PATH, renders only workbook pages 121–130 at 180 DPI, crops only coordinates declared in `hsk1-mock-01-assets.json`, converts to lossless WebP, strips metadata, and hashes outputs. It copies the MP3 byte-for-byte under its ASCII runtime name.

~~~ts
export type MockImageCrop = {
  id: string
  sourcePdfPage: number
  left: number
  top: number
  width: number
  height: number
  altVi: string
}

await sharp(renderedPage)
  .extract({ left, top, width, height })
  .webp({ lossless: true })
  .toFile(destination)
~~~

Reject a crop outside page bounds, duplicate asset IDs, empty alt text, and any destination outside the exact runtime directory.

- [ ] **Step 4: Generate and validate assets**

Run:

~~~powershell
npx tsx scripts/extract-hsk1-mock-assets.ts
npm run validate:course-content
~~~

Expected: the audio hash matches the source file; every declared image exists and has non-zero dimensions; source tree snapshot and aggregate hash are unchanged.

- [ ] **Step 5: Commit**

~~~powershell
git add package.json package-lock.json scripts/extract-hsk1-mock-assets.ts scripts/extract-hsk1-mock-assets.test.ts content/courses/hsk1 apps/web/public/course-media/hsk1/exam
git commit -m "content: add HSK1 mock exam media"
~~~

### Task 2: Curate and validate the private 40-question exam definition

**Files:**
- Create: `content/courses/hsk1/exam/hsk1-mock-01.json`
- Create: `content/courses/hsk1/reviews/hsk1-mock-01-review.md`
- Modify: `content/courses/hsk1/course.json`
- Modify: `packages/course-content/src/schema.ts`
- Modify: `packages/course-content/src/loader.ts`
- Modify: `packages/course-content/src/index.ts`
- Create: `packages/course-content/test/mock-exam.test.ts`

**Interfaces:**
- Produces `getFixedExam(examId: string): PrivateFixedExam | null`.
- `PrivateFixedExam` contains exactly 40 private questions and 20 validated audio segments.
- Produces a public course-exam summary with no questions or answer keys.

- [ ] **Step 1: Add failing exact-structure tests**

~~~ts
it('loads the exact HSK1 source mock structure', async () => {
  const exam = await provider.getFixedExam('hsk1-mock-01')
  expect(exam?.questions).toHaveLength(40)
  expect(exam?.questions.filter(question => question.section === 'LISTENING')).toHaveLength(20)
  expect(exam?.questions.filter(question => question.section === 'READING')).toHaveLength(20)
  expect(groupCounts(exam!)).toEqual([5, 5, 5, 5, 5, 5, 5, 5])
  expect(exam?.durationSeconds).toBe(2400)
  expect(exam?.passScore).toBe(120)
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:course-content -- mock-exam.test.ts`

Expected: FAIL because fixed-exam schema/content do not exist.

- [ ] **Step 3: Implement private schema and exact validation**

~~~ts
export type PrivateFixedExamQuestion = {
  id: string
  section: 'LISTENING' | 'READING'
  group: 1 | 2 | 3 | 4
  promptVi: string
  speechText: string | null
  audioSegment: { assetId: string; startSeconds: number; endSeconds: number } | null
  playLimit: 0 | 1 | 2
  imageAssetId: string | null
  options: Array<{ id: string; text: string; imageAssetId: string | null; imageAltVi: string | null }>
  correctOptionId: string
  explanation: string
}
~~~

Require listening questions to have a positive audio range and reading questions to have none. Ranges must be ordered, non-overlapping except for deliberate shared instruction lead-in excluded from question clips, within the 14.72-minute source duration, and mapped one-to-one to Questions 1–20. Image references must exist in the asset manifest.

- [ ] **Step 4: Curate against exact pages and answers**

Enter Questions 1–40 from workbook pages 121–130 and answers/scripts from answer pages 32–34. For each item, record its page and answer-script line in the private source reference. Listen to every clip start/end and record `verifiedByListening: true`.

The review file records all 40 question IDs, 20 clip ranges, image-alt review, correct-option cross-check, source checksum, reviewer/date, and `No unresolved source mismatch`.

Run: `npm run validate:course-content && npm run test:course-content -- mock-exam.test.ts`.

Expected: PASS with exact 40/20/20/8×5 invariants.

- [ ] **Step 5: Commit**

~~~powershell
git add content/courses/hsk1 packages/course-content
git commit -m "content: curate full HSK1 mock exam"
~~~

### Task 3: Extend shared exam contracts and persistence for source mocks

**Files:**
- Modify: `packages/shared/src/exams.ts`
- Modify: `packages/shared/test/exams.test.ts`
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20260808020000_add_source_exam_variant/migration.sql`
- Modify: `apps/api/test/exam-schema.integration.test.ts`
- Modify: `apps/api/test/exam-migration.integration.test.ts`
- Modify: `apps/api/src/errors.ts`

**Interfaces:**
- Adds database enum `ExamVariant` with `GENERATED_SHORT` and `HSK1_SOURCE_MOCK`.
- Adds `variant` and nullable `sourceExamId` to `ExamAttempt`.
- Extends start input to generated `{ variant?: 'GENERATED_SHORT'; hskLevel; questionCount: 10 | 20 }` or fixed `{ variant: 'HSK1_SOURCE_MOCK'; sourceExamId: 'hsk1-mock-01' }`; omitting `variant` preserves the existing generated API body.
- Supports question counts 10, 20, or 40 and indexes 0–39.
- Produces `ExamAudioPayload` union for speech or a source clip.

- [ ] **Step 1: Add failing backward-compatible contract tests**

~~~ts
expect(Value.Check(StartExamInput, {
  variant: 'GENERATED_SHORT', hskLevel: 'HSK1', questionCount: 10,
})).toBe(true)
expect(Value.Check(StartExamInput, {
  hskLevel: 'HSK1', questionCount: 20,
})).toBe(true)
expect(Value.Check(StartExamInput, {
  variant: 'HSK1_SOURCE_MOCK', sourceExamId: 'hsk1-mock-01',
})).toBe(true)
expect(Value.Check(ExamAttemptResponse, sourceAttemptWith40Questions)).toBe(true)
expect(Value.Check(ExamQuestionPublic, questionWithImageMetadata)).toBe(true)
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm test -w @hanzi/shared -- exams.test.ts && npm run test:integration -w @hanzi/api -- exam-schema.integration.test.ts exam-migration.integration.test.ts`

Expected: FAIL on unknown variant and the 20-question maximum.

- [ ] **Step 3: Implement strict contract changes**

`ExamQuestionOption` keeps non-empty `text` for accessibility and adds nullable `imageUrl` and `imageAltVi`. `ExamQuestionPublic` adds `group` and `playLimit`. `ExamPlayResponse` becomes:

~~~ts
export const ExamAudioPayload = Type.Union([
  Type.Object({
    kind: Type.Literal('SPEECH'),
    speechText: Type.String({ minLength: 1 }),
  }, { additionalProperties: false }),
  Type.Object({
    kind: Type.Literal('CLIP'),
    url: Type.String({ pattern: '^/course-media/' }),
    startSeconds: Type.Number({ minimum: 0 }),
    endSeconds: Type.Number({ exclusiveMinimum: 0 }),
  }, { additionalProperties: false }),
])
~~~

`ExamResultResponse` adds `scoreMax` and `passScore`; generated exams keep `scoreMax: 100` and source mock uses 200. Increase only necessary index/array maximums to 39/40.

- [ ] **Step 4: Add migration and run GREEN**

The migration adds `variant NOT NULL DEFAULT 'GENERATED_SHORT'`, nullable `sourceExamId`, and a check constraint: generated attempts require null source ID and question count 10/20; source mocks require non-null source ID and question count 40. The service normalizes an omitted request variant to `GENERATED_SHORT` before request hashing, so legacy and explicit generated retries have one canonical identity.

Run:

~~~powershell
npm run prisma:generate
npm test -w @hanzi/shared -- exams.test.ts
npm run test:integration -w @hanzi/api -- exam-schema.integration.test.ts exam-migration.integration.test.ts
~~~

Expected: PASS from empty and prior databases.

- [ ] **Step 5: Commit**

~~~powershell
git add packages/shared prisma apps/api/test/exam-schema.integration.test.ts apps/api/test/exam-migration.integration.test.ts apps/api/src/errors.ts
git commit -m "feat: model source-based HSK exams"
~~~

### Task 4: Generate private source snapshots and preserve exam privacy

**Files:**
- Modify: `apps/api/package.json`
- Modify: `apps/api/src/app.ts`
- Modify: `apps/api/src/modules/exams/exam-generator.ts`
- Modify: `apps/api/src/modules/exams/exam-generator.test.ts`
- Create: `apps/api/src/modules/exams/fixed-exam-generator.ts`
- Create: `apps/api/src/modules/exams/fixed-exam-generator.test.ts`
- Modify: `apps/api/src/modules/exams/exam.repository.ts`
- Modify: `apps/api/src/modules/exams/exam.service.ts`
- Modify: `apps/api/src/modules/exams/exam.routes.ts`
- Modify: `apps/api/test/exams.integration.test.ts`
- Modify: `apps/api/test/exam-recovery.integration.test.ts`

**Interfaces:**
- `ExamService` receives a `FixedExamProvider` from `@hanzi/course-content`.
- `generateFixedExamSnapshot(exam, attemptId): ExamQuestionSnapshot[]`.
- Existing `generateExamSnapshot(cards, { attemptId, questionCount })` remains unchanged for generated exams.

- [ ] **Step 1: Add failing deterministic snapshot and privacy tests**

~~~ts
it('creates a stable 40-question private snapshot without leaking it publicly', () => {
  const first = generateFixedExamSnapshot(sourceExam, attemptId)
  const second = generateFixedExamSnapshot(sourceExam, attemptId)
  expect(second).toEqual(first)
  expect(first).toHaveLength(40)
  expect(JSON.stringify(first.map(toPublicQuestion))).not.toMatch(
    /correctOptionId|explanation|audioSegment|sourcePage/,
  )
})
~~~

Integration tests must start both variants, replay lost start responses, reject changed-body idempotency keys, preserve source mock snapshot after content-file change, and reject unknown source exam IDs.

- [ ] **Step 2: Run and confirm RED**

Run: `npm test -w @hanzi/api -- fixed-exam-generator.test.ts && npm run test:integration -w @hanzi/api -- exams.integration.test.ts exam-recovery.integration.test.ts`

Expected: FAIL because fixed source generation is absent.

- [ ] **Step 3: Implement variant-specific start**

Normalize old internal test helpers to send `variant: 'GENERATED_SHORT'`. For the source variant:

~~~ts
const source = fixedExams.getFixedExam(input.sourceExamId)
if (!source) throw new AppError(422, 'EXAM_SOURCE_UNAVAILABLE', 'Bài mô phỏng chưa khả dụng')
const snapshot = generateFixedExamSnapshot(source, attemptId)
const expiresAt = new Date(now.getTime() + source.durationSeconds * 1000)
~~~

Snapshot all option image URLs, clip boundaries, answer keys, and explanations. Make `sourceCardId` nullable in the internal snapshot because fixed source questions need not map to a Deck card. Pre-final public questions expose option image URLs/alt text but not clip boundaries; clips are returned only by the play mutation. Recursive privacy validation must classify semantic DOM/string values as well as JSON keys.

- [ ] **Step 4: Implement scoring and run GREEN**

Generated exams keep their current percentage scale. The source mock gives each listening question 5 listening points and each reading question 5 reading points:

~~~ts
const listeningScore = correctListening * 5
const readingScore = correctReading * 5
const totalScore = listeningScore + readingScore
~~~

Return `scoreMax: 200`, `passScore: 120`, and a derived `passed` boolean. Run all exam unit/integration tests and require both variants green.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/api/package.json package-lock.json apps/api/src/app.ts apps/api/src/modules/exams apps/api/test/exams.integration.test.ts apps/api/test/exam-recovery.integration.test.ts
git commit -m "feat: serve fixed HSK1 mock attempts"
~~~

### Task 5: Authorize and play original listening clips

**Files:**
- Modify: `apps/api/src/modules/exams/exam.service.ts`
- Modify: `apps/api/src/modules/exams/exam-generator.ts`
- Modify: `apps/api/src/modules/exams/exam-generator.test.ts`
- Modify: `apps/api/test/exams.integration.test.ts`
- Modify: `apps/web/src/features/exams/exam.api.ts`
- Modify: `apps/web/src/features/exams/exam.store.ts`
- Modify: `apps/web/src/features/exams/exam.store.test.ts`
- Create: `apps/web/src/features/exams/audio-segment-player.ts`
- Create: `apps/web/src/features/exams/audio-segment-player.test.ts`
- Modify: `apps/web/src/features/exams/ExamPage.vue`
- Modify: `apps/web/src/features/exams/ExamPage.test.ts`

**Interfaces:**
- Play endpoint returns `SPEECH` for generated listening and `CLIP` for source listening.
- Produces `createAudioSegmentPlayer(audio: HTMLAudioElement)` with `play(payload)`, `cancel()`, and `dispose()`.

- [ ] **Step 1: Add failing play-limit and segment-stop tests**

~~~ts
it('stops exactly at the authorized clip end', async () => {
  const player = createAudioSegmentPlayer(audio)
  const request = player.play({
    kind: 'CLIP', url: '/course-media/hsk1/exam/hsk1-mock-01.mp3',
    startSeconds: 12.5, endSeconds: 18.25,
  })
  audio.currentTime = 18.25
  audio.dispatchEvent(new Event('timeupdate'))
  await request
  expect(audio.pause).toHaveBeenCalled()
})
~~~

Each curated source segment contains both repetitions delivered by the original mock audio, so Questions 1–20 declare `playLimit: 1`. API tests assert that limit, reading questions reject play, repeated keys replay the same range, and a second distinct play returns `EXAM_PLAY_LIMIT`.

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:integration -w @hanzi/api -- exams.integration.test.ts && npm test -w @hanzi/web -- audio-segment-player.test.ts ExamPage.test.ts exam.store.test.ts`

Expected: FAIL because play responses support speech only.

- [ ] **Step 3: Implement server-authorized clip playback**

Validate stored snapshot compatibility before returning any media URL. Never accept URL or time values from the request. Increment play count and store canonical clip output inside the existing play mutation transaction.

The browser player sets `src`, waits for metadata, seeks to `startSeconds`, plays, and pauses when `currentTime >= endSeconds`. It rejects invalid ranges, cancels on route/user/question/submit changes, and reports an audio error without refunding the server-counted play.

- [ ] **Step 4: Run GREEN for both audio modes**

Run:

~~~powershell
npm run test:integration -w @hanzi/api -- exams.integration.test.ts
npm test -w @hanzi/web -- audio-segment-player.test.ts ExamPage.test.ts exam.store.test.ts
~~~

Expected: PASS for source clip, generated speech, cancellation, retry replay, play limits, and finalization races.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/api/src/modules/exams apps/api/test/exams.integration.test.ts apps/web/src/features/exams
git commit -m "feat: play original HSK1 exam audio"
~~~

### Task 6: Render source question images and expose the full mock in setup/course UI

**Files:**
- Modify: `apps/web/src/features/exams/ExamSetupPage.vue`
- Modify: `apps/web/src/features/exams/ExamSetupPage.test.ts`
- Modify: `apps/web/src/features/exams/components/ListeningQuestion.vue`
- Modify: `apps/web/src/features/exams/components/ReadingQuestion.vue`
- Modify: `apps/web/src/features/exams/components/ExamQuestionComponents.test.ts`
- Modify: `apps/web/src/features/exams/ExamResultPage.vue`
- Modify: `apps/web/src/features/exams/ExamResultPage.test.ts`
- Modify: `apps/web/src/features/courses/CourseOverviewPage.vue`
- Modify: `apps/web/src/features/courses/CourseOverviewPage.test.ts`
- Modify: `docker/nginx.conf`

**Interfaces:**
- Exam setup offers `Luyện ngắn 10/20 câu` and `Đề đầy đủ 40 câu · 40 phút`.
- Source mock can start without Web Speech API support because it has bundled audio.
- Course overview links `Bài 16 · Đề HSK 1 mô phỏng` to setup with the source variant preselected.

- [ ] **Step 1: Add failing selection, image-alt, and result-scale tests**

~~~ts
it('allows the bundled mock when speech synthesis is unavailable', async () => {
  speech.supported = false
  await wrapper.get('[data-testid="source-mock-option"]').trigger('click')
  expect(wrapper.get('[data-testid="start-exam"]').attributes('disabled')).toBeUndefined()
})

it('renders every option image with its supplied Vietnamese alt', () => {
  const images = wrapper.findAll('[data-testid="exam-option-image"]')
  expect(images.every(image => (image.attributes('alt') ?? '').length >= 8)).toBe(true)
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm test -w @hanzi/web -- ExamSetupPage.test.ts ExamQuestionComponents.test.ts ExamResultPage.test.ts CourseOverviewPage.test.ts`

Expected: FAIL because the source variant and images are absent.

- [ ] **Step 3: Implement setup, questions, and result presentation**

Generated option remains disabled without speech support; source option remains enabled when its bundled media summary is available. Question components render optional question/option images with fixed aspect containment and always keep the non-empty text label.

Result shows `Nghe X/100`, `Đọc Y/100`, `Tổng Z/200`, and `Đạt` only for at least 120. Generated results continue to show their existing percentage scale using `scoreMax`.

- [ ] **Step 4: Add strict media routing and run GREEN**

Add:

~~~nginx
location ^~ /course-media/ {
  try_files $uri =404;
}
~~~

Do not add external origins to CSP. Run the focused component tests and require all pass.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/web/src/features/exams apps/web/src/features/courses/CourseOverviewPage.vue apps/web/src/features/courses/CourseOverviewPage.test.ts docker/nginx.conf
git commit -m "feat: add full HSK1 mock exam experience"
~~~

### Task 7: Harden privacy, recovery, E2E, and Docker delivery

**Files:**
- Modify: `tests/e2e/exams.spec.ts`
- Modify: `tests/e2e/exam-privacy.ts`
- Modify: `tests/e2e/exam-privacy.node-test.ts`
- Modify: `tests/e2e/run.node-test.ts`
- Modify: `tests/e2e/output-safety.node-test.ts`
- Modify: `tests/e2e/run.ts`
- Modify: `Dockerfile.web`
- Modify: `README.md`

**Interfaces:**
- Generic `npm run test:e2e` runs the source mock journey in addition to existing generated exams.
- Privacy audit allows public image metadata but rejects clip ranges before play and answer data before result.

- [ ] **Step 1: Add failing source-mock E2E**

The focused browser journey must:

1. Perform the exact existing UI login once for the primary context.
2. Open Course HSK 1 and select Bài 16.
3. Start `hsk1-mock-01` without requiring Speech API.
4. Assert 40 questions, 40-minute server timer, and 20/20 section split.
5. Render a source image with meaningful alt text.
6. Play one authorized original-audio clip and enforce its limit.
7. Save an answer offline, reconnect, and reconcile it.
8. Reload and resume the exact question/answers.
9. Submit and show scores out of 100/100/200 and pass threshold 120.
10. Prove a second user cannot read the attempt or result.

- [ ] **Step 2: Run focused tests and confirm RED**

Run:

~~~powershell
npm run test:e2e-lifecycle
npm run test:e2e -- --grep "source HSK1 mock"
~~~

Expected: FAIL until the new journey and privacy rules are integrated.

- [ ] **Step 3: Extend recursive privacy and false-green guards**

Before play, reject `audioSegment`, `startSeconds`, `endSeconds`, and the source MP3 path. Before submit, reject correct IDs, explanations, answer labels in private semantic DOM, and source answer-script text. Keep the exact guard that bridge admission occurs only inside validated real UI login and total UI login call sites stay within the existing budget.

The runner must fail closed on early child exit, missing IPC acknowledgement, missing persisted status, any failed test, artifact, orphaned resource, or unhealthy exact dev stack.

- [ ] **Step 4: Run the complete serial post-commit gate**

Run under Node 24, without concurrent Prisma generation:

~~~powershell
npm run prisma:generate
npm run validate:course-content
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run build
docker compose --file compose.yaml build
npm run test:e2e-lifecycle
npm run test:e2e
~~~

Expected: all exit 0; source mock has exactly 40 questions and 20 verified clips; persisted E2E status is passed with zero failed tests/artifacts; isolated containers, volumes, and networks are zero; exact dev web/API/database remain healthy.

- [ ] **Step 5: Commit**

~~~powershell
git add tests/e2e Dockerfile.web README.md
git commit -m "test: verify source-based HSK1 mock exam"
~~~

## Milestone Exit Criteria

- The supplied 40-question HSK 1 mock is complete, source-reviewed, locally bundled, and accessible from the course and exam setup.
- Original listening clips and source-derived images work without synthetic speech.
- Generated 10/20-question exams remain backward-compatible and green.
- Score scale, timer, pass threshold, resume, offline queue, expiry, privacy, and cross-user authorization are verified in Docker.
