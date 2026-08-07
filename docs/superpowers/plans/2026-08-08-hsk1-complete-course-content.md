# HSK 1 Complete Lessons and Checkpoints Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expand the verified Lesson 1 vertical slice into all 15 HSK 1 lessons, three cumulative checkpoints, 15 official decks, and a complete course roadmap.

**Architecture:** Keep the schemas, APIs, progress rules, and Vue workspace delivered by the foundation plan unchanged. Add source-reviewed lesson JSON and sanitized local audio in three reviewable five-lesson batches, seed stable official decks from the same validated vocabulary source, then enable checkpoint attempts through the existing course-assessment boundary.

**Tech Stack:** Node.js 24.x, TypeScript 5.9, JSON course data validated by TypeBox, Vue 3, Pinia, Fastify 5, Prisma 7, PostgreSQL 18, Vitest 4, Playwright, Docker Compose.

## Global Constraints

- This plan starts only after every exit criterion in `2026-08-08-hsk1-course-foundation.md` passes.
- Treat `E:\STUDY IN HOME\Quiz\Quiz\HSK1` as read-only and verify its aggregate checksum remains `e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca`.
- Use original pages and MP3 files as canonical sources; OCR and transcripts are draft aids only.
- Finish with exactly 15 lessons, three checkpoints, 150 in-level vocabulary entries, and 10 explicitly marked out-of-level entries.
- Finish with 121 lesson audio tracks plus the one course intro track; the mock-exam track remains classified for the next plan.
- Every lesson keeps the six-step public structure, with pronunciation-heavy adaptations for Lessons 1–2.
- All lessons and checkpoints remain open; completion status is guidance, not an authorization gate.
- Scores below 70 are `NEEDS_REVIEW`, 70–79 are `COMPLETED`, and at least 80 is `MASTERED`.
- Never expose correct answers, explanations, or source references before final submission.
- Keep all media local, all fonts self-hosted, and all existing security, privacy, idempotency, Docker, and E2E guarantees green.
- Every content batch is independently validated, reviewed against source pages/audio, tested, and committed before the next batch.

---

## Canonical Source Matrix

Use this matrix exactly when curating content:

| Lessons | Textbook printed pages | Workbook PDF pages | Writing-practice PDF pages | Course MP3 count | Workbook MP3 count |
|---|---:|---:|---:|---:|---:|
| 1 | 14–19 | 7–10 | 2–3 | 9 | 5 |
| 2 | 20–25 | 11–14 | 4 | 10 | 5 |
| 3 | 26–33 | 15–22 | 5–6 | 7 | 2 |
| 4 | 34–41 | 23–30 | 7–8 | 7 | 2 |
| 5 | 42–50 | 31–38 | 9–11 | 10 | 2 |
| 6 | 52–59 | 39–46 | 12–13 | 4 | 2 |
| 7 | 60–67 | 47–54 | 14–15 | 4 | 2 |
| 8 | 68–75 | 55–62 | 16–17 | 4 | 2 |
| 9 | 76–83 | 63–70 | 18–20 | 4 | 2 |
| 10 | 84–92 | 71–78 | 21–22 | 6 | 2 |
| 11 | 94–101 | 79–87 | 23–24 | 4 | 2 |
| 12 | 102–109 | 88–95 | 25–27 | 4 | 2 |
| 13 | 110–115 | 96–104 | 28–29 | 4 | 2 |
| 14 | 116–123 | 105–112 | 30–32 | 4 | 2 |
| 15 | 124–130 | 113–120 | 33–34 | 4 | 2 |

Culture pages are textbook page 51 after Lesson 5, page 93 after Lesson 10, and page 131 after Lesson 15. Source track names are `NN-X.mp3` in the two source MP3 folders; preserve numeric ordering so `02-10` follows `02-9`, not `02-1`.

Official deck IDs use `10000000-0000-4000-81NN-000000000001`, where `NN` is the two-digit lesson. Card IDs use `10000000-0000-4000-82NN-XXXXXXXXXXXX`, with the last 12 digits equal to the one-based vocabulary position in that lesson.

### Task 1: Import and verify Lessons 2–5 plus the course introduction

**Files:**
- Create: `content/courses/hsk1/lessons/02-xie-xie-ni.json`
- Create: `content/courses/hsk1/lessons/03-ni-jiao-shenme-mingzi.json`
- Create: `content/courses/hsk1/lessons/04-ta-shi-wo-de-hanyu-laoshi.json`
- Create: `content/courses/hsk1/lessons/05-ta-nuer-jinnian-ershi-sui.json`
- Modify: `content/courses/hsk1/course.json`
- Modify: `content/courses/hsk1/media-manifest.json`
- Modify: `content/courses/hsk1/source-manifest.json`
- Create: `content/courses/hsk1/reviews/lesson-02-review.md` through `lesson-05-review.md`
- Create: `apps/web/public/course-media/hsk1/course/00-intro.mp3`
- Create: `apps/web/public/course-media/hsk1/course/02-01.mp3` through Lesson 5's exact range
- Create: `apps/web/public/course-media/hsk1/workbook/02-01.mp3` through Lesson 5's exact range
- Modify: `packages/course-content/test/loader.test.ts`

**Interfaces:**
- Produces Lessons `hsk1-lesson-02` through `hsk1-lesson-05`.
- Produces 45 new lesson audio assets plus one course intro asset.
- Course total after this task: five lessons, 59 lesson audio assets, and one intro (60 runtime audio assets).

- [ ] **Step 1: Add failing batch-count and title tests**

~~~ts
it('loads the exact first five canonical lessons', async () => {
  const course = await loadCourse(contentRoot, 'hsk1')
  expect(course.lessons.map(item => [item.order, item.titleZh])).toEqual([
    [1, '你好'],
    [2, '谢谢你'],
    [3, '你叫什么名字'],
    [4, '她是我的汉语老师'],
    [5, '她女儿今年二十岁'],
  ])
  expect(runtimeAudioForLessons(course, [1, 2, 3, 4, 5])).toHaveLength(59)
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:course-content -- loader.test.ts`

Expected: FAIL with missing Lessons 2–5.

- [ ] **Step 3: Copy the exact source audio**

Run:

~~~powershell
npx tsx scripts/sync-hsk1-media.ts --lessons 2,3,4,5 --include-intro
~~~

Expected new files: 34 course tracks, 11 workbook tracks, and `course/00-intro.mp3`. The script must fail if any destination already exists with a different hash.

- [ ] **Step 4: Curate and peer-check the lesson JSON**

Use the matrix plus answer files. Preserve these exact language points:

- Lesson 2: gratitude/farewell, second pinyin set, neutral tone.
- Lesson 3: `什么`, `是` sentences, `吗` questions.
- Lesson 4: `谁`, `哪`, `的`, `呢`.
- Lesson 5: `几`, numbers below 100, change `了`, `多大`, and age culture.

Each review file records source page ranges, all audio IDs listened to, spelling corrections made after OCR, vocabulary count, assessment question count, reviewer name/date, and the statement `No unresolved source mismatch`.

Run: `npm run validate:course-content && npm run test:course-content`

Expected: PASS with lesson orders 1–5 and no private-key leakage.

- [ ] **Step 5: Commit**

~~~powershell
git add content/courses/hsk1 apps/web/public/course-media/hsk1 packages/course-content/test/loader.test.ts
git commit -m "content: add HSK1 lessons two through five"
~~~

### Task 2: Seed official decks for Lessons 2–5

**Files:**
- Modify: `prisma/seed/hsk1-course.ts`
- Modify: `prisma/seed/hsk1-course.test.ts`
- Modify: `apps/api/test/seed.integration.test.ts`
- Create: `apps/api/test/course-deck-links.integration.test.ts`

**Interfaces:**
- Produces official decks for lesson numbers 2–5 using the ID formula in the source matrix.
- Every content vocabulary item points to exactly one Card ID in its lesson deck.

- [ ] **Step 1: Add failing content-to-database identity tests**

~~~ts
it('seeds exact cards referenced by Lessons 1–5', async () => {
  await seedDatabase(prisma)
  for (const lesson of course.lessons.slice(0, 5)) {
    const cards = await prisma.card.findMany({
      where: { deckId: lesson.deckId },
      orderBy: { position: 'asc' },
    })
    expect(cards.map(card => card.id)).toEqual(lesson.vocabulary.map(item => item.cardId))
  }
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:integration -w @hanzi/api -- course-deck-links.integration.test.ts`

Expected: FAIL because decks 2–5 do not exist.

- [ ] **Step 3: Generate seed records from validated content**

Expose a private `officialDeckSeeds(course)` projection from `@hanzi/course-content`. Seed code accepts only the projection, validates the deterministic IDs, and upserts inside the existing transaction. It must not parse lesson JSON a second way.

~~~ts
for (const deck of officialDeckSeeds(course)) {
  await upsertOfficialDeck(transaction, owner.id, deck)
}
~~~

- [ ] **Step 4: Run GREEN twice**

Run: `npm run test:integration -w @hanzi/api -- seed.integration.test.ts course-deck-links.integration.test.ts`

Expected: PASS on two consecutive seed runs with unchanged IDs and card order.

- [ ] **Step 5: Commit**

~~~powershell
git add prisma/seed/hsk1-course.ts prisma/seed/hsk1-course.test.ts apps/api/test
git commit -m "feat: seed HSK1 lesson decks two through five"
~~~

### Task 3: Add Checkpoint 1 content and secure checkpoint attempts

**Files:**
- Create: `content/courses/hsk1/checkpoints/checkpoint-01.json`
- Modify: `content/courses/hsk1/course.json`
- Modify: `packages/course-content/src/schema.ts`
- Modify: `packages/course-content/src/loader.ts`
- Modify: `packages/course-content/test/loader.test.ts`
- Modify: `packages/shared/src/courses.ts`
- Modify: `packages/shared/test/courses.test.ts`
- Modify: `apps/api/src/modules/courses/course.service.ts`
- Modify: `apps/api/src/modules/courses/course.routes.ts`
- Modify: `apps/api/test/course-assessment.integration.test.ts`

**Interfaces:**
- Produces checkpoint ID `hsk1-checkpoint-01` covering lessons 1–5.
- Reuses `CourseAssessmentAttempt` with kind `CHECKPOINT` and `checkpointId` set.
- Produces `POST /api/v1/courses/:courseId/checkpoints/:checkpointId/assessments`.

- [ ] **Step 1: Add failing cumulative-scope and privacy tests**

~~~ts
it('starts Checkpoint 1 from only Lessons 1–5 and hides answers', async () => {
  const response = await startCheckpoint(token, 'hsk1-checkpoint-01')
  expect(new Set(response.json().questions.map(question => question.lessonId)))
    .toEqual(new Set(['hsk1-lesson-01', 'hsk1-lesson-02', 'hsk1-lesson-03', 'hsk1-lesson-04', 'hsk1-lesson-05']))
  expect(JSON.stringify(response.json())).not.toMatch(/correctOptionId|explanation/)
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:course-content && npm run test:integration -w @hanzi/api -- course-assessment.integration.test.ts`

Expected: FAIL because checkpoint schema/routes are absent.

- [ ] **Step 3: Implement a 20-question checkpoint**

Use five listening, five vocabulary, five grammar, and five reading questions. Every lesson contributes at least two questions. Wrong source-card questions enter review; checkpoint scores do not overwrite lesson scores.

Add a public checkpoint summary to course detail, but keep questions and answers behind assessment start.

- [ ] **Step 4: Run GREEN**

Run: `npm run validate:course-content && npm run test:course-content && npm run test:integration -w @hanzi/api -- course-assessment.integration.test.ts`

Expected: PASS for start, resume, answer, submit, retry, privacy, and user isolation.

- [ ] **Step 5: Commit**

~~~powershell
git add content/courses/hsk1 packages/course-content packages/shared apps/api/src/modules/courses apps/api/test/course-assessment.integration.test.ts
git commit -m "feat: add HSK1 checkpoint one"
~~~

### Task 4: Import and verify Lessons 6–10

**Files:**
- Create: `content/courses/hsk1/lessons/06-wo-hui-shuo-hanyu.json`
- Create: `content/courses/hsk1/lessons/07-jintian-ji-hao.json`
- Create: `content/courses/hsk1/lessons/08-wo-xiang-he-cha.json`
- Create: `content/courses/hsk1/lessons/09-ni-erzi-zai-nar-gongzuo.json`
- Create: `content/courses/hsk1/lessons/10-wo-neng-zuo-zher-ma.json`
- Create: `content/courses/hsk1/reviews/lesson-06-review.md` through `lesson-10-review.md`
- Modify: `content/courses/hsk1/course.json`
- Modify: `content/courses/hsk1/media-manifest.json`
- Create: `apps/web/public/course-media/hsk1/course/06-01.mp3` through Lesson 10's exact range
- Create: `apps/web/public/course-media/hsk1/workbook/06-01.mp3` through Lesson 10's exact range
- Modify: `packages/course-content/test/loader.test.ts`

**Interfaces:**
- Produces Lessons 6–10 and 32 new audio assets.
- Course total after this task: 10 lessons, 91 lesson audio assets, and one intro (92 runtime audio assets).

- [ ] **Step 1: Add failing titles, counts, and pronunciation-progression tests**

~~~ts
expect(course.lessons.slice(5, 10).map(item => item.titleZh)).toEqual([
  '我会说汉语', '今天几号', '我想喝茶', '你儿子在哪儿工作', '我能坐这儿吗',
])
expect(course.lessons.slice(5, 10).every(hasTwoSyllableTonePractice)).toBe(true)
expect(runtimeAudioForLessons(course, [6, 7, 8, 9, 10])).toHaveLength(32)
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:course-content -- loader.test.ts`

Expected: FAIL with Lessons 6–10 missing.

- [ ] **Step 3: Copy exact media and curate content**

Run: `npx tsx scripts/sync-hsk1-media.ts --lessons 6,7,8,9,10`.

Preserve the exact grammar progression from the design spec: `会/怎么`, dates and serial verbs, `想/多少` and money, `在/哪儿/呢`, then existential `有`, `和`, `能`, and `请`. Add the Chinese-name culture section after Lesson 10.

- [ ] **Step 4: Validate and review**

Run: `npm run validate:course-content && npm run test:course-content`

Expected: PASS; review files report no unresolved mismatch and exactly 32 new lesson audio assets.

- [ ] **Step 5: Commit**

~~~powershell
git add content/courses/hsk1 apps/web/public/course-media/hsk1 packages/course-content/test/loader.test.ts
git commit -m "content: add HSK1 lessons six through ten"
~~~

### Task 5: Seed Lessons 6–10 and add Checkpoint 2

**Files:**
- Modify: `prisma/seed/hsk1-course.ts`
- Modify: `prisma/seed/hsk1-course.test.ts`
- Create: `content/courses/hsk1/checkpoints/checkpoint-02.json`
- Modify: `content/courses/hsk1/course.json`
- Modify: `apps/api/test/course-deck-links.integration.test.ts`
- Modify: `apps/api/test/course-assessment.integration.test.ts`

**Interfaces:**
- Produces official lesson decks 6–10.
- Produces checkpoint `hsk1-checkpoint-02`, covering Lessons 6–10 and allowed to include essential review from Lessons 1–5.

- [ ] **Step 1: Add failing seed and checkpoint-distribution tests**

~~~ts
it('requires at least twelve Checkpoint 2 questions from Lessons 6–10', () => {
  const counts = countQuestionsByLesson(checkpointTwo)
  const currentStage = [6, 7, 8, 9, 10]
    .reduce((sum, lesson) => sum + counts.get('hsk1-lesson-' + String(lesson).padStart(2, '0'))!, 0)
  expect(currentStage).toBeGreaterThanOrEqual(12)
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:course-content && npm run test:integration -w @hanzi/api -- course-deck-links.integration.test.ts course-assessment.integration.test.ts`

Expected: FAIL because the new decks/checkpoint are missing.

- [ ] **Step 3: Add deterministic decks and a 20-question checkpoint**

Seed from the validated content projection. Checkpoint 2 contains five questions per scored kind, at least 12 questions from Lessons 6–10, and no question from Lessons 11–15.

- [ ] **Step 4: Run GREEN twice**

Run: `npm run validate:course-content && npm run test:integration -w @hanzi/api -- seed.integration.test.ts course-deck-links.integration.test.ts course-assessment.integration.test.ts`

Expected: PASS after two seed runs.

- [ ] **Step 5: Commit**

~~~powershell
git add prisma/seed/hsk1-course.ts prisma/seed/hsk1-course.test.ts content/courses/hsk1 apps/api/test
git commit -m "feat: add HSK1 stage two checkpoint"
~~~

### Task 6: Import and verify Lessons 11–15

**Files:**
- Create: `content/courses/hsk1/lessons/11-xianzai-ji-dian.json`
- Create: `content/courses/hsk1/lessons/12-mingtian-tianqi-zenmeyang.json`
- Create: `content/courses/hsk1/lessons/13-ta-zai-xue-zuo-zhongguo-cai-ne.json`
- Create: `content/courses/hsk1/lessons/14-ta-mai-le-bu-shao-yifu.json`
- Create: `content/courses/hsk1/lessons/15-wo-shi-zuo-feiji-lai-de.json`
- Create: `content/courses/hsk1/reviews/lesson-11-review.md` through `lesson-15-review.md`
- Modify: `content/courses/hsk1/course.json`
- Modify: `content/courses/hsk1/media-manifest.json`
- Create: `apps/web/public/course-media/hsk1/course/11-01.mp3` through `15-04.mp3`
- Create: `apps/web/public/course-media/hsk1/workbook/11-01.mp3` through `15-02.mp3`
- Modify: `packages/course-content/test/loader.test.ts`

**Interfaces:**
- Produces Lessons 11–15 and 30 new audio assets.
- Course total after this task: 15 lessons, 121 lesson audio assets, and one intro.

- [ ] **Step 1: Add failing completion and three-syllable progression tests**

~~~ts
expect(course.lessons).toHaveLength(15)
expect(course.lessons.slice(10).map(item => item.titleZh)).toEqual([
  '现在几点', '明天天气怎么样', '他在学做中国菜呢',
  '她买了不少衣服', '我是坐飞机来的',
])
expect(course.lessons.slice(10).every(hasThreeSyllableTonePractice)).toBe(true)
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:course-content -- loader.test.ts`

Expected: FAIL with Lessons 11–15 missing.

- [ ] **Step 3: Copy exact media and curate content**

Run: `npx tsx scripts/sync-hsk1-media.ts --lessons 11,12,13,14,15`.

Preserve time expressions and `前`; weather with `怎么样/太/会`; ongoing action `在……呢`, telephone numbers and `吧`; completion `了`, `后`, `啊`, `都`; and `是……的` with date expressions. Add the communications culture section after Lesson 15.

- [ ] **Step 4: Run complete content validation**

Run: `npm run validate:course-content && npm run test:course-content`

Expected: PASS with 15 lessons, 121 lesson audio assets, one intro, and the mock audio classified as `reserved-for-hsk1-mock`.

- [ ] **Step 5: Commit**

~~~powershell
git add content/courses/hsk1 apps/web/public/course-media/hsk1 packages/course-content/test/loader.test.ts
git commit -m "content: add HSK1 lessons eleven through fifteen"
~~~

### Task 7: Seed Lessons 11–15, add Checkpoint 3, and enforce full-course invariants

**Files:**
- Modify: `prisma/seed/hsk1-course.ts`
- Modify: `prisma/seed/hsk1-course.test.ts`
- Create: `content/courses/hsk1/checkpoints/checkpoint-03.json`
- Modify: `content/courses/hsk1/course.json`
- Modify: `packages/course-content/src/loader.ts`
- Modify: `packages/course-content/test/loader.test.ts`
- Modify: `apps/api/test/course-deck-links.integration.test.ts`
- Modify: `apps/api/test/course-assessment.integration.test.ts`

**Interfaces:**
- Produces all 15 official decks.
- Produces `hsk1-checkpoint-03`, cumulative across all 15 lessons.
- Produces validator invariants `officialVocabularyCount=150`, `outOfLevelVocabularyCount=10`, `lessonAudioCount=121`, `introAudioCount=1`.

- [ ] **Step 1: Add failing full-course invariants**

~~~ts
it('contains the exact complete HSK1 inventory', async () => {
  const report = await validateCourseRoot(contentRoot)
  expect(report).toMatchObject({
    lessonCount: 15,
    checkpointCount: 3,
    officialVocabularyCount: 150,
    outOfLevelVocabularyCount: 10,
    runtimeAudioCount: 122,
  })
})
~~~

Also assert all 52 writing-character introductions, 17 strokes, 6 stroke-order rules, 7 structures, and 18 components are represented once in the course progression.

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:course-content && npm run test:integration -w @hanzi/api -- course-deck-links.integration.test.ts`

Expected: FAIL until full invariants, final decks, and Checkpoint 3 exist.

- [ ] **Step 3: Implement final seed/checkpoint/invariants**

Checkpoint 3 contains 40 cumulative questions: 10 listening, 10 vocabulary, 10 grammar, and 10 reading. Every five-lesson stage contributes at least 10 questions. Wrong source cards enter review; the checkpoint score remains separate from lesson scores.

- [ ] **Step 4: Run GREEN and seed twice**

Run:

~~~powershell
npm run validate:course-content
npm run test:course-content
npm run test:integration -w @hanzi/api -- seed.integration.test.ts course-deck-links.integration.test.ts course-assessment.integration.test.ts
~~~

Expected: PASS after two seed runs with exactly 15 official lesson decks and stable IDs.

- [ ] **Step 5: Commit**

~~~powershell
git add prisma/seed/hsk1-course.ts prisma/seed/hsk1-course.test.ts content/courses/hsk1 packages/course-content apps/api/test
git commit -m "feat: complete HSK1 course content"
~~~

### Task 8: Add checkpoint UI and complete roadmap states

**Files:**
- Create: `apps/web/src/features/courses/CheckpointPage.vue`
- Create: `apps/web/src/features/courses/CheckpointPage.test.ts`
- Create: `apps/web/src/features/courses/components/CheckpointCard.vue`
- Modify: `apps/web/src/features/courses/course.api.ts`
- Modify: `apps/web/src/features/courses/course.store.ts`
- Modify: `apps/web/src/features/courses/CourseOverviewPage.vue`
- Modify: `apps/web/src/features/courses/CourseOverviewPage.test.ts`
- Modify: `apps/web/src/app/router.ts`
- Modify: `apps/web/src/app/router.test.ts`
- Modify: `apps/web/src/features/dashboard/DashboardPage.vue`
- Modify: `apps/web/src/features/dashboard/DashboardPage.test.ts`

**Interfaces:**
- Produces route `/courses/:courseId/checkpoints/:checkpointId` named `course-checkpoint`.
- Reuses the course assessment store operations with `kind: 'CHECKPOINT'`.

- [ ] **Step 1: Add failing open-access, result, and roadmap tests**

~~~ts
it('allows Checkpoint 3 before all lessons are complete but shows guidance', async () => {
  const wrapper = mountOverview({ completedLessonCount: 2 })
  const link = wrapper.get('[data-testid="checkpoint-hsk1-checkpoint-03"]')
  expect(link.attributes('aria-disabled')).toBeUndefined()
  expect(link.text()).toContain('Khuyến nghị sau Bài 15')
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm test -w @hanzi/web -- CheckpointPage.test.ts CourseOverviewPage.test.ts router.test.ts DashboardPage.test.ts`

Expected: FAIL because checkpoint UI/routes do not exist.

- [ ] **Step 3: Implement the shared assessment experience**

Reuse question rendering and result review from `LessonAssessmentStep`, but show covered lessons, checkpoint score history, and links to each weak lesson. Do not write checkpoint score into `LessonProgress.latestScore`.

Roadmap now renders all 15 lessons and three checkpoints with exact statuses. Dashboard resume chooses the enrollment cursor, never the numerically first incomplete lesson.

- [ ] **Step 4: Run GREEN**

Run: `npm test -w @hanzi/web -- CheckpointPage.test.ts CourseOverviewPage.test.ts router.test.ts DashboardPage.test.ts`

Expected: PASS for mobile/desktop, keyboard navigation, no hard lock, score review, and cross-user request invalidation.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/web/src/features/courses apps/web/src/app/router.ts apps/web/src/app/router.test.ts apps/web/src/features/dashboard
git commit -m "feat: add HSK1 course checkpoints"
~~~

### Task 9: Verify the complete 15-lesson course in Docker

**Files:**
- Modify: `tests/e2e/courses.spec.ts`
- Create: `tests/e2e/course-content-privacy.node-test.ts`
- Modify: `tests/e2e/run.ts`
- Modify: `tests/e2e/output-safety.ts`
- Modify: `README.md`

**Interfaces:**
- Generic `npm run test:e2e` covers all course routes and a checkpoint.
- Static privacy audit recursively rejects private answer/source keys from every pre-submit course response.

- [ ] **Step 1: Add failing full-course and privacy checks**

Add E2E assertions for:

- exact 15 lesson titles and three checkpoint labels;
- opening Lessons 2, 8, and 15 directly without prerequisite locks;
- correct official deck deep-links;
- audio playback from each of the three stages;
- writing characters from early, middle, and late lessons;
- checkpoint result linking back to weak lessons;
- logout/login resume persistence;
- no progress crossover in a second browser context.

- [ ] **Step 2: Run focused tests and confirm RED**

Run:

~~~powershell
npm run test:e2e-lifecycle
npm run test:e2e -- --grep "complete HSK1 course"
~~~

Expected: FAIL until full assertions and privacy audit are wired.

- [ ] **Step 3: Add exhaustive media/content audits**

The node test walks serialized pre-submit responses recursively and rejects key or string substrings matching `correct`, `explanation`, `sourcePage`, `sourcePath`, absolute drive paths, or source filenames. It also requests every runtime media URL and requires status 200, non-empty audio MIME type, and matching manifest length/hash.

- [ ] **Step 4: Run the full serial gate**

Run under Node 24:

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

Expected: every command exits 0; course report is 15 lessons, three checkpoints, 150 in-level words, 10 out-of-level words, and 122 runtime audio assets; E2E output is passed with no artifacts or leaked private values.

- [ ] **Step 5: Commit**

~~~powershell
git add tests/e2e README.md
git commit -m "test: verify complete HSK1 course"
~~~

## Milestone Exit Criteria

- All 15 lessons and three checkpoints are usable, source-reviewed, and backed by stable official decks.
- Course content validates exact vocabulary, writing progression, media inventory, IDs, and private-answer boundaries.
- Direct access, resume, review integration, checkpoint scoring, and user isolation are green.
- The mock-exam audio remains explicitly classified and ready for the final plan.
