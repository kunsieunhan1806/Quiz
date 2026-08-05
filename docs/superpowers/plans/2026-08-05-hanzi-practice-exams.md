# Hanzi HSK Practice Exam Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add short HSK-style listening/reading practice exams with 10 or 20 generated questions, server time limits, autosaved answers, offline retry, idempotent submission, and detailed results.

**Architecture:** Generate and snapshot every question at attempt creation so an in-progress exam cannot change. Keep correct answers server-only until submission, base expiry on server timestamps, use Web Speech only after a server-recorded play action, and make answer/save/submit operations retry-safe.

**Tech Stack:** Existing phases 1–3, Prisma/PostgreSQL JSONB, Fastify, Web Speech API, Vue/Pinia, Vitest fake timers, Playwright network controls.

## Global Constraints

- Complete phase 2 before this plan; phase 3 may be completed before or after phase 4.
- Exams are app-generated practice, never labelled official HSK papers.
- Available lengths are exactly 10 and 20 questions; limits are 10 and 20 minutes.
- Every exam contains listening and reading. Users without browser speech support cannot start.
- Listening allows two play actions per question.
- Do not reveal correctness, the correct option, or explanation before final submission.
- Save each answer immediately; retry with stable idempotency keys; queue offline saves locally.
- All expiry/submission decisions use server time.
- Preserve approved Hanzi visual tokens and keyboard navigation.

## Locked File Additions

```text
apps/api/src/modules/exams/
  exam-generator.ts       pure snapshot generation
  exam.repository.ts      Prisma access
  exam.service.ts         lifecycle/scoring/expiry
  exam.routes.ts          HTTP endpoints
apps/web/src/features/exams/
  exam.api.ts
  exam.store.ts
  exam-queue.ts
  ExamSetupPage.vue
  ExamPage.vue
  ExamResultPage.vue
  components/ExamTimer.vue
  components/ListeningQuestion.vue
  components/ReadingQuestion.vue
packages/shared/src/exams.ts
```

---

### Task 1: Exam Persistence Schema and Migration

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20260805234000_add_practice_exams/migration.sql`
- Create: `apps/api/test/exam-schema.integration.test.ts`
- Modify: `apps/api/test/database.ts`

**Interfaces:**
- Produces `ExamStatus = IN_PROGRESS | SUBMITTED | EXPIRED`.
- Produces `ExamAttempt` and `ExamAnswer`.
- Unique answer key: `(attemptId, questionIndex)`.

- [ ] **Step 1: Write failing schema test**

```ts
// apps/api/test/exam-schema.integration.test.ts
import { beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../src/db/prisma.js'
import { createUser, resetDatabase } from './database.js'

describe('exam schema', () => {
  beforeEach(() => resetDatabase(prisma))

  it('enforces one answer per question and cascades on user deletion', async () => {
    const user = await createUser(prisma)
    const attempt = await prisma.examAttempt.create({
      data: {
        userId: user.id,
        hskLevel: 'HSK1',
        questionCount: 10,
        expiresAt: new Date('2026-08-05T10:10:00Z'),
        questionSnapshot: [],
      },
    })
    await prisma.examAnswer.create({
      data: { attemptId: attempt.id, questionIndex: 0, selectedOption: 'a' },
    })
    await expect(prisma.examAnswer.create({
      data: { attemptId: attempt.id, questionIndex: 0, selectedOption: 'b' },
    })).rejects.toMatchObject({ code: 'P2002' })
    await prisma.user.delete({ where: { id: user.id } })
    expect(await prisma.examAttempt.count()).toBe(0)
  })
})
```

- [ ] **Step 2: Verify failure**

Run: `npm run test:integration -w apps/api -- exam-schema.integration.test.ts`

Expected: FAIL because exam models are absent.

- [ ] **Step 3: Implement schema**

```prisma
enum ExamStatus { IN_PROGRESS SUBMITTED EXPIRED }

model ExamAttempt {
  id               String       @id @default(uuid()) @db.Uuid
  userId           String       @db.Uuid
  hskLevel         HskLevel
  questionCount    Int
  status           ExamStatus   @default(IN_PROGRESS)
  startedAt        DateTime     @default(now())
  expiresAt        DateTime
  submittedAt      DateTime?
  questionSnapshot Json
  score            Int?
  listeningScore   Int?
  readingScore     Int?
  user             User         @relation(fields: [userId], references: [id], onDelete: Cascade)
  answers          ExamAnswer[]
  createdAt        DateTime     @default(now())
  updatedAt        DateTime     @updatedAt
  @@index([userId, startedAt])
  @@index([status, expiresAt])
}

model ExamAnswer {
  id             String      @id @default(uuid()) @db.Uuid
  attemptId      String      @db.Uuid
  questionIndex  Int
  selectedOption String?
  isCorrect      Boolean?
  playCount      Int         @default(0)
  clientAnswerId String?     @unique @db.Uuid
  answeredAt     DateTime?
  attempt        ExamAttempt @relation(fields: [attemptId], references: [id], onDelete: Cascade)
  @@unique([attemptId, questionIndex])
}
```

Add inverse `examAttempts` to `User`.

- [ ] **Step 4: Migrate and verify**

```powershell
npx prisma migrate dev --name add_practice_exams
npm run test:integration -w apps/api -- exam-schema.integration.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add prisma apps/api/test
git commit -m "feat: add practice exam persistence"
```

---

### Task 2: Pure HSK Practice Generator

**Files:**
- Create: `packages/shared/src/exams.ts`
- Create: `apps/api/src/modules/exams/exam-generator.ts`, `exam-generator.test.ts`
- Modify: `packages/shared/src/index.ts`

**Interfaces:**
- Produces internal `ExamQuestionSnapshot` and public `ExamQuestion`.
- Produces `generatePracticeExam(cards, options): ExamQuestionSnapshot[]`.
- Kinds: `LISTENING_WORD`, `LISTENING_SENTENCE`, `READING_MEANING`, `READING_HANZI`, `READING_PINYIN`.

- [ ] **Step 1: Write failing generator tests**

```ts
// apps/api/src/modules/exams/exam-generator.test.ts
import { describe, expect, it } from 'vitest'
import { generatePracticeExam, toPublicQuestion } from './exam-generator.js'
import { starterCards } from '../../../../../prisma/seed/hsk1-starter.js'

describe('generatePracticeExam', () => {
  it.each([10, 20])('creates a balanced %i-question snapshot', (count) => {
    const questions = generatePracticeExam(starterCards, {
      questionCount: count,
      seed: 'attempt-0001',
    })
    expect(questions).toHaveLength(count)
    expect(questions.filter((q) => q.section === 'LISTENING')).toHaveLength(count / 2)
    expect(questions.filter((q) => q.section === 'READING')).toHaveLength(count / 2)
    expect(questions.every((q) =>
      new Set(q.options.map((option) => option.id)).size === q.options.length,
    )).toBe(true)
  })

  it('strips answers and explanations from public questions', () => {
    const [question] = generatePracticeExam(starterCards, {
      questionCount: 10,
      seed: 'attempt-0002',
    })
    const publicQuestion = toPublicQuestion(question, 0)
    expect(publicQuestion).not.toHaveProperty('correctOptionId')
    expect(publicQuestion).not.toHaveProperty('explanation')
  })
})
```

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/api -- exam-generator.test.ts`

Expected: FAIL because generator is missing.

- [ ] **Step 3: Define exact snapshot types**

```ts
type ExamSection = 'LISTENING' | 'READING'
type ExamQuestionKind =
  | 'LISTENING_WORD'
  | 'LISTENING_SENTENCE'
  | 'READING_MEANING'
  | 'READING_HANZI'
  | 'READING_PINYIN'

type ExamQuestionSnapshot = {
  id: string
  section: ExamSection
  kind: ExamQuestionKind
  promptVi: string
  speechText: string | null
  sourceCardId: string
  options: Array<{ id: string; text: string }>
  correctOptionId: string
  explanation: string
}
```

- [ ] **Step 4: Implement deterministic balanced generation**

Move the phase-2 PRNG to `apps/api/src/lib/seeded-random.ts` and reuse it. Split questions 50/50 listening/reading and alternate kinds. Every question has four distinct same-level options. Throw `EXAM_INSUFFICIENT_CARDS` unless at least eight cards with all example fields exist.

Explanations include source hanzi, pinyin, Vietnamese meaning, and example; they do not copy official exam questions.

- [ ] **Step 5: Verify determinism and sanitization**

```powershell
npm run test -w apps/api -- exam-generator.test.ts quiz-generator.test.ts
npm run typecheck
```

Expected: same seed gives byte-equivalent snapshots; public DTOs contain no key/explanation.

- [ ] **Step 6: Commit**

```powershell
git add apps/api/src/lib apps/api/src/modules/exams apps/api/src/modules/study packages/shared
git commit -m "feat: generate HSK practice exam snapshots"
```

---

### Task 3: Exam Lifecycle API

**Files:**
- Create: `apps/api/src/modules/exams/exam.repository.ts`, `exam.service.ts`, `exam.routes.ts`
- Modify: `apps/api/src/app.ts`
- Test: `apps/api/test/exams.integration.test.ts`

**Interfaces:**
- Produces `POST /api/v1/exams`, `GET /api/v1/exams/:id`.
- Produces `PUT /api/v1/exams/:id/answers/:questionIndex`.
- Produces `POST /api/v1/exams/:id/questions/:questionIndex/play`.
- Produces `POST /api/v1/exams/:id/submit` and `GET /api/v1/exams/:id/result`.
- Create input: `{ hskLevel: 'HSK1'; questionCount: 10 | 20 }`.
- Answer input: `{ selectedOption: string; clientAnswerId: string }`.

- [ ] **Step 1: Write failing lifecycle tests**

Cover 10/20-minute expiry, unsupported level 422, ownership 404, sanitization, answer upsert, no pre-submit correctness, two play actions and third 409, section scoring, unavailable early result, and repeated identical submit.

- [ ] **Step 2: Verify failure**

Run: `npm run test:integration -w apps/api -- exams.integration.test.ts`

Expected: FAIL with route not found.

- [ ] **Step 3: Implement start/read**

Load official-seed cards for requested level, create UUID before generation, seed generator with that UUID, set server expiry, persist snapshot, and return sanitized questions plus `serverNow`. GET returns saved selections but not keys/explanations.

- [ ] **Step 4: Implement answer/play**

Answer verifies index/option and upserts by attempt/question; conflicting reuse of clientAnswerId returns 409. Play is listening-only, rejects count >=2, increments atomically, and returns `{ speechText, playCount, remainingPlays }`.

- [ ] **Step 5: Implement idempotent submit/result**

Within a serializable transaction, return stored result if finalized. Otherwise score saved answers against snapshot, populate `isCorrect`, integer 0–100 total/listening/reading, submittedAt, and `SUBMITTED` or `EXPIRED`. Result includes keys/explanations only after finalization.

- [ ] **Step 6: Verify**

```powershell
npm run test:integration -w apps/api -- exams.integration.test.ts
npm run typecheck
```

Expected: PASS; pre-submit JSON has no `correctOptionId` or `explanation`.

- [ ] **Step 7: Commit**

```powershell
git add apps/api
git commit -m "feat: add HSK practice exam lifecycle API"
```

---

### Task 4: Expiry, Concurrency, and Retry Hardening

**Files:**
- Modify: `apps/api/src/modules/exams/exam.service.ts`, `exam.routes.ts`
- Create: `apps/api/test/exam-recovery.integration.test.ts`

**Interfaces:**
- Produces `finalizeExpiredAttempt(attemptId, now)`.
- Produces stable concurrent answer/play/submit behavior.

- [ ] **Step 1: Write failing clock/concurrency tests**

Test answer 1 ms before expiry accepted; at expiry auto-finalized and 409; two concurrent submits identical; answer racing submit either included or rejected; play races never exceed two; database restart preserves progress.

- [ ] **Step 2: Verify failure**

Run: `npm run test:integration -w apps/api -- exam-recovery.integration.test.ts`

Expected: concurrency/expiry cases fail.

- [ ] **Step 3: Centralize lifecycle guard**

Inject `Clock = { now(): Date }`. Every mutation uses it. Use serializable Prisma transactions and retry PostgreSQL serialization errors three times with 10/25/50 ms backoff.

- [ ] **Step 4: Finalize expiry once**

When `now >= expiresAt`, score saved answers once and set `EXPIRED`. Reads return result metadata; answer/play return `EXAM_FINISHED` 409.

- [ ] **Step 5: Verify**

Run: `npm run test:integration -w apps/api -- exam-recovery.integration.test.ts exams.integration.test.ts`

Expected: PASS; playCount <=2 and one stored score.

- [ ] **Step 6: Commit**

```powershell
git add apps/api
git commit -m "fix: harden exam expiry and retries"
```

---

### Task 5: Exam Store, Offline Queue, and Timer

**Files:**
- Create: `apps/web/src/features/exams/exam.api.ts`, `exam.store.ts`, `exam-queue.ts`
- Create: `exam.store.test.ts`, `exam-queue.test.ts`
- Create: `components/ExamTimer.vue`, `ExamTimer.test.ts`

**Interfaces:**
- Produces `useExamStore()` with `start`, `resume`, `saveAnswer`, `play`, `submit`, `flushQueue`.
- Queue key: `hanzi:exam-queue:<userId>:<attemptId>`.
- Timer consumes `expiresAt` and offset derived from `serverNow`.

- [ ] **Step 1: Write failing tests**

Cover a new answer ID when the selected option changes, stable answer ID across retries of the same selection, queue after fetch failure, ordered online flush, delete after 2xx only, no cross-user queue, server-offset countdown, one auto-submit, and reload restoration.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/web -- exam.store.test.ts exam-queue.test.ts ExamTimer.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement queue**

Store `{ questionIndex, selectedOption, clientAnswerId, queuedAt }` only. Generate a fresh UUID when the user changes an option, retain it for every retry of that same save, and validate parsed JSON. Coalesce by question index to newest and flush sequentially.

- [ ] **Step 4: Implement store/timer**

Compute `offsetMs = Date.parse(serverNow) - Date.now()`. Each tick recalculates remaining from absolute timestamps. At zero lock input and submit once.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- exam.store.test.ts exam-queue.test.ts ExamTimer.test.ts
npm run typecheck -w apps/web
```

Expected: PASS with fake timers/offline events.

- [ ] **Step 6: Commit**

```powershell
git add apps/web/src/features/exams
git commit -m "feat: add resilient exam state and timer"
```

---

### Task 6: Setup, Exam, and Result UI

**Files:**
- Create: `apps/web/src/features/exams/ExamSetupPage.vue`, `ExamPage.vue`, `ExamResultPage.vue`
- Create: `components/ListeningQuestion.vue`, `ReadingQuestion.vue`, `ExamProgress.vue`
- Test: `ExamSetupPage.test.ts`, `ExamPage.test.ts`, `ExamResultPage.test.ts`
- Modify: router, `AppLayout.vue`, phase-2 `speech.ts`

**Interfaces:**
- Produces `/exams`, `/exams/:attemptId`, `/exams/:attemptId/result`.
- Keys: 1–4 option, P play, arrows navigate, Ctrl+Enter confirm submit.

- [ ] **Step 1: Write failing page tests**

Setup: HSK1 enabled, 10/20 choice, no-speech block. Session: no feedback, two plays, progress, saved selection, offline badge, server timer, confirmation, expiry, resume. Result: total/listening/reading, time, explanations, retry state.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/web -- ExamSetupPage.test.ts ExamPage.test.ts ExamResultPage.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement setup/guards**

Check speech support. After start navigate to attempt. Guard result until finalized and session route by API ownership/status.

- [ ] **Step 4: Implement session**

Use segmented progress, server timer, clay audio button, paper options, next/previous. Play calls server first, then speaks returned text. The component never receives hidden answer keys.

- [ ] **Step 5: Implement results**

Show percentages, section breakdown, time, and review. Display `Bài luyện mô phỏng` and `Không phải đề thi HSK chính thức`.

- [ ] **Step 6: Verify**

```powershell
npm run test -w apps/web -- ExamSetupPage.test.ts ExamPage.test.ts ExamResultPage.test.ts
npm run typecheck -w apps/web
npm run build -w apps/web
```

Expected: PASS and no pre-submit answer text in HTML.

- [ ] **Step 7: Commit**

```powershell
git add apps/web
git commit -m "feat: add HSK practice exam screens"
```

---

### Task 7: Exam E2E and Final Product Gate

**Files:**
- Create: `tests/e2e/exams.spec.ts`
- Modify: `README.md`, CI workflow

**Interfaces:**
- Produces browser evidence for listening, reading, offline recovery, expiry, and idempotency.

- [ ] **Step 1: Write standard E2E**

Install a deterministic `speechSynthesis`/`SpeechSynthesisUtterance` stub with Playwright `addInitScript`, then register; start 10 questions; play twice; verify the third play is disabled; answer both sections; verify no correctness; submit; verify total/section results.

- [ ] **Step 2: Write offline/reload E2E**

Take answer endpoint offline, answer, verify queue badge, reload/restore, reconnect/flush, submit, and confirm queued answer in result.

- [ ] **Step 3: Write expiry/idempotency E2E**

Advance phase-2 test clock beyond expiry, verify result navigation, issue two submit calls, and compare identical JSON.

- [ ] **Step 4: Run full verification**

```powershell
npm run typecheck
npm run test
npm run test:e2e
docker compose down -v
docker compose up --build -d
curl.exe -f http://localhost:8080/healthz
curl.exe -f http://localhost:8080/api/health
docker compose ps
```

Expected: all checks pass; fresh system seeds and services are healthy.

- [ ] **Step 5: Document and commit**

README covers limits, two-play rule, speech prerequisite, offline queue, result semantics, and disclaimer.

```powershell
git add tests/e2e/exams.spec.ts README.md .github
git commit -m "test: cover HSK practice exam journeys"
```

## Phase-4 Final Completion Gate

```powershell
git status --short
npm run verify:hanzi-data
npm run typecheck
npm run test
npm run test:e2e
docker compose ps
```

Expected: clean worktree; all checks pass; full approved MVP works from a fresh Docker volume.
