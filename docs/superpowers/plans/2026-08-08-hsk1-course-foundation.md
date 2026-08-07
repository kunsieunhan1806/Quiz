# HSK 1 Course Foundation and Lesson 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the reusable HSK course platform and ship Lesson 1 as a complete, production-tested vertical slice.

**Architecture:** Versioned course content and private answer keys live in a new API-only workspace package backed by curated JSON under `content/courses/hsk1`. PostgreSQL stores enrollment, step progress, assessment attempts, revisions, and idempotent mutations; the Vue app receives only public lesson projections through authenticated Fastify routes and reuses the existing Deck, Study, Review, Writing, and Exam boundaries.

**Tech Stack:** Node.js 24.x, TypeScript 5.9, TypeBox, Vue 3, Pinia, Fastify 5, Prisma 7, PostgreSQL 18, Vitest 4, Playwright, Docker Compose.

## Global Constraints

- Treat `E:\STUDY IN HOME\Quiz\Quiz\HSK1` as read-only; never rename, move, edit, or delete a source file.
- Preserve the verified source inventory of 5 PDFs/354 pages and 123 MP3 files/about 4 hours 20 minutes; the source manifest must retain aggregate SHA-256 `e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca`.
- Use the rendered pages and original MP3 files as canonical sources; OCR and speech transcripts are draft aids only.
- Default lesson pace is 25–35 minutes and no lesson, checkpoint, or exam is hard-locked.
- Course content is versioned in the repository; PostgreSQL stores only per-user state and immutable assessment snapshots.
- Audio is copied into the local Docker application and is not uploaded to a third-party service.
- Scores below 70 are `NEEDS_REVIEW`, scores from 70 through 79 are `COMPLETED`, and scores at least 80 are `MASTERED`.
- Do not expose final-assessment correct answers, explanations, source page references, or private content keys before submission.
- Keep all fonts self-hosted and preserve the existing CSP, authentication, privacy, idempotency, and exact-user isolation guarantees.
- Preserve the existing generic `npm run test:e2e` entrypoint and leave the exact development stack healthy after verification.
- Every production change follows TDD: observe RED, implement the smallest complete behavior, observe GREEN, then commit.

---

## File Structure

Create these focused areas:

- `packages/course-content/src/schema.ts` — private runtime schemas and exact content types.
- `packages/course-content/src/loader.ts` — filesystem loader, checksum validation, and public projection.
- `packages/course-content/src/index.ts` — the package's supported exports.
- `content/courses/hsk1/course.json` — version, stages, Lesson 1 registration, and future lesson slots.
- `content/courses/hsk1/lessons/01-ni-hao.json` — curated Lesson 1 content and private answer keys.
- `content/courses/hsk1/media-manifest.json` — stable asset IDs, runtime paths, hashes, and source mappings.
- `content/courses/hsk1/source-manifest.json` — source inventory and aggregate hash.
- `apps/api/src/modules/courses/*` — catalog, progress, and assessment application boundaries.
- `apps/web/src/features/courses/*` — API, store, sync queue, roadmap, lesson workspace, and step components.
- `apps/web/public/course-media/hsk1/*` — sanitized copies of only the audio used at this milestone.

The content package is a runtime dependency of the API only. The web app must never import `@hanzi/course-content`.

### Task 1: Create the private course-content package and validator

**Files:**
- Create: `packages/course-content/package.json`
- Create: `packages/course-content/tsconfig.json`
- Create: `packages/course-content/src/schema.ts`
- Create: `packages/course-content/src/loader.ts`
- Create: `packages/course-content/src/index.ts`
- Create: `packages/course-content/src/cli.ts`
- Create: `packages/course-content/test/loader.test.ts`
- Modify: `package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Produces: `loadCourse(root: string, courseId: string): Promise<PrivateCourse>`
- Produces: `validateCourseRoot(root: string): Promise<CourseValidationReport>`
- Produces: `officialDeckSeeds(course: PrivateCourse): OfficialDeckSeed[]`
- `CourseValidationReport` is `{ courseId: string; lessonCount: number; checkpointCount: number; sourceAudioCount: number; runtimeAudioCount: number }`.

- [ ] **Step 1: Add failing loader and projection tests**

~~~ts
it('loads one exact private lesson with validated assessment references', async () => {
  const course = await loadCourse(fixtureRoot, 'hsk1')
  expect(course.lessons).toHaveLength(1)
  expect(course.lessons[0].id).toBe('hsk1-lesson-01')
  expect(course.lessons[0].assessment.questions.every(question =>
    question.options.some(option => option.id === question.correctOptionId),
  )).toBe(true)
})

it('rejects duplicate IDs and missing media', async () => {
  await expect(validateCourseRoot(invalidFixtureRoot))
    .rejects.toThrow(/duplicate step id.*missing audio asset/i)
})
~~~

- [ ] **Step 2: Run the package test and confirm RED**

Run: `npm test -w @hanzi/course-content`

Expected: FAIL because the workspace and loader do not exist.

- [ ] **Step 3: Implement exact schemas and loader**

Use TypeBox plus `Value.Check`. Define discriminated private steps for `OVERVIEW`, `VOCABULARY`, `DIALOGUE`, `GRAMMAR`, `PRONUNCIATION_WRITING`, and `ASSESSMENT`. The package exports private validated data only; public projection is deliberately deferred to the API presenter after shared contracts exist:

~~~ts
export type PrivateAssessmentQuestion = {
  id: string
  kind: 'LISTENING' | 'READING' | 'VOCABULARY' | 'GRAMMAR'
  prompt: string
  options: Array<{ id: string; text: string }>
  correctOptionId: string
  explanation: string
  sourceCardId: string | null
}

export type OfficialDeckSeed = {
  id: string
  title: string
  description: string
  cards: Array<{
    id: string
    hanzi: string
    pinyin: string
    meaningVi: string
    exampleZh: string
    examplePinyin: string
    exampleVi: string
  }>
}
~~~

The loader must resolve every referenced asset, verify SHA-256, enforce globally unique course/lesson/step/question/option IDs, require exactly one correct option per question, and reject private source paths containing an absolute drive prefix in public projections.

- [ ] **Step 4: Add root scripts and run GREEN**

Add:

~~~json
{
  "scripts": {
    "validate:course-content": "tsx packages/course-content/src/cli.ts content/courses",
    "test:course-content": "npm test -w @hanzi/course-content"
  }
}
~~~

Run: `npm install && npm run test:course-content && npm run typecheck -w @hanzi/course-content`

Expected: PASS with fixture report `lessonCount: 1`.

- [ ] **Step 5: Commit**

~~~powershell
git add package.json package-lock.json packages/course-content
git commit -m "feat: add validated course content package"
~~~

### Task 2: Curate Lesson 1 and copy its exact local audio

**Files:**
- Create: `scripts/sync-hsk1-media.ts`
- Create: `scripts/sync-hsk1-media.test.ts`
- Create: `content/courses/hsk1/course.json`
- Create: `content/courses/hsk1/lessons/01-ni-hao.json`
- Create: `content/courses/hsk1/media-manifest.json`
- Create: `content/courses/hsk1/source-manifest.json`
- Create: `apps/web/public/course-media/hsk1/course/01-01.mp3` through `01-09.mp3`
- Create: `apps/web/public/course-media/hsk1/workbook/01-01.mp3` through `01-05.mp3`

**Interfaces:**
- Consumes: `validateCourseRoot` from Task 1.
- Produces: Lesson ID `hsk1-lesson-01`.
- Produces: official deck ID `10000000-0000-4000-8101-000000000001`.
- Produces: exactly 14 Lesson 1 runtime audio assets.
- Produces: `completionLessonId: 'hsk1-lesson-15'`; Lesson 1 completion must not mark the whole enrollment complete while that configured final lesson is unavailable.

- [ ] **Step 1: Write failing media sync tests**

~~~ts
it('maps Lesson 1 source names to stable ASCII destinations without touching source', async () => {
  const plan = await buildMediaSyncPlan(sourceRoot, runtimeRoot, [1])
  expect(plan.map(item => item.destinationName)).toEqual([
    'course/01-01.mp3', 'course/01-02.mp3', 'course/01-03.mp3',
    'course/01-04.mp3', 'course/01-05.mp3', 'course/01-06.mp3',
    'course/01-07.mp3', 'course/01-08.mp3', 'course/01-09.mp3',
    'workbook/01-01.mp3', 'workbook/01-02.mp3', 'workbook/01-03.mp3',
    'workbook/01-04.mp3', 'workbook/01-05.mp3',
  ])
  expect(await snapshotTree(sourceRoot)).toEqual(before)
})
~~~

- [ ] **Step 2: Run the test and confirm RED**

Run: `npx vitest run scripts/sync-hsk1-media.test.ts`

Expected: FAIL because `buildMediaSyncPlan` does not exist.

- [ ] **Step 3: Implement source discovery, read-only verification, and copying**

The default source root is `path.resolve(process.cwd(), '..', '..', 'HSK1')`; allow an explicit `HANZI_HSK1_SOURCE_DIR`. Reject a destination outside `apps/web/public/course-media/hsk1`, hash every source before and after copying, and never call a write API on the source path.

~~~ts
export async function syncLessons(options: {
  sourceRoot: string
  destinationRoot: string
  lessons: number[]
}): Promise<MediaManifestEntry[]> {
  const plan = await buildMediaSyncPlan(options.sourceRoot, options.destinationRoot, options.lessons)
  for (const item of plan) {
    await mkdir(dirname(item.destinationPath), { recursive: true })
    await copyFile(item.sourcePath, item.destinationPath, constants.COPYFILE_EXCL)
  }
  return Promise.all(plan.map(toManifestEntry))
}
~~~

- [ ] **Step 4: Curate and validate Lesson 1**

Use textbook printed pages 14–19, workbook Lesson 1, answer files, writing-practice pages 2–3, course tracks `01-1` through `01-9`, and workbook tracks `01-1` through `01-5`. The vocabulary set is exactly `你、好、您、你们、对不起、没关系`. Include all six approved lesson steps and at least one final question per scored kind.

Run:

~~~powershell
npx tsx scripts/sync-hsk1-media.ts --lessons 1
npm run validate:course-content
~~~

Expected report: `lessonCount=1`, `checkpointCount=0`, `runtimeAudioCount=14`, and source aggregate hash `e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca`.

- [ ] **Step 5: Commit**

~~~powershell
git add scripts/sync-hsk1-media.ts scripts/sync-hsk1-media.test.ts content/courses/hsk1 apps/web/public/course-media/hsk1
git commit -m "content: add verified HSK1 lesson one"
~~~

### Task 3: Add course progress and assessment persistence

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20260808010000_add_course_progress/migration.sql`
- Create: `apps/api/test/course-schema.integration.test.ts`
- Modify: `apps/api/test/database.ts`

**Interfaces:**
- Produces Prisma models `CourseEnrollment`, `LessonProgress`, `LessonStepProgress`, `CourseProgressMutation`, `CourseAssessmentAttempt`, `CourseAssessmentAnswer`, and `CourseAssessmentMutation`.
- Adds `COURSE` to `StudyMode`.
- Adds enums `CourseEnrollmentStatus`, `LessonProgressStatus`, `CourseAssessmentKind`, `CourseAssessmentStatus`, and `CourseAssessmentMutationKind`.

- [ ] **Step 1: Write failing schema tests**

~~~ts
it('enforces one enrollment and one lesson progress per user', async () => {
  await prisma.courseEnrollment.create({ data: enrollment })
  await expect(prisma.courseEnrollment.create({ data: enrollment }))
    .rejects.toMatchObject({ code: 'P2002' })
})

it('cascades course progress and assessment rows on user deletion', async () => {
  await seedCompleteCourseGraph(userId)
  await prisma.user.delete({ where: { id: userId } })
  expect(await countCourseRows(userId)).toEqual([0, 0, 0, 0, 0, 0, 0])
})
~~~

- [ ] **Step 2: Run migration tests and confirm RED**

Run: `npm run test:integration -w @hanzi/api -- course-schema.integration.test.ts`

Expected: FAIL because the Prisma models are missing.

- [ ] **Step 3: Implement the schema and SQL migration**

Use UUID primary keys and these uniqueness rules:

~~~prisma
model CourseEnrollment {
  id              String @id @default(uuid()) @db.Uuid
  userId          String @db.Uuid
  courseId        String
  courseVersion   Int
  status          CourseEnrollmentStatus @default(IN_PROGRESS)
  currentLessonId String?
  currentStepId   String?
  startedAt       DateTime
  completedAt     DateTime?
  user            User @relation(fields: [userId], references: [id], onDelete: Cascade)
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
  @@unique([userId, courseId])
}

model LessonProgress {
  id            String @id @default(uuid()) @db.Uuid
  userId        String @db.Uuid
  courseId      String
  courseVersion Int
  lessonId      String
  status        LessonProgressStatus @default(IN_PROGRESS)
  currentStepId String
  latestScore   Int?
  bestScore     Int?
  attemptCount  Int @default(0)
  studySeconds  Int @default(0)
  revision      Int @default(0)
  startedAt     DateTime
  completedAt   DateTime?
  user          User @relation(fields: [userId], references: [id], onDelete: Cascade)
  steps         LessonStepProgress[]
  @@unique([userId, courseId, lessonId])
}
~~~

Progress and assessment mutations each use unique `(userId, idempotencyKey)`; both store `requestHash`, `canonicalStatus`, and `canonicalOutcome`. Progress mutations also store `lessonProgressId` and `stepId`. Assessment answers use unique `(attemptId, questionIndex)`; attempt snapshots and canonical outcomes are JSON. Add all reverse relations on `User`.

- [ ] **Step 4: Generate Prisma and run GREEN**

Run:

~~~powershell
npm run prisma:generate
npm run test:integration -w @hanzi/api -- course-schema.integration.test.ts
npm run typecheck -w @hanzi/api
~~~

Expected: PASS and migration applies from both an empty database and the current schema.

- [ ] **Step 5: Commit**

~~~powershell
git add prisma apps/api/test/course-schema.integration.test.ts apps/api/test/database.ts
git commit -m "feat: persist course learning progress"
~~~

### Task 4: Define public course API contracts

**Files:**
- Create: `packages/shared/src/courses.ts`
- Create: `packages/shared/test/courses.test.ts`
- Modify: `packages/shared/src/index.ts`
- Modify: `packages/shared/src/study.ts`
- Modify: `apps/api/src/errors.ts`

**Interfaces:**
- Produces `CourseCatalogResponse`, `CourseDetailResponse`, `CourseLessonResponse`, `CourseProgressResponse`.
- Produces `EnrollCourseInput`, `SaveLessonStepInput`, `StartCourseAssessmentInput`, `SaveCourseAssessmentAnswerInput`.
- Produces `CourseAssessmentAttemptResponse`, `CourseAssessmentAnswerResponse`, and `CourseAssessmentResultResponse`.

- [ ] **Step 1: Add failing exact-contract tests**

~~~ts
it('accepts public lesson data and rejects answer leakage', () => {
  expect(Value.Check(CourseLessonResponse, lessonResponse)).toBe(true)
  expect(Value.Check(CourseLessonResponse, {
    ...lessonResponse,
    correctOptionId: optionId,
  })).toBe(false)
})

it.each([
  [69, 'NEEDS_REVIEW'],
  [70, 'COMPLETED'],
  [79, 'COMPLETED'],
  [80, 'MASTERED'],
])('maps score %i to %s', (score, status) => {
  expect(lessonStatusForScore(score)).toBe(status)
})
~~~

- [ ] **Step 2: Run shared tests and confirm RED**

Run: `npm test -w @hanzi/shared -- courses.test.ts`

Expected: FAIL because `courses.ts` does not exist.

- [ ] **Step 3: Implement strict TypeBox contracts**

Every object uses `additionalProperties: false`. IDs from content use the pattern `^[a-z0-9][a-z0-9-]{1,79}$`; database IDs remain UUID. Step progress writes require:

~~~ts
export const SaveLessonStepInput = Type.Object({
  expectedRevision: Type.Integer({ minimum: 0 }),
  completed: Type.Boolean(),
  score: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
  state: Type.Record(Type.String({ maxLength: 80 }), JsonScalar),
}, { additionalProperties: false })
~~~

Assessment responses expose prompt/options/progress but omit correct answers and explanations until `CourseAssessmentResultResponse`.

- [ ] **Step 4: Run GREEN and export contracts**

Run: `npm test -w @hanzi/shared && npm run build -w @hanzi/shared`

Expected: PASS and `@hanzi/shared` exports all course types.

- [ ] **Step 5: Commit**

~~~powershell
git add packages/shared apps/api/src/errors.ts
git commit -m "feat: define course API contracts"
~~~

### Task 5: Serve authenticated catalog and sanitized Lesson 1 content

**Files:**
- Modify: `apps/api/package.json`
- Create: `apps/api/src/modules/courses/course.repository.ts`
- Create: `apps/api/src/modules/courses/course.service.ts`
- Create: `apps/api/src/modules/courses/course.routes.ts`
- Create: `apps/api/src/modules/courses/course.presenter.ts`
- Create: `apps/api/src/modules/courses/course.service.test.ts`
- Create: `apps/api/test/course-content.integration.test.ts`
- Modify: `apps/api/src/app.ts`

**Interfaces:**
- Produces `GET /api/v1/courses`.
- Produces `GET /api/v1/courses/:courseId`.
- Produces `GET /api/v1/courses/:courseId/lessons/:lessonId`.
- `CourseRepository` owns database reads only; `CourseContentProvider` owns immutable content reads.

- [ ] **Step 1: Add failing auth, projection, and cache tests**

~~~ts
it('requires auth and never returns private lesson keys', async () => {
  expect((await app.inject({ method: 'GET', url: '/api/v1/courses' })).statusCode).toBe(401)
  const response = await app.inject({
    method: 'GET',
    url: '/api/v1/courses/hsk1/lessons/hsk1-lesson-01',
    headers: auth(token),
  })
  expect(response.statusCode).toBe(200)
  expect(response.headers['cache-control']).toBe('private, no-store')
  expect(response.body).not.toMatch(/correctOptionId|explanation|sourcePage|sourcePath/)
})
~~~

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `npm run test:integration -w @hanzi/api -- course-content.integration.test.ts`

Expected: FAIL with route not found.

- [ ] **Step 3: Implement provider, service, and routes**

Use dependency injection in `buildApp`:

~~~ts
export type CourseContentProvider = {
  listCourses(): CourseCatalogItem[]
  getCourse(courseId: string): PrivateCourse | null
  getLesson(courseId: string, lessonId: string): PrivateLesson | null
}

export class CourseService {
  constructor(
    private readonly content: CourseContentProvider,
    private readonly repository: CourseRepository,
    private readonly clock: Clock,
  ) {}
}
~~~

`course.presenter.ts` is the only public projection boundary. It maps the private step union to the shared public contracts and turns the private assessment into `{ questionCount, kinds }` only. Return `COURSE_NOT_FOUND` and `COURSE_LESSON_NOT_FOUND` as 404 without revealing filesystem paths. Add `cache-control: private, no-store` to all `/api/v1/courses` responses.

- [ ] **Step 4: Run GREEN**

Run: `npm test -w @hanzi/api -- course.service.test.ts && npm run test:integration -w @hanzi/api -- course-content.integration.test.ts`

Expected: PASS; serialized response contains no private keys recursively.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/api/package.json apps/api/src/app.ts apps/api/src/modules/courses apps/api/test/course-content.integration.test.ts package-lock.json
git commit -m "feat: expose private HSK course catalog"
~~~

### Task 6: Implement enrollment and revision-safe step progress

**Files:**
- Modify: `apps/api/src/modules/courses/course.repository.ts`
- Modify: `apps/api/src/modules/courses/course.service.ts`
- Modify: `apps/api/src/modules/courses/course.routes.ts`
- Modify: `apps/api/src/modules/study/study.service.ts`
- Modify: `apps/api/test/study-sessions.integration.test.ts`
- Create: `apps/api/test/course-progress.integration.test.ts`

**Interfaces:**
- Produces `POST /api/v1/courses/:courseId/enrollment`.
- Produces `GET /api/v1/courses/:courseId/progress`.
- Produces `PUT /api/v1/courses/:courseId/lessons/:lessonId/steps/:stepId/progress`.
- The write endpoint requires `Idempotency-Key` and `expectedRevision`.

- [ ] **Step 1: Add failing lifecycle, isolation, retry, and stale-write tests**

~~~ts
it('replays the same step write and rejects a stale different write', async () => {
  const first = await saveStep(token, lessonId, stepId, key, {
    expectedRevision: 0, completed: true, state: {},
  })
  const replay = await saveStep(token, lessonId, stepId, key, {
    expectedRevision: 0, completed: true, state: {},
  })
  expect(replay.body).toBe(first.body)
  const stale = await saveStep(token, lessonId, stepId, randomUUID(), {
    expectedRevision: 0, completed: false, state: {},
  })
  expectApiError(stale, 409, 'COURSE_PROGRESS_STALE')
})
~~~

Also prove user B receives 404 for user A's write-derived identifiers and that a repeated enrollment returns the same row.

Add a StudySession case proving `{ mode: 'COURSE', deckId: null }` starts and completes, while FLASHCARD, QUIZ, and WRITING still require a visible deck and REVIEW keeps its existing nullable-deck behavior.

- [ ] **Step 2: Run the focused integration test and confirm RED**

Run: `npm run test:integration -w @hanzi/api -- course-progress.integration.test.ts`

Expected: FAIL because progress routes are absent.

- [ ] **Step 3: Implement transaction locking and canonical replay**

Lock in this order: User → CourseEnrollment → LessonProgress → LessonStepProgress. Compute a canonical SHA-256 request hash from course, lesson, step, revision, and body. On success:

~~~ts
const nextRevision = progress.revision + 1
await repository.upsertStep(transaction, {
  lessonProgressId: progress.id,
  stepId,
  completed: input.completed,
  score: input.score ?? null,
  state: input.state,
})
await repository.advanceProgress(transaction, progress.id, {
  currentStepId: nextStepId,
  revision: nextRevision,
})
~~~

Enrollment and lesson IDs must exist in the current course version. Unknown or removed IDs fail closed.

Change the StudyService deck rule to:

~~~ts
const decklessModes: StudyMode[] = ['REVIEW', 'COURSE']
if (!decklessModes.includes(input.mode) && deckId === null) validation('deckId')
~~~

- [ ] **Step 4: Run GREEN and concurrency coverage**

Run: `npm run test:integration -w @hanzi/api -- course-progress.integration.test.ts`

Expected: PASS for idempotent replay, stale revisions, concurrent writes, logout/user isolation, and restart persistence.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/api/src/modules/courses apps/api/test/course-progress.integration.test.ts
git commit -m "feat: save revision-safe course progress"
~~~

### Task 7: Implement the private Lesson 1 assessment lifecycle

**Files:**
- Modify: `apps/api/src/modules/courses/course.repository.ts`
- Modify: `apps/api/src/modules/courses/course.service.ts`
- Modify: `apps/api/src/modules/courses/course.routes.ts`
- Create: `apps/api/src/modules/courses/course-assessment.ts`
- Create: `apps/api/src/modules/courses/course-assessment.test.ts`
- Create: `apps/api/test/course-assessment.integration.test.ts`

**Interfaces:**
- Produces `POST /api/v1/courses/:courseId/lessons/:lessonId/assessments`.
- Produces `PUT /api/v1/course-assessments/:attemptId/answers/:questionIndex`.
- Produces `POST /api/v1/course-assessments/:attemptId/submit`.
- Produces `GET /api/v1/course-assessments/:attemptId/result`.

- [ ] **Step 1: Add failing privacy and scoring tests**

~~~ts
it('does not expose answers before submit and maps the final status', async () => {
  const started = await startAssessment(token, lessonId)
  expect(JSON.stringify(started.json())).not.toMatch(/correctOptionId|explanation/)
  await answerAll(started.json(), token, correctFor(80))
  const result = await submitAssessment(token, started.json().attemptId)
  expect(result.json()).toMatchObject({ score: 80, lessonStatus: 'MASTERED' })
})
~~~

Add cases for 69, 70, 79, 80, changed-body idempotency conflict, stale answer revision, double submit, and user isolation.

- [ ] **Step 2: Run tests and confirm RED**

Run: `npm test -w @hanzi/api -- course-assessment.test.ts && npm run test:integration -w @hanzi/api -- course-assessment.integration.test.ts`

Expected: FAIL because assessment functions and routes are missing.

- [ ] **Step 3: Implement snapshot, public projection, and transactional submission**

Create deterministic UUID question/option snapshots from content IDs plus attempt UUID. Persist the private snapshot before returning public questions. Submission locks user, lesson progress, attempt, and answers; then scores and updates progress in one transaction:

~~~ts
export function lessonStatusForScore(score: number): LessonProgressStatus {
  if (score < 70) return 'NEEDS_REVIEW'
  if (score < 80) return 'COMPLETED'
  return 'MASTERED'
}
~~~

For wrong questions with `sourceCardId`, upsert a due ReviewState at the submission time without reducing an existing earlier due date. Store and replay canonical mutation outcomes without transport-only `serverNow`.

For every submitted answer, create one `StudyAttempt` with mode `COURSE`, the source deck/card IDs when present, `isCorrect`, and validated metadata `{ courseId, lessonId, assessmentAttemptId, questionId }`. Derive stable per-question UUID idempotency keys from the assessment attempt so replay cannot duplicate attempts. Update the user's streak once in the same transaction. Complete the assessment step, update latest/best score and enrollment cursor, and mark enrollment `COMPLETED` only when the configured `completionLessonId` exists and is submitted.

- [ ] **Step 4: Run GREEN and recursive leakage audit**

Run:

~~~powershell
npm test -w @hanzi/api -- course-assessment.test.ts
npm run test:integration -w @hanzi/api -- course-assessment.integration.test.ts
~~~

Expected: PASS and recursive key/value scans find no correct answer, explanation, or source reference before submit.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/api/src/modules/courses apps/api/test/course-assessment.integration.test.ts
git commit -m "feat: add secure lesson assessments"
~~~

### Task 8: Seed the official Lesson 1 deck with stable identities

**Files:**
- Create: `prisma/seed/hsk1-course.ts`
- Create: `prisma/seed/hsk1-course.test.ts`
- Modify: `prisma/seed.ts`
- Modify: `apps/api/test/seed.integration.test.ts`

**Interfaces:**
- Produces deck `10000000-0000-4000-8101-000000000001`.
- Produces six stable cards for `你、好、您、你们、对不起、没关系`.
- Preserves the existing 30-card starter deck and IDs.

- [ ] **Step 1: Add failing idempotent seed tests**

~~~ts
it('seeds Lesson 1 twice without changing IDs or duplicating rows', async () => {
  await seedDatabase(prisma)
  const first = await lessonOneSnapshot(prisma)
  await seedDatabase(prisma)
  expect(await lessonOneSnapshot(prisma)).toEqual(first)
  expect(first.cards).toHaveLength(6)
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm run test:integration -w @hanzi/api -- seed.integration.test.ts`

Expected: FAIL because the official lesson deck is absent.

- [ ] **Step 3: Implement deterministic lesson deck data and seeding**

Derive card UUIDs as `10000000-0000-4000-8201-000000000001` through `...000006`. Validate exact order, completeness, unique Hanzi, and the deck reference in `01-ni-hao.json`. Upsert the deck and cards inside the existing seed transaction; delete only stale cards belonging to that exact deck.

- [ ] **Step 4: Run GREEN**

Run: `npm run test:integration -w @hanzi/api -- seed.integration.test.ts && npm run validate:course-content`

Expected: PASS; starter remains 30 cards and Lesson 1 contains exactly six.

- [ ] **Step 5: Commit**

~~~powershell
git add prisma/seed.ts prisma/seed/hsk1-course.ts prisma/seed/hsk1-course.test.ts apps/api/test/seed.integration.test.ts
git commit -m "feat: seed official HSK1 lesson deck"
~~~

### Task 9: Add the frontend course client, store, and safe sync queue

**Files:**
- Create: `apps/web/src/features/courses/course.api.ts`
- Create: `apps/web/src/features/courses/course.api.test.ts`
- Create: `apps/web/src/features/courses/course.store.ts`
- Create: `apps/web/src/features/courses/course.store.test.ts`
- Create: `apps/web/src/features/courses/course-sync-queue.ts`
- Create: `apps/web/src/features/courses/course-sync-queue.test.ts`
- Modify: `apps/web/src/features/study/study.api.ts`
- Modify: `apps/web/src/features/study/study.api.test.ts`

**Interfaces:**
- Produces Pinia store `useCourseStore`.
- Produces queue key `hanzi:course-progress:v1:<userId>:<courseId>`.
- Store actions: `loadCatalog`, `loadCourse`, `loadLesson`, `enroll`, `startCourseSession`, `completeCourseSession`, `saveStep`, `startAssessment`, `saveAssessmentAnswer`, `submitAssessment`, `flushPending`, `reset`.

- [ ] **Step 1: Add failing API and queue tests**

~~~ts
it('namespaces pending progress by exact authenticated user', () => {
  const a = createCourseSyncQueue(storage, 'user-a', 'hsk1')
  const b = createCourseSyncQueue(storage, 'user-b', 'hsk1')
  a.enqueue(operation)
  expect(b.read()).toEqual([])
})

it('clears in-memory course state and aborts old requests on logout', async () => {
  const pending = deferred<Response>()
  vi.mocked(fetch).mockReturnValueOnce(pending.promise)
  const request = store.loadCourse('hsk1')
  auth.user = null
  pending.resolve(json(course))
  await request
  expect(store.course).toBeNull()
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm test -w @hanzi/web -- course.api.test.ts course-sync-queue.test.ts course.store.test.ts`

Expected: FAIL because the feature files do not exist.

- [ ] **Step 3: Implement authorized requests and queue semantics**

Use `authorizedFetch`, `cache: 'no-store'`, AbortSignal forwarding, lower-case UUID idempotency keys, and sanitized Vietnamese network errors. The queue stores only course/lesson/step IDs, expected revision, body, key, and creation time. It never stores access tokens, answer keys, or content.

On logout: abort requests, remove listeners, discard in-memory data, and retain only the prior user's namespaced pending progress. Never flush it under another user.

Extend the existing study client to send `{ mode: 'COURSE', deckId: null }`. The course store owns the returned session ID, completes it on `Lưu và nghỉ` or successful lesson submission, and abandons an unclosed session after a crash rather than fabricating duration.

- [ ] **Step 4: Run GREEN**

Run: `npm test -w @hanzi/web -- course.api.test.ts course-sync-queue.test.ts course.store.test.ts`

Expected: PASS for online save, offline enqueue, same-user replay, conflict stop, and cross-user isolation.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/web/src/features/courses
git commit -m "feat: add resilient course client"
~~~

### Task 10: Add course routes, navigation, roadmap, and dashboard resume

**Files:**
- Create: `apps/web/src/features/courses/CourseListPage.vue`
- Create: `apps/web/src/features/courses/CourseListPage.test.ts`
- Create: `apps/web/src/features/courses/CourseOverviewPage.vue`
- Create: `apps/web/src/features/courses/CourseOverviewPage.test.ts`
- Create: `apps/web/src/features/courses/LessonPage.vue`
- Create: `apps/web/src/features/courses/LessonPage.test.ts`
- Modify: `apps/web/src/app/router.ts`
- Modify: `apps/web/src/app/router.test.ts`
- Modify: `apps/web/src/layouts/AppLayout.vue`
- Modify: `apps/web/src/layouts/AppLayout.test.ts`
- Modify: `apps/web/src/features/dashboard/DashboardPage.vue`
- Modify: `apps/web/src/features/dashboard/DashboardPage.test.ts`

**Interfaces:**
- Produces route names `courses`, `course-overview`, and `course-lesson`.
- Produces a `Tiếp tục học` card derived from `CourseProgressResponse`.

- [ ] **Step 1: Add failing route and rendering tests**

~~~ts
expect(router.resolve({ name: 'course-overview', params: { courseId: 'hsk1' } }).href)
  .toBe('/courses/hsk1')
expect(wrapper.get('[data-testid="course-nav"]').attributes('href')).toBe('/courses')
expect(wrapper.get('[data-testid="continue-course"]').text()).toContain('Bài 1')
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm test -w @hanzi/web -- router.test.ts AppLayout.test.ts CourseListPage.test.ts CourseOverviewPage.test.ts DashboardPage.test.ts`

Expected: FAIL because the routes and pages are absent.

- [ ] **Step 3: Implement authenticated pages and states**

Add:

~~~ts
{ path: '/courses', component: AppLayout, meta: { requiresAuth: true }, children: [
  { path: '', name: 'courses', component: CourseListPage },
  { path: ':courseId', name: 'course-overview', component: CourseOverviewPage },
  { path: ':courseId/lessons/:lessonId', name: 'course-lesson', component: LessonPage },
] }
~~~

The roadmap shows three stages, all 15 planned lesson cards, and unavailable future content as `Sắp bổ sung` in this milestone rather than fake completion. Lesson 1 is open; no card uses a disabled control to imply a hard prerequisite. Add a minimal `LessonPage` shell that loads Lesson 1, renders the six step labels, and keeps the existing route buildable; Task 11 replaces its shell body with focused step components. Dashboard resume renders only for an enrolled user and never displays a prior user's pending response.

- [ ] **Step 4: Run GREEN and accessibility assertions**

Run: `npm test -w @hanzi/web -- router.test.ts AppLayout.test.ts CourseListPage.test.ts CourseOverviewPage.test.ts DashboardPage.test.ts`

Expected: PASS with named landmarks, visible focus, and one-column mobile CSS.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/web/src/app apps/web/src/layouts apps/web/src/features/courses apps/web/src/features/dashboard
git commit -m "feat: add HSK course roadmap"
~~~

### Task 11: Build the complete Lesson 1 workspace

**Files:**
- Modify: `apps/web/src/features/courses/LessonPage.vue`
- Modify: `apps/web/src/features/courses/LessonPage.test.ts`
- Create: `apps/web/src/features/courses/components/LessonStepNav.vue`
- Create: `apps/web/src/features/courses/components/CourseAudioPlayer.vue`
- Create: `apps/web/src/features/courses/components/OverviewStep.vue`
- Create: `apps/web/src/features/courses/components/VocabularyStep.vue`
- Create: `apps/web/src/features/courses/components/DialogueStep.vue`
- Create: `apps/web/src/features/courses/components/GrammarStep.vue`
- Create: `apps/web/src/features/courses/components/PronunciationWritingStep.vue`
- Create: `apps/web/src/features/courses/components/LessonAssessmentStep.vue`
- Create: `apps/web/src/features/courses/components/course-components.test.ts`

**Interfaces:**
- Consumes the exact public step union from Task 4 and `useCourseStore` from Task 9.
- Emits only `complete`, `save-and-exit`, assessment answer, and audio control events.
- Deep-links to `study-flashcards`, `study-quiz`, and `study-writing` with Lesson 1's official deck ID.

- [ ] **Step 1: Add failing interaction tests**

~~~ts
it('toggles Hanzi, pinyin, and Vietnamese independently', async () => {
  const wrapper = mount(DialogueStep, { props: { step: dialogue } })
  await wrapper.get('[data-testid="toggle-pinyin"]').trigger('click')
  expect(wrapper.find('[lang="zh-Latn-pinyin"]').exists()).toBe(false)
  expect(wrapper.get('[lang="zh-Hans"]').isVisible()).toBe(true)
})

it('saves the exact current step before leaving', async () => {
  await wrapper.get('[data-testid="save-and-exit"]').trigger('click')
  expect(courseStore.saveStep).toHaveBeenCalledWith(
    'hsk1', 'hsk1-lesson-01', currentStep.id, expect.any(Object),
  )
  expect(router.currentRoute.value.name).toBe('course-overview')
})
~~~

- [ ] **Step 2: Run and confirm RED**

Run: `npm test -w @hanzi/web -- LessonPage.test.ts course-components.test.ts`

Expected: FAIL because workspace components do not exist.

- [ ] **Step 3: Implement focused step components**

`CourseAudioPlayer` uses a native `HTMLAudioElement`, supports only `0.75` and `1`, exposes a transcript, stops at an optional segment end, and reports load/play failure without advancing progress. Cancel audio on route/user/step changes.

`PronunciationWritingStep` lists the Lesson 1 pronunciation targets and routes CJK practice to the existing writing page. If a character has no stroke data, show retry/skip for that character only.

`LessonAssessmentStep` renders server-issued questions and does not calculate the final score in the browser.

- [ ] **Step 4: Run GREEN and component suite**

Run: `npm test -w @hanzi/web -- LessonPage.test.ts course-components.test.ts WritingPage.test.ts`

Expected: PASS for desktop/mobile step navigation, toggles, audio error, save-and-exit, final result, and writing deep-link.

- [ ] **Step 5: Commit**

~~~powershell
git add apps/web/src/features/courses
git commit -m "feat: deliver interactive HSK1 lesson one"
~~~

### Task 12: Integrate build, Docker, and the Lesson 1 E2E journey

**Files:**
- Modify: `Dockerfile.api`
- Modify: `Dockerfile.web`
- Modify: `package.json`
- Modify: `apps/web/package.json`
- Create: `tests/e2e/courses.spec.ts`
- Modify: `tests/e2e/run.ts`
- Modify: `tests/e2e/output-safety.ts`
- Modify: `README.md`

**Interfaces:**
- `npm run validate:course-content` runs before production builds.
- Generic `npm run test:e2e` includes `courses.spec.ts`.
- API runtime image contains `content/courses` and `@hanzi/course-content`; web image contains Lesson 1 media.

- [ ] **Step 1: Add failing Docker/static and E2E checks**

The E2E path is: register → open HSK 1 → begin Lesson 1 → complete overview → reload page → resume exact next step → toggle transcript/pinyin → play bundled audio → open writing → return → submit a score of at least 80 → see `Nắm vững` on roadmap and dashboard.

Add a second browser context proving no progress crossover and an offline save proving `Đang chờ đồng bộ` becomes saved after reconnection.

- [ ] **Step 2: Run focused checks and confirm RED**

Run:

~~~powershell
npm run validate:course-content
npm run test:e2e -- --grep "HSK course"
~~~

Expected: FAIL until build wiring and the new spec are included.

- [ ] **Step 3: Wire production builds**

Add content validation to root `build` preflight without running concurrent Prisma generators. In `Dockerfile.api`, copy course-content package metadata before `npm ci`, build it before API, and copy its dist plus `content/courses` into runtime. Keep media under Vite public output; do not loosen CSP.

- [ ] **Step 4: Run the full serial gate**

Run in this order under Node 24:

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

Expected: all commands exit 0; persisted E2E status is `passed`, failed test count is 0, output safety finds no artifacts, isolated Docker resources are removed, and the exact dev stack remains healthy.

If the Windows host returns `EPERM` while creating the existing Hanzi-data symlink fixtures, rerun the exact unmodified `npm run test` command in an isolated Linux Node 24 environment with the repository mounted read-only and temporary build output writable. Do not skip, filter, or edit the symlink tests.

- [ ] **Step 5: Commit**

~~~powershell
git add Dockerfile.api Dockerfile.web package.json apps/web/package.json tests/e2e README.md
git commit -m "test: verify HSK1 course foundation"
~~~

## Milestone Exit Criteria

- Lesson 1 is a complete, accessible, authenticated learning journey with original local audio.
- Resume, offline queue, revision conflicts, idempotency, user isolation, and answer privacy are covered.
- Existing starter deck, study loop, writing, and exam behavior remain green.
- The content schema and UI can accept Lessons 2–15 without changing public interfaces.
