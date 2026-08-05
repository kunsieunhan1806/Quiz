# Hanzi Study Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add flashcards, immediate-feedback quizzes, server-authoritative spaced repetition, study sessions, Web Speech pronunciation, and progress dashboards to the working Hanzi core platform.

**Architecture:** Extend the phase-1 Prisma model with review and session records. Keep scheduling, scoring, streaks, and statistics in pure/server services; Vue renders server results and never computes authoritative due dates.

**Tech Stack:** Existing phase-1 stack plus Web Speech API, Vitest fake timers, PostgreSQL JSONB, and Playwright.

## Global Constraints

- Complete `2026-08-05-hanzi-core-platform.md` first and begin from its clean completion gate.
- Labels remain Vietnamese; Chinese content remains Simplified Chinese.
- API stores all timestamps in UTC; streak boundaries use `User.timezone`.
- The four ratings are `AGAIN`/Quên, `HARD`/Khó, `GOOD`/Tốt, `EASY`/Dễ.
- Access tokens stay in memory and every study endpoint requires authentication.
- Web Speech is progressive enhancement for study; absence of `zh-CN` never blocks text study.
- Preserve phase-1 visual tokens and keyboard accessibility.
- Commit one independently tested deliverable per task.

## Locked File Additions

```text
apps/api/src/modules/study/
  srs.ts                  pure scheduling function
  quiz-generator.ts       pure deterministic quiz generation
  study.repository.ts     Prisma access
  study.service.ts        sessions, attempts, streaks, stats
  study.routes.ts         HTTP layer
apps/web/src/features/study/
  study.api.ts            API calls
  study.store.ts          active session/review state
  speech.ts               Web Speech wrapper
  FlashcardPage.vue
  ReviewPage.vue
  QuizPage.vue
  components/             card, rating, question, session summary
apps/web/src/features/dashboard/
  dashboard.api.ts
  DashboardPage.vue
packages/shared/src/study.ts
```

---

### Task 1: Study Persistence Schema and Migration

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20260805231000_add_study_loop/migration.sql`
- Create: `apps/api/test/study-schema.integration.test.ts`
- Modify: `apps/api/test/database.ts`

**Interfaces:**
- Produces enums `StudyMode`, `ReviewRating`.
- Produces models `ReviewState`, `StudyAttempt`, `StudySession`.
- Produces unique review key `(userId, cardId)`.

- [ ] **Step 1: Write the failing relational test**

```ts
// apps/api/test/study-schema.integration.test.ts
import { beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../src/db/prisma.js'
import { createUserWithDeck, resetDatabase } from './database.js'

describe('study schema', () => {
  beforeEach(() => resetDatabase(prisma))

  it('keeps one review state per user and card and cascades card deletion', async () => {
    const { user, deck, cards } = await createUserWithDeck(prisma, 2)
    await prisma.reviewState.create({
      data: {
        userId: user.id,
        cardId: cards[0].id,
        dueAt: new Date('2026-08-05T00:00:00Z'),
      },
    })
    await expect(prisma.reviewState.create({
      data: {
        userId: user.id,
        cardId: cards[0].id,
        dueAt: new Date('2026-08-06T00:00:00Z'),
      },
    })).rejects.toMatchObject({ code: 'P2002' })
    await prisma.deck.delete({ where: { id: deck.id } })
    expect(await prisma.reviewState.count()).toBe(0)
  })
})
```

- [ ] **Step 2: Verify failure**

Run: `npm run test:integration -w apps/api -- study-schema.integration.test.ts`

Expected: FAIL because `reviewState` does not exist on PrismaClient.

- [ ] **Step 3: Extend the schema**

```prisma
enum StudyMode { FLASHCARD QUIZ REVIEW WRITING }
enum ReviewRating { AGAIN HARD GOOD EASY }

model ReviewState {
  id           String   @id @default(uuid()) @db.Uuid
  userId       String   @db.Uuid
  cardId       String   @db.Uuid
  dueAt        DateTime
  intervalDays Int      @default(0)
  easeFactor   Float    @default(2.5)
  repetitions  Int      @default(0)
  lapses       Int      @default(0)
  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  card         Card     @relation(fields: [cardId], references: [id], onDelete: Cascade)
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  @@unique([userId, cardId])
  @@index([userId, dueAt])
}

model StudyAttempt {
  id         String        @id @default(uuid()) @db.Uuid
  userId     String        @db.Uuid
  deckId     String?       @db.Uuid
  cardId     String?       @db.Uuid
  sessionId  String?       @db.Uuid
  mode       StudyMode
  rating     ReviewRating?
  isCorrect  Boolean?
  metadata   Json?
  answeredAt DateTime      @default(now())
  user       User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  deck       Deck?         @relation(fields: [deckId], references: [id], onDelete: SetNull)
  card       Card?         @relation(fields: [cardId], references: [id], onDelete: SetNull)
  session    StudySession? @relation(fields: [sessionId], references: [id], onDelete: SetNull)
  @@index([userId, answeredAt])
  @@index([cardId])
}

model StudySession {
  id             String         @id @default(uuid()) @db.Uuid
  userId         String         @db.Uuid
  deckId         String?        @db.Uuid
  mode           StudyMode
  startedAt      DateTime       @default(now())
  endedAt        DateTime?
  durationSeconds Int?
  completedItems Int            @default(0)
  user           User           @relation(fields: [userId], references: [id], onDelete: Cascade)
  deck           Deck?          @relation(fields: [deckId], references: [id], onDelete: SetNull)
  attempts       StudyAttempt[]
  @@index([userId, startedAt])
}
```

Add inverse relations to `User`, `Deck`, and `Card`.

- [ ] **Step 4: Migrate and verify**

```powershell
npx prisma migrate dev --name add_study_loop
npm run test:integration -w apps/api -- study-schema.integration.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add prisma apps/api/test
git commit -m "feat: add study persistence models"
```

---

### Task 2: Pure Spaced-Repetition Scheduler

**Files:**
- Create: `apps/api/src/modules/study/srs.ts`
- Create: `apps/api/src/modules/study/srs.test.ts`

**Interfaces:**
- Produces `scheduleReview(input: ReviewScheduleInput): ReviewScheduleResult`.
- Input: current state, rating, and explicit `now`.
- Result: `dueAt`, `intervalDays`, `easeFactor`, `repetitions`, `lapses`.

- [ ] **Step 1: Write the complete failing rating table**

```ts
// apps/api/src/modules/study/srs.test.ts
import { describe, expect, it } from 'vitest'
import { scheduleReview } from './srs.js'

const now = new Date('2026-08-05T10:00:00.000Z')
const fresh = { intervalDays: 0, easeFactor: 2.5, repetitions: 0, lapses: 0 }

describe('scheduleReview', () => {
  it.each([
    ['AGAIN', 0, 2.3, 0, 1, '2026-08-05T10:10:00.000Z'],
    ['HARD', 1, 2.35, 0, 0, '2026-08-06T10:00:00.000Z'],
    ['GOOD', 1, 2.5, 1, 0, '2026-08-06T10:00:00.000Z'],
    ['EASY', 3, 2.65, 1, 0, '2026-08-08T10:00:00.000Z'],
  ] as const)('%s schedules a fresh card', (
    rating, intervalDays, easeFactor, repetitions, lapses, dueAt,
  ) => {
    expect(scheduleReview({ current: fresh, rating, now })).toEqual({
      intervalDays,
      easeFactor,
      repetitions,
      lapses,
      dueAt: new Date(dueAt),
    })
  })

  it('uses second and mature intervals and clamps ease', () => {
    const secondGood = scheduleReview({
      current: { intervalDays: 1, easeFactor: 2.5, repetitions: 1, lapses: 0 },
      rating: 'GOOD',
      now,
    })
    expect(secondGood.intervalDays).toBe(3)
    const matureEasy = scheduleReview({
      current: { intervalDays: 10, easeFactor: 2.8, repetitions: 5, lapses: 1 },
      rating: 'EASY',
      now,
    })
    expect(matureEasy.intervalDays).toBe(37)
    expect(matureEasy.easeFactor).toBe(2.8)
  })
})
```

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/api -- srs.test.ts`

Expected: FAIL because `scheduleReview` is missing.

- [ ] **Step 3: Implement the exact algorithm**

```ts
export type ReviewRating = 'AGAIN' | 'HARD' | 'GOOD' | 'EASY'
export type ReviewStateValue = {
  intervalDays: number
  easeFactor: number
  repetitions: number
  lapses: number
}
export type ReviewScheduleInput = {
  current: ReviewStateValue
  rating: ReviewRating
  now: Date
}
export type ReviewScheduleResult = ReviewStateValue & { dueAt: Date }

const clampEase = (value: number) => Math.min(2.8, Math.max(1.3, value))
const addDays = (now: Date, days: number) =>
  new Date(now.getTime() + days * 86_400_000)

export function scheduleReview(input: ReviewScheduleInput): ReviewScheduleResult {
  const { current, rating, now } = input
  if (rating === 'AGAIN') {
    return {
      intervalDays: 0,
      easeFactor: clampEase(current.easeFactor - 0.2),
      repetitions: 0,
      lapses: current.lapses + 1,
      dueAt: new Date(now.getTime() + 600_000),
    }
  }
  if (rating === 'HARD') {
    const intervalDays = Math.max(1, Math.ceil(current.intervalDays * 1.2))
    return {
      intervalDays,
      easeFactor: clampEase(current.easeFactor - 0.15),
      repetitions: current.repetitions,
      lapses: current.lapses,
      dueAt: addDays(now, intervalDays),
    }
  }
  if (rating === 'GOOD') {
    const intervalDays = current.repetitions === 0
      ? 1
      : current.repetitions === 1
        ? 3
        : Math.ceil(current.intervalDays * current.easeFactor)
    return {
      intervalDays,
      easeFactor: clampEase(current.easeFactor),
      repetitions: current.repetitions + 1,
      lapses: current.lapses,
      dueAt: addDays(now, intervalDays),
    }
  }
  const easeFactor = clampEase(current.easeFactor + 0.15)
  const intervalDays = current.repetitions === 0
    ? 3
    : current.repetitions === 1
      ? 7
      : Math.ceil(current.intervalDays * current.easeFactor * 1.3)
  return {
    intervalDays,
    easeFactor,
    repetitions: current.repetitions + 1,
    lapses: current.lapses,
    dueAt: addDays(now, intervalDays),
  }
}
```

- [ ] **Step 4: Verify scheduler**

Run: `npm run test -w apps/api -- srs.test.ts`

Expected: PASS for every table row and clamp case.

- [ ] **Step 5: Commit**

```powershell
git add apps/api/src/modules/study/srs.ts apps/api/src/modules/study/srs.test.ts
git commit -m "feat: add spaced repetition scheduler"
```

---

### Task 3: Study Sessions, Review Queue, Ratings, and Streaks

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20260805232000_add_attempt_idempotency/migration.sql`
- Create: `packages/shared/src/study.ts`
- Create: `apps/api/src/modules/study/study.repository.ts`, `study.service.ts`, `study.routes.ts`
- Modify: `apps/api/src/app.ts`, `packages/shared/src/index.ts`
- Test: `apps/api/test/review.integration.test.ts`, `study-sessions.integration.test.ts`

**Interfaces:**
- Produces `POST /api/v1/study/sessions`, `POST /api/v1/study/sessions/:id/complete`.
- Produces `GET /api/v1/review/due?deckId=&limit=` and `POST /api/v1/review/:cardId/rate`.
- Produces `GET /api/v1/users/me/stats`.

- [ ] **Step 1: Write failing integration tests**

Cover: new cards become due on first review request; only accessible deck cards appear; limit maximum 100; rating upserts state and attempt atomically; duplicate retry with the same `Idempotency-Key` returns the same result; completed session caps duration at 7,200 seconds; abandoned session contributes zero; streak uses `Asia/Bangkok` date boundary.

- [ ] **Step 2: Verify red state**

Run: `npm run test:integration -w apps/api -- review.integration.test.ts study-sessions.integration.test.ts`

Expected: FAIL with missing routes.

- [ ] **Step 3: Define contracts**

`StartStudySessionInput = { deckId?: string; mode: StudyMode }`. `CompleteStudySessionInput = { completedItems: number; endedAt: string }`. `RateCardInput = { rating: ReviewRating; sessionId: string; clientAttemptId: string }`. Persist the stable retry identifier in a dedicated `StudyAttempt.clientAttemptId String? @unique` column added by this task; do not hide it inside JSON metadata.

- [ ] **Step 4: Implement transactional services**

`rateCard` verifies card access, reads/defaults review state, calls `scheduleReview` with server time, upserts state, creates attempt, and updates streak in one transaction. `completeSession` uses server `startedAt` and clamps client `endedAt` between startedAt and now; duration is 0–7,200 seconds.

Add `clientAttemptId String? @unique @db.Uuid` to `StudyAttempt`, create migration `add_attempt_idempotency`, and run `npx prisma migrate dev --name add_attempt_idempotency` before the integration suite.

- [ ] **Step 5: Implement stats**

Return:

```ts
type DashboardStats = {
  dueCount: number
  currentStreak: number
  studiedMinutesThisWeek: number
  attemptsThisWeek: number
  accuracyPercent: number | null
  recentDecks: Array<{
    id: string
    title: string
    cardCount: number
    dueCount: number
    lastStudiedAt: string | null
  }>
}
```

Week starts Monday in user timezone. Accuracy excludes flashcard flips without correctness.

- [ ] **Step 6: Verify**

```powershell
npm run test:integration -w apps/api -- review.integration.test.ts study-sessions.integration.test.ts
npm run typecheck
```

Expected: PASS, including duplicate-rating and timezone cases.

- [ ] **Step 7: Commit**

```powershell
git add prisma apps/api packages/shared
git commit -m "feat: add review sessions streaks and stats"
```

---

### Task 4: Deterministic Deck Quiz Generator and API

**Files:**
- Create: `apps/api/src/modules/study/quiz-generator.ts`, `quiz-generator.test.ts`
- Modify: `apps/api/src/modules/study/study.service.ts`, `study.routes.ts`
- Test: `apps/api/test/quiz.integration.test.ts`

**Interfaces:**
- Produces `generateDeckQuiz(cards, options): QuizQuestion[]`.
- Produces `POST /api/v1/study/quiz` and `POST /api/v1/study/quiz/answer`.
- Question types: `HANZI_TO_MEANING`, `MEANING_TO_HANZI`, `PINYIN_TO_HANZI`.

- [ ] **Step 1: Write failing pure tests**

Test deterministic order for seed `quiz:<userId>:<deckId>:<date>`, no correct option duplicated, 4 options when deck has at least 4 cards, fallback to all distinct options for 2–3 cards, requested count bounded by 1–50, and no answer field in public question DTO.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/api -- quiz-generator.test.ts`

Expected: FAIL because generator is absent.

- [ ] **Step 3: Implement seeded generation**

Use a local deterministic PRNG from a SHA-256 seed converted to four uint32 values. Return internal questions with `correctOptionId`, then map to `QuizQuestionPublic` without that property. The answer endpoint receives `questionToken`: a signed 15-minute JWT containing user, deck, card, type, and correct option.

- [ ] **Step 4: Write and run API integration tests**

Test private access, signed token tampering 400, correct/incorrect attempt persistence, and immediate Vietnamese explanation built from the source card.

Run: `npm run test:integration -w apps/api -- quiz.integration.test.ts`

Expected before route implementation: FAIL.

- [ ] **Step 5: Implement routes and verify**

The answer response is `{ isCorrect, correctOptionId, explanation }`. Record mode `QUIZ` and session ID. Reject expired/mismatched-user tokens.

```powershell
npm run test -w apps/api -- quiz-generator.test.ts
npm run test:integration -w apps/api -- quiz.integration.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add apps/api packages/shared
git commit -m "feat: add deck quiz generation and scoring"
```

---

### Task 5: Study Client, Session Store, and Speech Adapter

**Files:**
- Create: `apps/web/src/features/study/study.api.ts`, `study.store.ts`, `speech.ts`
- Test: `study.store.test.ts`, `speech.test.ts`
- Modify: `apps/web/src/features/decks/DeckDetailPage.vue`

**Interfaces:**
- Produces `useStudyStore()` with `startSession`, `completeSession`, `loadDue`, `rateCard`.
- Produces `createSpeechAdapter(window): { supported; speak(text); cancel() }`.
- Consumes phase-2 APIs from Tasks 3–4.

- [ ] **Step 1: Write failing store/speech tests**

Test session IDs forwarded to every mutation, double complete suppressed, rating locked while pending, retry reuses clientAttemptId, preferred `zh-CN` voice, fallback to first `zh` voice, and unsupported state without throwing.

- [ ] **Step 2: Verify failures**

Run: `npm run test -w apps/web -- study.store.test.ts speech.test.ts`

Expected: FAIL with missing modules.

- [ ] **Step 3: Implement API/store**

Generate `clientAttemptId` once per displayed card and retain it across retries. Keep active session only in memory; on route unload, complete best-effort using `fetch(..., { keepalive: true })` with the last completed count.

- [ ] **Step 4: Implement speech**

Cancel prior utterance, set `lang = 'zh-CN'`, rate 0.85, select exact `zh-CN` then any `zh` voice, and expose a non-blocking unsupported status. Never call an external TTS endpoint.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- study.store.test.ts speech.test.ts
npm run typecheck -w apps/web
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add apps/web
git commit -m "feat: add study client sessions and speech"
```

---

### Task 6: Flashcard and Due-Review Experiences

**Files:**
- Create: `apps/web/src/features/study/FlashcardPage.vue`, `ReviewPage.vue`
- Create: `components/StudyCard.vue`, `RatingControls.vue`, `SessionSummary.vue`
- Test: `FlashcardPage.test.ts`, `ReviewPage.test.ts`
- Modify: `apps/web/src/app/router.ts`, `DeckDetailPage.vue`, `AppLayout.vue`

**Interfaces:**
- Produces routes `/study/:deckId/flashcards` and `/review`.
- Keyboard: Space flips; R speaks; 1/2/3/4 rate Again/Hard/Good/Easy after reveal.
- Flashcard mode can reverse direction; review mode follows server due order.

- [ ] **Step 1: Write failing interaction tests**

Cover hidden back before flip, keyboard flip/speech, reverse mode, rating disabled before reveal, one rating request per card, four Vietnamese labels, progress, empty due state, and completion summary.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/web -- FlashcardPage.test.ts ReviewPage.test.ts`

Expected: FAIL because pages/components are absent.

- [ ] **Step 3: Implement StudyCard**

Render hanzi with a CJK-safe font, pinyin, meaning, optional example trio, and labelled speaker. Use CSS 3D flip only when `prefers-reduced-motion` allows; otherwise swap instantly. Move focus to the revealed heading after keyboard flip.

- [ ] **Step 4: Implement pages**

Start/complete server sessions. Flashcards iterate a deck without changing review schedule unless the user uses rating controls. Review loads due cards and displays server-returned next due copy after rating.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- FlashcardPage.test.ts ReviewPage.test.ts
npm run typecheck -w apps/web
```

Expected: PASS for pointer and keyboard cases.

- [ ] **Step 6: Commit**

```powershell
git add apps/web
git commit -m "feat: add flashcard and review experiences"
```

---

### Task 7: Quiz UI and Dashboard

**Files:**
- Create: `apps/web/src/features/study/QuizPage.vue`, `components/QuizQuestion.vue`
- Create: `apps/web/src/features/dashboard/dashboard.api.ts`, `DashboardPage.vue`, `ProfilePage.vue`
- Test: `QuizPage.test.ts`, `DashboardPage.test.ts`, `ProfilePage.test.ts`
- Modify: router and `AppLayout.vue`

**Interfaces:**
- Produces route `/study/:deckId/quiz` and authenticated home `/app`.
- Dashboard consumes `DashboardStats` from Task 3.
- Quiz shows feedback immediately; exam phase 4 will deliberately not reuse that feedback behavior.

- [ ] **Step 1: Write failing tests**

Quiz: option selection, signed-token answer request, immediate correct/incorrect state, explanation, next question, completed summary. Dashboard: due CTA, null accuracy copy, recent deck cards, weekly bars, streak, loading skeleton, retryable error, zero-state. Profile: display name, HSK label, streak/attempt/minute metrics, timezone update from the browser, and logout.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/web -- QuizPage.test.ts DashboardPage.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement QuizPage**

Start a `QUIZ` StudySession, request 10 questions or fewer when deck is smaller, lock options after answer, announce feedback with `aria-live="polite"`, and complete the session after the final question.

- [ ] **Step 4: Implement DashboardPage**

Use approved cream/clay/olive layout. Render exact metrics from the API; do not calculate weekly totals in Vue. Due CTA routes to `/review`. Recent deck CTAs route to detail.

Implement `ProfilePage` at `/profile`. On first authenticated mount, compare `Intl.DateTimeFormat().resolvedOptions().timeZone` with `user.timezone`; if different and valid, call `PATCH /users/me`, update the auth store, and never retry more than once per session.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- QuizPage.test.ts DashboardPage.test.ts ProfilePage.test.ts
npm run typecheck -w apps/web
npm run build -w apps/web
```

Expected: PASS and production build succeeds.

- [ ] **Step 6: Commit**

```powershell
git add apps/web
git commit -m "feat: add quiz and learning dashboard"
```

---

### Task 8: Study E2E and Completion Gate

**Files:**
- Create: `tests/e2e/study-loop.spec.ts`
- Modify: `README.md`, CI workflow if phase-2 paths need explicit coverage

**Interfaces:**
- Consumes the full phase-2 stack.
- Produces regression coverage for schedule persistence, speech fallback, sessions, and stats.

- [ ] **Step 1: Write the failing E2E journey**

Register a learner; open the seed deck; complete a flashcard session; run a quiz; rate one due card `GOOD`; reload/login; assert the card is no longer due and dashboard values increased.

- [ ] **Step 2: Add deterministic time setup**

Expose test-only clock injection only under `NODE_ENV=test` and bind it to a secret E2E header configured in Compose. Production builds must reject the header. Advance 24 hours and verify the `GOOD` card becomes due again.

- [ ] **Step 3: Add unsupported-speech test**

Stub `window.speechSynthesis` as undefined and verify study remains usable with the Vietnamese fallback message.

- [ ] **Step 4: Run full verification**

```powershell
npm run typecheck
npm run test
npm run test:e2e
docker compose ps
```

Expected: all pass and runtime services remain healthy.

- [ ] **Step 5: Document and commit**

Document keyboard shortcuts and the browser-speech fallback.

```powershell
git add tests/e2e/study-loop.spec.ts README.md .github
git commit -m "test: cover Hanzi study loop"
```

## Phase-2 Completion Gate

```powershell
git status --short
npm run typecheck
npm run test
npm run test:e2e
```

Expected: clean worktree; all checks pass; scheduling remains stable across logout/restart.
