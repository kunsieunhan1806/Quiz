# Hanzi Study Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add flashcards, immediate-feedback quizzes, server-authoritative spaced repetition, study sessions, Web Speech pronunciation, and progress dashboards to the working Hanzi core platform.

**Architecture:** Extend the landed phase-1 Prisma model with review, session, attempt, and server-side quiz snapshot records. A single study service owns attempt idempotency, scheduling, streaks, scoring, and statistics; every time-dependent path receives an injected `Clock`, and Vue renders server results without calculating due dates or authoritative progress.

**Tech Stack:** Existing Vue 3, Fastify 5, TypeBox, Prisma 7, PostgreSQL, Pinia, Vitest, Web Speech API, Docker Compose, and Playwright stack.

## Global Constraints

- Begin at clean core-platform completion commit `ff74ca4dad61e83e84d84c67342aed62312f52f9`.
- The latest landed migration is `20260806080000_stable_cards_and_deck_versions`; every new migration name must sort after `20260806080000`.
- Labels remain Vietnamese; Chinese content remains Simplified Chinese.
- API stores timestamps as UTC instants; local calendar dates, seven-day buckets, and streak boundaries use the current `User.timezone` IANA identifier.
- The four ratings are `AGAIN`/Quên, `HARD`/Khó, `GOOD`/Tốt, `EASY`/Dễ.
- Access tokens stay in memory. Every `/api/v1/study/*`, `/api/v1/review/*`, `/api/v1/users/me/stats`, `/study/*`, `/review`, `/app`, and `/profile` route requires authentication; the existing public deck-detail route remains public for `PUBLIC` decks.
- Every attempt-producing mutation uses the required HTTP `Idempotency-Key` header. The body must not carry a second retry identifier.
- Web Speech is progressive enhancement for study; absence of a `zh-CN` voice never blocks text study.
- Preserve phase-1 visual tokens, keyboard accessibility, stable saved-card UUIDs, and the official seed card identities.
- GET routes are read-only. They must not create `ReviewState`, `StudyAttempt`, or `StudySession` records.
- Every deck/study transaction follows one global order: resolve required IDs without locks, then lock `User` → `Deck` when present → `StudySession` when present → `Card` plus `ReviewState`, or `QuizQuestionSnapshot`; make no authorization or mutation decision from the nonlocking reads, and revalidate only the invariants applicable to that operation after the locks are held. Deck mutations, study starts/issuance, and ratings require their current deck/card ownership, visibility, and relationship invariants. Quiz answer and answer replay are deliberately snapshot-authoritative: they validate the issued user/session/open `QUIZ` mode, JTI/token/options/expiry/idempotency invariants but do not require current source `Deck`/`Card` existence, visibility, or relationship. Lock the source `Deck` in the global position when it still exists; if it became private or was deleted, continue with the issued snapshot rules rather than rejecting the answer.
- Commit one independently tested deliverable per task. Do not combine task commits.

## Locked File Additions

```text
apps/api/src/modules/study/
  clock.ts                Clock interface and SystemClock
  srs.ts                  pure scheduling function
  quiz-generator.ts       pure deterministic quiz generation
  study.repository.ts     Prisma access and deterministic row locks
  study.service.ts        sessions, attempts, streaks, stats, quiz snapshots
  study.routes.ts         authenticated TypeBox HTTP layer
apps/api/src/plugins/
  test-clock.ts           test-only, header-scoped Clock adapter
apps/web/src/features/study/
  study.api.ts            authenticated API calls
  study.store.ts          active session/review state and retry keys
  speech.ts               Web Speech wrapper
  FlashcardPage.vue
  ReviewPage.vue
  QuizPage.vue
  components/             card, rating, question, session summary
apps/web/src/features/dashboard/
  dashboard.api.ts
  DashboardPage.vue
  ProfilePage.vue
packages/shared/src/study.ts
prisma/migrations/20260806090000_add_study_loop/migration.sql
```

---

### Task 1: Study Persistence Schema and Monotonic Migration

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20260806090000_add_study_loop/migration.sql`
- Create: `apps/api/test/study-schema.integration.test.ts`
- Create: `apps/api/test/study-migration.integration.test.ts`
- Modify: `apps/api/test/database.ts`

**Interfaces:**
- Produces enums `StudyMode`, `ReviewRating`, and `QuizQuestionType`.
- Produces models `ReviewState`, `StudyAttempt`, `StudySession`, `QuizIssuance`, and `QuizQuestionSnapshot`.
- Produces unique keys `(userId, cardId)`, attempt `(userId, idempotencyKey)`, issuance `(userId, idempotencyKey)`, `(userId, quizQuestionJti)`, issuance `sessionId`, and quiz snapshot `jti`/`tokenHash`.
- Preserves every pre-existing `User`, `Deck`, and `Card` UUID and never creates review state during migration or reseeding.

- [ ] **Step 1: Write the failing relational and migration tests**

Add explicit tests with these fixtures and assertions:

```ts
it('scopes attempt and quiz-issuance retry UUIDs to a user', async () => {
  const key = randomUUID()
  const first = await createAttemptFixture({ userId: userA.id, idempotencyKey: key })
  await expect(createAttemptFixture({ userId: userB.id, idempotencyKey: key })).resolves.toBeDefined()
  await expect(createAttemptFixture({ userId: userA.id, idempotencyKey: key }))
    .rejects.toMatchObject({ code: 'P2002' })
  expect(first.idempotencyKey).toBe(key)
  await createQuizIssuanceFixture({ userId: userA.id, sessionId: sessionA.id, idempotencyKey: key })
  await expect(createQuizIssuanceFixture({ userId: userB.id, sessionId: sessionB.id, idempotencyKey: key }))
    .resolves.toBeDefined()
  await expect(createQuizIssuanceFixture({ userId: userA.id, sessionId: sessionC.id, idempotencyKey: key }))
    .rejects.toMatchObject({ code: 'P2002' })
})

it('applies the complete migration chain to an empty public schema', async () => {
  await recreatePublicSchema()
  await applyAllMigrationsInLexicalOrder()
  await expectStudyConstraints()
})

it('upgrades 20260806080000 data without changing user, deck, or card identity', async () => {
  await migrateThrough('20260806080000_stable_cards_and_deck_versions')
  const before = await insertUpgradeFixtureWithOfficialAndUserCards()
  await applyMigration('20260806090000_add_study_loop')
  expect(await readIdentityFixture()).toEqual(before)
  expect(await prisma.reviewState.count()).toBe(0)
})

it('reseeds after upgrade without duplicate decks, cards, or study rows', async () => {
  await seedDatabase(prisma)
  await applyMigration('20260806090000_add_study_loop')
  await seedDatabase(prisma)
  expect(await officialDeckCount()).toBe(1)
  expect(await officialCardIds()).toEqual(STABLE_OFFICIAL_CARD_IDS)
  expect(await prisma.reviewState.count()).toBe(0)
  expect(await prisma.studyAttempt.count()).toBe(0)
})
```

The migration test must read real SQL files from `prisma/migrations`, assert that the new directory sorts after `20260806080000_stable_cards_and_deck_versions`, and restore the latest schema in `afterEach` so a failed upgrade case cannot poison later integration tests.

Define the named fixture helpers locally in `study-migration.integration.test.ts`: `recreatePublicSchema` drops/recreates only the test database's `public` schema after `assertSafeTestDatabaseUrl`; `applyAllMigrationsInLexicalOrder`, `migrateThrough`, and `applyMigration` execute the real SQL through a dedicated `pg.Client`; `insertUpgradeFixtureWithOfficialAndUserCards` returns the exact user/deck/card UUID arrays later read by `readIdentityFixture`; and `STABLE_OFFICIAL_CARD_IDS` is `Array.from({ length: 30 }, (_, index) => \`00000000-0000-4000-8100-${String(index + 1).padStart(12, '0')}\`)`. Keep these helpers in the test file, not production code.

- [ ] **Step 2: Verify the red state**

Run:

```powershell
npm run test:integration -w apps/api -- study-schema.integration.test.ts study-migration.integration.test.ts
```

Expected: FAIL because the study tables and `20260806090000_add_study_loop` do not exist.

- [ ] **Step 3: Extend the Prisma schema with the exact persistence contract**

Use these fields and constraints; add inverse relations to `User`, `Deck`, and `Card`:

```prisma
enum StudyMode { FLASHCARD QUIZ REVIEW WRITING }
enum ReviewRating { AGAIN HARD GOOD EASY }
enum QuizQuestionType { HANZI_TO_MEANING MEANING_TO_HANZI PINYIN_TO_HANZI }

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

model StudySession {
  id              String         @id @default(uuid()) @db.Uuid
  userId          String         @db.Uuid
  deckId          String?        @db.Uuid
  mode            StudyMode
  startedAt       DateTime
  endedAt         DateTime?
  durationSeconds Int?
  completedItems  Int            @default(0)
  user            User           @relation(fields: [userId], references: [id], onDelete: Cascade)
  deck            Deck?          @relation(fields: [deckId], references: [id], onDelete: SetNull)
  attempts        StudyAttempt[]
  quizIssuance    QuizIssuance?
  quizQuestions   QuizQuestionSnapshot[]
  @@index([userId, startedAt])
}

model StudyAttempt {
  id              String        @id @default(uuid()) @db.Uuid
  userId          String        @db.Uuid
  deckId          String?       @db.Uuid
  cardId          String?       @db.Uuid
  sessionId       String?       @db.Uuid
  mode            StudyMode
  rating          ReviewRating?
  isCorrect       Boolean?
  metadata        Json?
  answeredAt      DateTime
  idempotencyKey  String        @db.Uuid
  requestHash     String        @db.Char(64)
  resultSnapshot  Json
  quizQuestionJti String?       @db.Uuid
  user            User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  deck            Deck?         @relation(fields: [deckId], references: [id], onDelete: SetNull)
  card            Card?         @relation(fields: [cardId], references: [id], onDelete: SetNull)
  session         StudySession? @relation(fields: [sessionId], references: [id], onDelete: SetNull)
  @@unique([userId, idempotencyKey])
  @@unique([userId, quizQuestionJti])
  @@index([userId, answeredAt])
  @@index([cardId])
}

model QuizIssuance {
  id                 String                 @id @default(uuid()) @db.Uuid
  userId             String                 @db.Uuid
  sessionId          String                 @unique @db.Uuid
  idempotencyKey     String                 @db.Uuid
  requestHash        String                 @db.Char(64)
  responseCiphertext Bytes                  @db.ByteA
  responseNonce      Bytes                  @db.ByteA
  responseTag        Bytes                  @db.ByteA
  user               User                   @relation(fields: [userId], references: [id], onDelete: Cascade)
  session            StudySession           @relation(fields: [sessionId], references: [id], onDelete: Cascade)
  questions          QuizQuestionSnapshot[]
  createdAt          DateTime               @default(now())
  updatedAt          DateTime               @updatedAt
  @@unique([userId, idempotencyKey])
}

model QuizQuestionSnapshot {
  id              String           @id @default(uuid()) @db.Uuid
  jti             String           @unique @db.Uuid
  tokenHash       String           @unique @db.Char(64)
  issuanceId      String           @db.Uuid
  userId          String           @db.Uuid
  deckId          String?          @db.Uuid
  cardId          String?          @db.Uuid
  sessionId       String?          @db.Uuid
  position        Int
  type            QuizQuestionType
  prompt          String
  options         Json
  correctOptionId String
  explanation     String
  expiresAt       DateTime
  issuance        QuizIssuance     @relation(fields: [issuanceId], references: [id], onDelete: Cascade)
  user            User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  deck            Deck?            @relation(fields: [deckId], references: [id], onDelete: SetNull)
  card            Card?            @relation(fields: [cardId], references: [id], onDelete: SetNull)
  session         StudySession?     @relation(fields: [sessionId], references: [id], onDelete: SetNull)
  createdAt       DateTime          @default(now())
  @@unique([issuanceId, position])
  @@index([userId, expiresAt])
}
```

Add inverse `quizIssuances`/`quizQuestions` relations to `User`. `startedAt` and `answeredAt` deliberately have no database `now()` default: the API writes the injected `Clock` instant so tests and production use the same path. `StudyAttempt.resultSnapshot` stores the exact successful answer/rating DTO for byte-equivalent semantic replay; it never contains secrets. `QuizIssuance` stores request identity plus only AES-GCM ciphertext/nonce/tag for the recoverable response—never plaintext question tokens or plaintext response JSON.

- [ ] **Step 4: Write the migration SQL and verify fresh plus upgrade paths**

Create only `20260806090000_add_study_loop/migration.sql`; do not regenerate an earlier timestamp and do not edit landed migration SQL. The migration creates enums/tables/foreign keys/indexes without updating `User`, `Deck`, or `Card` rows.

Run:

```powershell
npx prisma generate
npm run test:integration -w apps/api -- study-schema.integration.test.ts study-migration.integration.test.ts seed.integration.test.ts
```

Expected: PASS for empty-schema migration, upgrade identity preservation, repeated seed, cascade behavior, and tenant-scoped uniqueness.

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
- Consumes a current state, rating, and explicit UTC `now` instant; never reads `Date.now()`.
- Produces `dueAt`, `intervalDays`, `easeFactor`, `repetitions`, and `lapses`.

- [ ] **Step 1: Write the complete failing rating table**

```ts
const now = new Date('2026-08-05T10:00:00.000Z')
const fresh = { intervalDays: 0, easeFactor: 2.5, repetitions: 0, lapses: 0 }

it.each([
  ['AGAIN', 0, 2.3, 0, 1, '2026-08-05T10:10:00.000Z'],
  ['HARD', 1, 2.35, 0, 0, '2026-08-06T10:00:00.000Z'],
  ['GOOD', 1, 2.5, 1, 0, '2026-08-06T10:00:00.000Z'],
  ['EASY', 3, 2.65, 1, 0, '2026-08-08T10:00:00.000Z'],
] as const)('%s schedules a fresh card', (rating, intervalDays, easeFactor, repetitions, lapses, dueAt) => {
  expect(scheduleReview({ current: fresh, rating, now })).toEqual({
    intervalDays, easeFactor, repetitions, lapses, dueAt: new Date(dueAt),
  })
})
```

Also assert second `GOOD` = 3 days, second `EASY` = 7 days, mature intervals round upward, ease clamps at 1.30/2.80, inputs remain unmodified, and the same input returns the same result regardless of process timezone.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/api -- srs.test.ts`

Expected: FAIL because `scheduleReview` is missing.

- [ ] **Step 3: Implement the exact algorithm**

```ts
export type ReviewRating = 'AGAIN' | 'HARD' | 'GOOD' | 'EASY'
export type ReviewStateValue = { intervalDays: number; easeFactor: number; repetitions: number; lapses: number }
export type ReviewScheduleInput = { current: ReviewStateValue; rating: ReviewRating; now: Date }
export type ReviewScheduleResult = ReviewStateValue & { dueAt: Date }

const clampEase = (value: number) => Math.min(2.8, Math.max(1.3, value))
const addDays = (instant: Date, days: number) => new Date(instant.getTime() + days * 86_400_000)
```

Implement the approved rules exactly: `AGAIN` resets repetitions and schedules ten minutes; `HARD` uses `max(1, ceil(interval * 1.2))`; `GOOD` uses 1/3/mature intervals; `EASY` uses 3/7/mature intervals. Due intervals are elapsed UTC durations; timezone affects streak buckets, not SRS arithmetic.

- [ ] **Step 4: Verify scheduler**

Run: `npm run test -w apps/api -- srs.test.ts`

Expected: PASS for all ratings, mature intervals, clamps, immutability, and timezone independence.

- [ ] **Step 5: Commit**

```powershell
git add apps/api/src/modules/study/srs.ts apps/api/src/modules/study/srs.test.ts
git commit -m "feat: add spaced repetition scheduler"
```

---

### Task 3: Study Contracts, Sessions, Review Queue, Idempotent Attempts, and Stats

**Files:**
- Create: `packages/shared/src/study.ts`
- Create: `apps/api/src/modules/study/clock.ts`
- Create: `apps/api/src/modules/study/study.repository.ts`
- Create: `apps/api/src/modules/study/study.service.ts`
- Create: `apps/api/src/modules/study/study.routes.ts`
- Modify: `apps/api/src/modules/decks/deck.repository.ts`
- Modify: `packages/shared/src/index.ts`, `packages/shared/src/errors.ts`
- Modify: `apps/api/src/errors.ts`, `apps/api/src/app.ts`, `apps/api/test/database.ts`
- Modify: `apps/api/test/deck-lock-harness.ts`
- Test: `apps/api/src/modules/study/clock.test.ts`
- Test: `apps/api/test/review.integration.test.ts`
- Test: `apps/api/test/study-attempts.integration.test.ts`
- Test: `apps/api/test/study-sessions.integration.test.ts`
- Test: `apps/api/test/study-concurrency.integration.test.ts`
- Test: `apps/api/test/study-deck-concurrency.integration.test.ts`
- Test: `apps/api/test/study-stats.integration.test.ts`

**Interfaces:**
- Produces `POST /api/v1/study/sessions`, `POST /api/v1/study/sessions/:id/complete`, and `POST /api/v1/study/attempts`.
- Produces `GET /api/v1/review/due?deckId=&limit=` and `POST /api/v1/review/:cardId/rate`.
- Produces `GET /api/v1/users/me/stats`.
- Produces `Clock = { now(): Date }`, `SystemClock`, and the shared idempotent attempt transaction used again by Task 4.

- [ ] **Step 1: Define exact TypeBox schemas and error fields in failing contract tests**

`packages/shared/src/study.ts` must export TypeBox values and `Static` types with `additionalProperties: false`:

```ts
export const StudyMode = Type.Union([
  Type.Literal('FLASHCARD'), Type.Literal('QUIZ'), Type.Literal('REVIEW'), Type.Literal('WRITING'),
])
export const ReviewRating = Type.Union([
  Type.Literal('AGAIN'), Type.Literal('HARD'), Type.Literal('GOOD'), Type.Literal('EASY'),
])
export const Uuid = Type.String({ format: 'uuid' })
export const Instant = Type.String({ format: 'date-time' })

export const StartStudySessionInput = Type.Object({
  mode: StudyMode,
  deckId: Type.Optional(Type.Union([Uuid, Type.Null()])),
}, { additionalProperties: false })

export const CompleteStudySessionInput = Type.Object({
  completedItems: Type.Integer({ minimum: 0, maximum: 500 }),
}, { additionalProperties: false })

export const RecordFlashcardAttemptInput = Type.Object({
  sessionId: Uuid, deckId: Uuid, cardId: Uuid,
}, { additionalProperties: false })

export const RateCardInput = Type.Object({
  sessionId: Uuid, rating: ReviewRating,
}, { additionalProperties: false })

export const DueReviewQuery = Type.Object({
  deckId: Type.Optional(Uuid),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
}, { additionalProperties: false })

export const IdempotencyHeaders = Type.Object({
  'idempotency-key': Uuid,
}, { additionalProperties: true })
```

Define exact response types:

```ts
type StudySessionDto = {
  id: string; userId: string; deckId: string | null; mode: StudyMode
  startedAt: string; endedAt: string | null; durationSeconds: number | null; completedItems: number
}
type StudyAttemptResult = { attemptId: string; answeredAt: string }
type RateCardResult = StudyAttemptResult & {
  cardId: string; rating: ReviewRating; dueAt: string; intervalDays: number
  easeFactor: number; repetitions: number; lapses: number
}
type DueReviewItem = {
  deck: { id: string; title: string }; card: DeckCard
  dueAt: string; intervalDays: number; easeFactor: number; repetitions: number; lapses: number
}
type DueReviewResponse = { serverNow: string; items: DueReviewItem[] }
type SevenDayPoint = { date: string; studiedMinutes: number; attempts: number }
type DashboardStats = {
  asOf: string; dueCount: number; currentStreak: number
  studiedMinutesLastSevenDays: number; attemptsLastSevenDays: number
  accuracyPercent: number | null; sevenDaySeries: SevenDayPoint[]
  recentDecks: Array<{
    id: string; title: string; cardCount: number; dueCount: number; lastStudiedAt: string
  }>
}
```

For every response DTO above, export a same-named TypeBox schema (`StudySessionDto`, `StudyAttemptResult`, `RateCardResult`, `DueReviewItem`, `DueReviewResponse`, `SevenDayPoint`, and `DashboardStats`) and derive the TypeScript type with `Static<typeof Schema>`; do not maintain handwritten response types beside schemas. `SevenDayPoint.studiedMinutes`/`attempts` and both seven-day totals are non-negative integers, while `accuracyPercent` is null or an integer 0–100. Register request and response schemas on every Fastify study route so runtime serialization and the web import use the same contract.

`sevenDaySeries` always contains exactly seven ascending local `YYYY-MM-DD` dates ending today. Add `deckId`, `cardId`, `sessionId`, `mode`, `rating`, `completedItems`, `limit`, `questionCount`, `questionToken`, `selectedOptionId`, and `idempotency-key` to `ApiValidationField` and the API safe-validation allowlist.

The required `Idempotency-Key` header is a canonical lowercase UUID from `crypto.randomUUID()`. Register `IdempotencyHeaders` on attempt routes and map its missing-property validation case to 400 `IDEMPOTENCY_KEY_REQUIRED`; malformed/duplicated values return 400 `VALIDATION_FAILED`; a reused key with a different payload returns 409 `IDEMPOTENCY_CONFLICT`. Other exact errors are 404 `DECK_NOT_FOUND`, 404 `CARD_NOT_FOUND`, 404 `STUDY_SESSION_NOT_FOUND`, 409 `STUDY_SESSION_CLOSED`, 409 `STUDY_SESSION_MODE_MISMATCH`, and 409 `STUDY_SESSION_DECK_MISMATCH`; all use the existing `ApiErrorEnvelope` and have `details: null` except validation errors.

- [ ] **Step 2: Write failing Clock, session, queue, attempt, concurrency, and stats tests**

Use a fixed clock `2026-08-05T17:30:00.000Z` and assert:

- `POST /study/sessions` requires authentication. `FLASHCARD`, `QUIZ`, and `WRITING` require `deckId`; `REVIEW` permits null or a visible deck. A private foreign deck is `DECK_NOT_FOUND`; an owned deck, copied deck, official deck, or currently `PUBLIC` foreign deck is valid for a deck-specific session.
- Attempt and rating services reject a foreign session, closed session, mismatched deck/card, or wrong mode. Plain flashcard attempts require an open `FLASHCARD` session. Ratings require an open `FLASHCARD` or `REVIEW` session: `FLASHCARD` and deck-specific `REVIEW` sessions accept only cards from their `deckId`; a global `REVIEW` session with null `deckId` accepts only cards satisfying the global owned/copied-or-official membership predicate.
- Completion ignores client time because the body has no `endedAt`. It locks the session, writes the injected server instant, caps duration at 7,200 seconds, and returns the stored first result on sequential or concurrent duplicate completion; the second body cannot change `completedItems`.
- Global `/review/due` returns only due, existing `ReviewState` rows whose deck is owned by the user (including a copy) or `isOfficialSeed = true`. It excludes arbitrary public decks. With `deckId`, any currently visible public or owned deck is allowed. Both forms exclude missing review states, cap `limit` at 100, order by `dueAt`, then stable card UUID, and leave all table counts unchanged.
- `/study/attempts` records one `FLASHCARD` attempt with `rating = null`, `isCorrect = null`, and metadata `{ revealed: true }`. Same user/key/body replays the exact stored `StudyAttemptResult`; same user/key/different card is `IDEMPOTENCY_CONFLICT`; another user may use the same key.
- Rating locks and upserts review state, records one attempt, and updates streak atomically. Same key/body returns the original `dueAt` and attempt ID without a second schedule or streak update.
- Using separate database connections, two simultaneous ratings on different cards for one user both persist and produce one correct streak transition. Two simultaneous retries with one key create one attempt. Simultaneous completion calls close once.
- Extend the landed lock harness to observe waits on `User`, `Deck`, `StudySession`, `Card`, `ReviewState`, and `QuizQuestionSnapshot`, capture PostgreSQL SQLSTATE, and fail immediately on `40P01`. Run rating against deck delete, rating against aggregate update/card replacement, and quiz answer against deck delete with each competitor deliberately released first in separate cases. Rating wins → its attempt/schedule commits before delete/update; deck mutation wins → rating returns the post-lock `DECK_NOT_FOUND`/`CARD_NOT_FOUND` outcome and creates no attempt. An issued quiz snapshot remains scoreable after delete, so quiz answer returns the same snapshot-scored result in either release order. Every case must finish below the harness timeout, contain no `40P01`, and leave foreign keys/state consistent.
- Stats derive seven IANA-local dates ending on the injected-clock date and exact adjacent UTC interval boundaries. Attempts use `answeredAt`; closed-session duration uses `endedAt`; every event belongs to the one `[boundary[i], boundary[i+1])` bucket containing its authoritative instant. Accuracy uses only in-window attempts with `isCorrect !== null`, with `true / non-null` population and nearest-integer rounding. Duration seconds aggregate inside each bucket before minute rounding. Include sub-minute, cross-midnight, exact-boundary, and DST tests, and require series sums to equal returned totals. Abandoned sessions contribute zero. Recent decks remain limited to five accessible decks ordered by `lastStudiedAt DESC, id ASC`; a formerly public foreign deck made private after study is omitted; no GET performs writes.

Run:

```powershell
npm run test -w apps/api -- clock.test.ts
npm run test:integration -w apps/api -- review.integration.test.ts study-attempts.integration.test.ts study-sessions.integration.test.ts study-concurrency.integration.test.ts study-deck-concurrency.integration.test.ts study-stats.integration.test.ts
```

Expected: FAIL because the contracts, routes, and services are missing.

- [ ] **Step 3: Implement the injected clock and exact timezone/streak semantics**

```ts
export interface Clock { now(): Date }
export class SystemClock implements Clock { now(): Date { return new Date() } }
```

Inject `Clock` into `StudyService`; repository code and routes must never call `new Date()` or `Date.now()` for business timestamps. Store `User.lastStudyDate` as the actual UTC event instant. Convert that instant and `clock.now()` into calendar dates under the user's current IANA timezone.

On a valid attempt: same local date leaves `currentStreak` unchanged; immediately previous local calendar date increments it; any older/future local date starts at 1. For reads, `effectiveCurrentStreak` returns the stored streak when `lastStudyDate` is today or yesterday in the current timezone and returns 0 when the gap is two or more local dates, without writing on GET. Calendar-day comparison must not use a 24-hour millisecond quotient.

Unit-test Bangkok midnight, `America/New_York` spring-forward and fall-back instants, a timezone change that reinterprets the saved instant, yesterday-versus-two-days-ago effective streaks, and invalid timezone rejection through the already landed `/users/me` PATCH path.

- [ ] **Step 4: Implement deterministic locks and the shared attempt path**

Before opening the write transaction, use ordinary `SELECT` calls only to resolve the UUIDs needed to request locks: authenticated user, deck, session, card/review state, or quiz snapshot. These reads are hints only; do not authorize, return, or mutate from them. Inside the transaction, use this global order across both the landed deck repository and study repository:

1. Lock the authenticated/acting `User` row with `FOR UPDATE`.
2. Lock the existing `Deck` row when the operation has a deck, with `FOR UPDATE`.
3. Lock the owned `StudySession` row when present, with `FOR UPDATE`.
4. Lock the leaf rows: `Card` then its `ReviewState`, or `QuizQuestionSnapshot`, with `FOR UPDATE`.

After acquiring locks, re-read and revalidate the operation-applicable invariants. Deck mutations revalidate acting user, deck existence/owner/version/current visibility as applicable, and card identities. Session start/quiz issuance revalidate current deck visibility and requested relationship. Plain flashcard attempts/ratings revalidate user, current deck visibility/membership, session owner/open/mode/deck, card's current deck, and review-state identity. Quiz answer and same-key answer replay instead revalidate `QuizIssuance.userId`, `QuizQuestionSnapshot.userId`, session ownership/open `QUIZ` mode, snapshot-to-session/issuance/JTI, presented token hash, selected option membership, expiry, request hash, and tenant idempotency key. They deliberately do **not** require the source deck/card to still exist, remain public, or retain any relationship: source IDs are provenance after issuance. If the nonlocking hint names a source deck that still exists, lock it before session/snapshot to serialize with privacy/delete changes, but do not use its current visibility as an answer gate; if the deck lock finds no row, proceed to the session/snapshot locks and re-read the snapshot after `onDelete: SetNull`. If a required operation-applicable invariant changed, return the same safe domain error as a fresh request. Never acquire these locks in reverse order and never lock another `User` after locking a `Deck`.

Refactor landed `updateAggregateOwned`, `updateOwned`, `deleteOwned`, `replaceCardsOwned`, `copyPublic`, and aggregate creation as applicable to lock the acting user before any existing deck; their nonlocking deck lookup may discover `ownerId`/visibility but must be revalidated under the deck lock. Card synchronization runs only after `User` and `Deck` locks. Study rating, plain attempts, completion, quiz issuance, and quiz answers use the same order; a deleted snapshot's nullable deck skips step 2 but still revalidates the issued snapshot under its leaf lock.

Under the user lock, compute a SHA-256 request fingerprint over canonical JSON prefixed by an operation domain such as `hanzi-study-attempt:v1\0flashcard\0`, `...\0rate\0`, or `...\0quiz-answer\0`. The fingerprint excludes the idempotency key itself.

Implement one internal path:

```ts
executeIdempotentAttempt<T extends object>(input: {
  userId: string
  idempotencyKey: string
  requestHash: string
  run: (tx: Prisma.TransactionClient, now: Date) => Promise<{
    attempt: Prisma.StudyAttemptUncheckedCreateInput
    result: T
  }>
}): Promise<T>
```

Normalize the accepted UUID header to lowercase before lookup. Canonical JSON recursively sorts object keys, preserves array order, and rejects non-JSON values before hashing. After the user lock, an existing `(userId, idempotencyKey)` with the same hash returns `resultSnapshot` fields/values exactly with the endpoint's fixed 200 status; a different hash throws `IDEMPOTENCY_CONFLICT`. A new result stores attempt, hash, and result snapshot in the same transaction, then advances the streak once. Recover from the unique-race by re-reading and applying the same replay/conflict rule; do not surface Prisma `P2002`.

- [ ] **Step 5: Implement strict sessions, due membership, rating, and attempts**

Start sessions at `clock.now()`. Validate visible deck access with the landed rule `ownerId = userId OR visibility = PUBLIC`; then apply the mode/deck matrix before insert.

Complete sessions by resolving the session's current `deckId` without a lock, then locking `User` → that `Deck` when non-null → the user-owned `StudySession` and revalidating all three. If already closed, return its persisted DTO. Otherwise set `endedAt = clock.now()`, `durationSeconds = min(7200, max(0, floor((endedAt-startedAt)/1000)))`, and the first request's `completedItems`. This is server-clock, first-close-wins behavior.

Due queries must join existing `ReviewState`; never `upsert` during GET. Rating may create the first state from `{ intervalDays: 0, easeFactor: 2.5, repetitions: 0, lapses: 0 }`, calls Task 2 with the single captured `now`, and persists review state, attempt, result snapshot, and streak atomically.

- [ ] **Step 6: Implement seven-day stats and recent-deck visibility**

Capture one `asOf = clock.now()` instant. In `User.timezone`, derive local dates `D-6, D-5, …, D` where `D` contains `asOf`, plus sentinel `D+1`. Convert the start of each of those eight local dates to UTC boundary instants with the IANA zone; never add `86_400_000` milliseconds to obtain the next boundary. Each returned date `D-i` represents `[boundary[i], boundary[i+1])`, start inclusive and end exclusive. Query only the overall `[boundary[0], boundary[7])` window, then assign by authoritative instant so an event exactly at the final boundary is excluded.

For attempts, bucket every `StudyAttempt.answeredAt` in the window. `SevenDayPoint.attempts` is that bucket count and `attemptsLastSevenDays = sum(sevenDaySeries[*].attempts)`. Accuracy's denominator is the count of those same in-window attempts where `isCorrect` is non-null; its numerator is the count where `isCorrect === true`; return null for denominator 0, otherwise `Math.round(100 * numerator / denominator)` (therefore 1/3 = 33 and 2/3 = 67). Ratings and plain flips remain in attempt totals but are excluded from accuracy because correctness is null.

For time, include only sessions with non-null `endedAt` and `durationSeconds`. Assign the whole capped `durationSeconds` value to the bucket containing `endedAt`, even when `startedAt` was on the prior local date; do not split a session at midnight. Sum integer seconds per bucket first, then compute that bucket's integer `studiedMinutes = Math.floor((bucketSeconds + 30) / 60)`. Finally define `studiedMinutesLastSevenDays = sum(sevenDaySeries[*].studiedMinutes)`, not a separately rounded grand-total seconds value, guaranteeing the displayed series equals the total.

Test 29 seconds → 0 minutes, 30 seconds → 1, two 20-second sessions in one bucket → 1 after pre-round aggregation, and two 29-second sessions on different dates → 0 total. A session crossing local midnight is assigned wholly to its `endedAt` date. For `America/New_York`, assert spring-forward and fall-back boundary arrays have the correct 23/25-hour adjacent interval, and attempts/sessions one millisecond before, exactly at, and one millisecond after boundaries land in the specified bucket or outside the window. `dueCount` uses `asOf` and the same global membership predicate as `/review/due`.

Recent decks come from attempts with non-null deck IDs, then re-check current visibility (`ownerId = userId OR visibility = PUBLIC`) at read time. Omit deleted/inaccessible decks, require non-null `lastStudiedAt`, limit to five, and calculate each deck's due count only from that user's existing review states.

- [ ] **Step 7: Verify Task 3**

```powershell
npm run test -w apps/api -- clock.test.ts
npm run test:integration -w apps/api -- review.integration.test.ts study-attempts.integration.test.ts study-sessions.integration.test.ts study-concurrency.integration.test.ts study-deck-concurrency.integration.test.ts study-stats.integration.test.ts
npm run typecheck
```

Expected: PASS, including exact replay, payload conflict, global lock ordering, deterministic rating/deck and quiz/deck race outcomes without SQLSTATE `40P01`, no-write GETs, DST, first-close-wins, and recent visibility.

- [ ] **Step 8: Commit**

```powershell
git add apps/api packages/shared
git commit -m "feat: add review sessions streaks and stats"
```

---

### Task 4: Deterministic, Snapshot-Scored Deck Quiz API

**Files:**
- Create: `apps/api/src/modules/study/quiz-generator.ts`
- Create: `apps/api/src/modules/study/quiz-generator.test.ts`
- Create: `apps/api/src/modules/study/quiz-issuance-crypto.ts`
- Create: `apps/api/src/modules/study/quiz-issuance-crypto.test.ts`
- Modify: `packages/shared/src/study.ts`
- Modify: `apps/api/src/app.ts`
- Modify: `apps/api/src/modules/study/study.repository.ts`
- Modify: `apps/api/src/modules/study/study.service.ts`
- Modify: `apps/api/src/modules/study/study.routes.ts`
- Test: `apps/api/test/quiz.integration.test.ts`

**Interfaces:**
- Produces `generateDeckQuiz(cards, options): GeneratedQuizQuestion[]`.
- Produces authenticated `encryptQuizIssuanceResponse`/`decryptQuizIssuanceResponse` helpers using only Node `crypto`.
- Produces `POST /api/v1/study/quiz` and `POST /api/v1/study/quiz/answer`.
- Requires `Idempotency-Key` for quiz issuance, persists tenant-scoped `QuizIssuance`, and encrypts the recoverable issuance response so concurrent/lost-response retries return the exact same opaque 256-bit `questionToken` values; correct answers never appear in pre-answer DTOs or token contents.
- Reuses Task 3 `executeIdempotentAttempt`; quiz answering does not implement a second attempt-write path.

- [ ] **Step 1: Define the exact quiz DTOs and write failing pure tests**

```ts
type QuizOption = { id: string; label: string }
type QuizQuestionPublic = {
  questionId: string
  questionToken: string
  type: QuizQuestionType
  prompt: string
  options: QuizOption[]
}
type CreateDeckQuizInput = { deckId: string; sessionId: string; questionCount: number }
type CreateDeckQuizResult = { questions: QuizQuestionPublic[] }
type AnswerDeckQuizInput = { sessionId: string; questionToken: string; selectedOptionId: string }
type QuizAnswerResult = StudyAttemptResult & {
  questionId: string; isCorrect: boolean; correctOptionId: string; explanation: string
}
```

Add TypeBox schemas with UUIDs, `questionCount` integer 1–50, `questionToken` base64url length 43, `selectedOptionId` UUID, and `additionalProperties: false`. Register `IdempotencyHeaders` on both `POST /study/quiz` and `POST /study/quiz/answer`.

Pure tests assert deterministic question/type/card ordering from domain-separated seed `hanzi-study-quiz-seed:v1\0${userId}\0${deckId}\0${sessionId}`, four options when four distinct display values exist, all distinct values for two or three, and omission of a question type when fewer than two distinct display values exist. Include cards with duplicate `meaningVi`, duplicate `pinyin`, and duplicate `hanzi`; no question may display duplicate labels even when their source card IDs differ. Assert the public mapper has no correct ID or explanation.

Crypto-helper tests round-trip an exact `CreateDeckQuizResult`, prove two encryptions use different nonces/ciphertexts, prove neither ciphertext nor persisted fields contain the known token string, and reject one-bit ciphertext/tag changes, wrong AAD, wrong JWT secret, and a key derived with any other HKDF info string.

- [ ] **Step 2: Verify generator failure**

Run: `npm run test -w apps/api -- quiz-generator.test.ts quiz-issuance-crypto.test.ts`

Expected: FAIL because the generator and issuance crypto helper are absent.

- [ ] **Step 3: Implement deterministic generation and encrypted retry-safe issuance**

Derive the local PRNG state from SHA-256 of the exact seed domain above. Generate internal questions with a random UUID `jti`, random UUID option IDs, correct option ID, and Vietnamese explanation. The service validates an authenticated, user-owned, open `QUIZ` session whose `deckId` equals the requested visible deck. Hash canonical issuance body fields with domain `hanzi-study-quiz-issuance:v1\0` and normalize the required key to lowercase.

For first issuance, follow the global lock order, create one `QuizIssuance`, then generate `questionToken = base64url(randomBytes(32))` per question and store only `SHA-256("hanzi-study-quiz-token:v1\0" + questionToken)` plus the entire prompt/options/correct ID/explanation snapshot and a 15-minute server-clock expiry. Tokens are opaque random material, not JWTs and not base64-encoded answers.

Serialize the exact `CreateDeckQuizResult` as UTF-8 JSON and encrypt it with Node `aes-256-gcm`, a fresh 12-byte nonce, and AAD `hanzi-study-quiz-issuance-aad:v1\0${userId}\0${sessionId}\0${idempotencyKey}\0${requestHash}`. Derive the 32-byte encryption key with HKDF-SHA-256 from the already-required `JWT_ACCESS_SECRET`, salt `hanzi-study-quiz-issuance-salt:v1`, and info `hanzi-study-quiz-issuance-response:v1`; never use the raw JWT secret directly as an AES key. Persist ciphertext, nonce, and 16-byte tag in the same transaction as snapshots, never log the plaintext JSON/key/tokens, and return the in-memory response.

For a retry with the same `(userId, Idempotency-Key)` and request hash, follow `User` → `Deck` → `StudySession` → snapshot lock order, revalidate the open issuance, decrypt/authenticate the ciphertext with the same AAD, validate the decrypted DTO against `CreateDeckQuizResult`, and return it exactly—question IDs, order, content, and opaque tokens included. `QuizIssuance` itself does not need a separate row lock because every issuance/replay for the user/session first holds the serializing `User` and `StudySession` locks. A changed body returns 409 `IDEMPOTENCY_CONFLICT`; a different key for the same session returns 409 `QUIZ_ALREADY_ISSUED`; an expired issuance returns 409 `QUIZ_ISSUANCE_EXPIRED`. Authentication/decryption/schema failure is a sanitized 500 `INTERNAL_ERROR`, never partial JSON or cryptographic detail.

- [ ] **Step 4: Write failing API integration tests for hardened scoring**

Assert authentication and visible-deck access; required/malformed issuance key behavior; strict open `QUIZ` session/deck matching; malformed, unknown, or tampered token = 400 `QUIZ_QUESTION_INVALID`; expired snapshot = 409 `QUIZ_QUESTION_EXPIRED`; option not present in the snapshot = 400 `VALIDATION_FAILED`.

Then assert:

- Pre-answer JSON contains no `correctOptionId`, `explanation`, source card ID, or answer-bearing token payload.
- If the first issuance response is lost, retrying the same key/body returns a deep-equal response including the exact same opaque tokens, and those tokens resolve their original snapshots.
- Same issuance key with changed deck/session/count is `IDEMPOTENCY_CONFLICT`; a new key for the same session is `QUIZ_ALREADY_ISSUED`; an expired issuance is `QUIZ_ISSUANCE_EXPIRED`.
- Two concurrent same-key issuance requests create exactly one `QuizIssuance` and one question set and return deep-equal responses. The later transaction waits on the global locks and enters decrypt/replay after the first commits; database uniqueness remains defense in depth and no Prisma error escapes.
- Inspect raw `QuizIssuance`/`QuizQuestionSnapshot` columns and captured logs/error envelopes: no plaintext token or plaintext response may occur. Ciphertext must differ from plaintext, tampering with ciphertext/tag or deriving with a different HKDF info string must fail authentication and return only sanitized `INTERNAL_ERROR`.
- Issue from a visible public foreign deck, then make that deck private before answering: first answer and same-key replay still succeed from the snapshot while the existing deck is locked only for serialization. In separate edit/move/card-delete/deck-delete cases, first answer and same-key replay also use the snapshot; deleted provenance foreign keys become null, but the authenticated learner to whom it was issued can still score/replay it through the same open `QUIZ` session until expiry. Assert no case reloads source card text or applies current deck visibility as an answer gate.
- Same `Idempotency-Key`, token, and selection returns the exact original `QuizAnswerResult` and one `StudyAttempt`; same key with a different token/selection is `IDEMPOTENCY_CONFLICT`.
- Snapshot `jti` is copied to `StudyAttempt.quizQuestionJti`. A second key cannot create a second answer for that `jti`: the same selection replays the stored result, while a different selection returns 409 `QUIZ_ANSWER_CONFLICT`.
- Correct/incorrect attempts, session ID, and immediate Vietnamese explanation are persisted through the shared attempt path and advance streak once.

- [ ] **Step 5: Implement answer resolution and verify**

Hash the supplied token with the quiz-token domain and follow `User` → source `Deck` if it still exists → `StudySession` → `QuizQuestionSnapshot`. Under those locks, both first answer and answer replay validate issuance/snapshot user, session ownership and open `QUIZ` mode, snapshot issuance/session/JTI, presented token hash, selected option membership, expiry, request fingerprint, and tenant idempotency key. They deliberately do **not** validate current source deck/card existence, visibility, or relationship. A source deck that became private is locked for serialization but remains answerable; a missing deck/card is accepted after the snapshot's nullable provenance fields are re-read, so the issued snapshot remains scoreable/replayable. Score and explain only from stored snapshot option/correct fields, never reloaded card text. Resolve the `(userId, quizQuestionJti)` unique race using the stable-jti replay/conflict behavior above.

Run:

```powershell
npm run test -w apps/api -- quiz-generator.test.ts
npm run test -w apps/api -- quiz-issuance-crypto.test.ts
npm run test:integration -w apps/api -- quiz.integration.test.ts
npm run typecheck
```

Expected: PASS for duplicate display values, exact lost-response recovery, issuance conflicts/concurrency and authenticated encrypted replay, opaque-token secrecy, edits/deletes, stable jti, exact idempotent answer replay, and strict session checks.

- [ ] **Step 6: Commit**

```powershell
git add apps/api packages/shared
git commit -m "feat: add deck quiz generation and scoring"
```

---

### Task 5: Authenticated Study Client, Session Store, and Speech Adapter

**Files:**
- Create: `apps/web/src/features/study/study.api.ts`
- Create: `apps/web/src/features/study/study.api.test.ts`
- Create: `apps/web/src/features/study/study.store.ts`
- Create: `apps/web/src/features/study/study.store.test.ts`
- Create: `apps/web/src/features/study/speech.ts`
- Create: `apps/web/src/features/study/speech.test.ts`
- Modify: `apps/web/src/app/router.ts`, `apps/web/src/app/router.test.ts`
- Modify: `apps/web/src/features/decks/DeckDetailPage.vue`

**Interfaces:**
- Produces `useStudyStore()` with `startSession`, `completeSession`, `loadDue`, `recordFlashcardAttempt`, `rateCard`, `startQuiz`, and `answerQuiz`.
- Produces `createSpeechAdapter(window): { supported; speak(text); cancel() }`.
- Uses the existing `authorizedFetch` + `useAuthStore` refresh path for every API call.

- [ ] **Step 1: Write failing API/store/speech/router tests**

Assert every study call uses `authorizedFetch`, bearer refresh semantics, JSON error envelopes, and abort signals. `recordFlashcardAttempt`, `rateCard`, `startQuiz`, and `answerQuiz` accept a caller-created UUID and send it only as `Idempotency-Key`; a retry reuses it. A simulated lost issuance response followed by same-key/body retry returns and installs the exact same questions/tokens; changed input with that key exposes `IDEMPOTENCY_CONFLICT`. Session completion sends only `{ completedItems }`, caches the first response, and suppresses sequential double submit.

Router tests assert unauthenticated visits to `/study/:deckId/flashcards`, `/study/:deckId/quiz`, `/review`, `/app`, and `/profile` redirect to login with the full redirect query; authenticated users enter them. The existing `/decks/:deckId` public route remains outside `AppLayout`.

Speech tests assert exact `zh-CN`, then first `zh*`, cancellation before speak, rate 0.85, and a non-throwing unsupported state.

- [ ] **Step 2: Verify failures**

```powershell
npm run test -w apps/web -- study.api.test.ts study.store.test.ts speech.test.ts router.test.ts
```

Expected: FAIL because study client modules and protected routes are missing.

- [ ] **Step 3: Implement authenticated API and retry-safe store**

Use `crypto.randomUUID()` once when a displayed card/question interaction begins and retain that UUID until success, explicit skip, or session reset. Generate a separate issuance UUID once when an open `QUIZ` session is created and retain it with the exact `{ deckId, sessionId, questionCount }` body until issuance succeeds or the session is discarded. Do not generate keys inside a retrying API function. Keep active sessions, issuance keys, and opaque quiz tokens in memory only.

Expose `recordFlashcardAttempt({ sessionId, deckId, cardId }, idempotencyKey)`, `rateCard(cardId, { sessionId, rating }, idempotencyKey)`, `startQuiz(input, issuanceIdempotencyKey)`, and `answerQuiz(input, idempotencyKey)`. Serialize issuance calls: after a timeout/abort, increment a local request generation and retry only the same body/key; install a response only when its generation is latest and its session/user context is still active. Because the server encrypted-replays one exact response, a late older response is harmless but still ignored. Add a client test where the first promise resolves after the retry and prove both responses are deep-equal, only the latest generation mutates the store, and one returned token answers successfully. Invalidation on logout/user change clears session, due items, issuance/answer keys, tokens, and late results. Completion is best-effort on page unload using `fetch(..., { keepalive: true })` with Authorization and `{ completedItems }`; normal navigation awaits the standard authenticated API response.

- [ ] **Step 4: Implement safe shortcut dispatch and speech**

Create a shared shortcut predicate used by study pages. Ignore events when `defaultPrevented`, `repeat`, `isComposing`, Alt/Ctrl/Meta is pressed, or the target is an input, textarea, select, button, link, or contenteditable descendant. Call `preventDefault()` only after a valid study action is accepted. Space flips; R speaks; 1/2/3/4 rate only after reveal and while no mutation is pending.

Speech cancels the prior utterance, uses `lang = 'zh-CN'` and `rate = 0.85`, and never calls external TTS.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- study.api.test.ts study.store.test.ts speech.test.ts router.test.ts
npm run typecheck -w apps/web
```

Expected: PASS for auth guards, logout invalidation, exact retry keys, shortcut safety, completion suppression, and speech fallback.

- [ ] **Step 6: Commit**

```powershell
git add apps/web
git commit -m "feat: add study client sessions and speech"
```

---

### Task 6: Flashcard and Due-Review Experiences

**Files:**
- Create: `apps/web/src/features/study/FlashcardPage.vue`
- Create: `apps/web/src/features/study/ReviewPage.vue`
- Create: `apps/web/src/features/study/components/StudyCard.vue`
- Create: `apps/web/src/features/study/components/RatingControls.vue`
- Create: `apps/web/src/features/study/components/SessionSummary.vue`
- Test: `apps/web/src/features/study/FlashcardPage.test.ts`
- Test: `apps/web/src/features/study/ReviewPage.test.ts`
- Modify: `apps/web/src/app/router.ts`
- Modify: `apps/web/src/features/decks/DeckDetailPage.vue`
- Modify: `apps/web/src/layouts/AppLayout.vue`

**Interfaces:**
- Produces authenticated routes `/study/:deckId/flashcards` and `/review`.
- Keyboard: Space flips; R speaks; 1/2/3/4 rate Again/Hard/Good/Easy after reveal.
- Flashcard mode may reverse direction; review mode follows server due order and never invents unseen due cards.

- [ ] **Step 1: Write failing interaction tests**

Flashcard tests cover hidden back before flip, pointer and safe keyboard flip, speech, reverse mode, focus after reveal, progress, and session completion. Advancing an unrated revealed card calls `recordFlashcardAttempt` exactly once with a stable retry UUID; rating instead calls `rateCard` exactly once and does not also create a plain flashcard attempt. A failed call keeps the same key for retry and does not increment `completedItems`.

Review tests cover four Vietnamese labels, disabled rating before reveal/pending, one rating mutation per card, server-returned next-due copy, progress, empty queue, no local insertion of cards without a returned `ReviewState`, and first-close completion summary. Add shortcut tests proving Space/1/R do nothing while typing or activating a real button.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/web -- FlashcardPage.test.ts ReviewPage.test.ts`

Expected: FAIL because pages/components are absent.

- [ ] **Step 3: Implement `StudyCard` and rating controls**

Render hanzi with a CJK-safe font, pinyin, meaning, optional example trio, and a labelled speaker. Use CSS 3D flip only when `prefers-reduced-motion` allows; otherwise swap instantly. Move focus to the revealed heading after a keyboard flip. Controls consume the Task 5 shortcut predicate and expose pending state to assistive technology.

- [ ] **Step 4: Implement pages with one authoritative attempt per completed item**

Start and complete server sessions. Flashcards use the visible deck snapshot already returned by the deck API. When the learner advances, either persist the selected rating or persist one plain flashcard attempt; never both for the same card display. Only a successful/replayed server response increments local completed count.

Review calls read-only `/review/due`, rates returned items, and removes an item only after the server result succeeds. It never computes `dueAt` or creates a review state in the client.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- FlashcardPage.test.ts ReviewPage.test.ts
npm run typecheck -w apps/web
```

Expected: PASS for pointer, keyboard, retry, empty, and completion cases.

- [ ] **Step 6: Commit**

```powershell
git add apps/web
git commit -m "feat: add flashcard and review experiences"
```

---

### Task 7: Quiz UI, Dashboard, Profile, and Landed User-Contract Reconciliation

**Files:**
- Create: `apps/web/src/features/study/QuizPage.vue`
- Create: `apps/web/src/features/study/components/QuizQuestion.vue`
- Create: `apps/web/src/features/dashboard/dashboard.api.ts`
- Create: `apps/web/src/features/dashboard/DashboardPage.vue`
- Create: `apps/web/src/features/dashboard/ProfilePage.vue`
- Test: `apps/web/src/features/study/QuizPage.test.ts`
- Test: `apps/web/src/features/dashboard/DashboardPage.test.ts`
- Test: `apps/web/src/features/dashboard/ProfilePage.test.ts`
- Modify: `packages/shared/src/auth.ts`
- Modify: `apps/api/src/modules/users/user.routes.ts`
- Modify: `apps/web/src/features/auth/auth.api.ts`
- Create: `apps/web/src/features/auth/auth.api.test.ts`
- Modify: `apps/web/src/features/auth/auth.store.ts`, `auth.store.test.ts`
- Modify: `apps/web/src/app/router.ts`, `apps/web/src/layouts/AppLayout.vue`

**Interfaces:**
- Produces authenticated `/study/:deckId/quiz`, `/app`, and `/profile` routes.
- Dashboard consumes Task 3 `DashboardStats`; Vue does not derive seven-day totals or deck visibility.
- Reuses the already landed `GET/PATCH /api/v1/users/me`; adds its shared TypeBox contract and web auth API/store method rather than creating a duplicate profile endpoint.

- [ ] **Step 1: Write failing quiz, dashboard, profile, and auth update tests**

Quiz tests cover a stable issuance key/body across lost-response retry, ignoring a late stale-generation callback, exact recovered opaque tokens, stable answer idempotency key on retry, immediate correct/incorrect state, explanation only after answer, next question, one attempt per question, and first-close session summary.

Dashboard tests cover due CTA, null accuracy copy, exactly seven ordered bars from `sevenDaySeries`, server totals, streak, loading skeleton, retryable error, zero state, and recent deck links. Include a response with no inaccessible deck and assert the UI does not restore or infer one.

Profile tests cover display name, timezone, streak/attempt/minute metrics, timezone PATCH, and logout. Do not expect or render an HSK label: `AuthUser` and the landed `User` schema have no user HSK field. Auth tests assert `authApi.updateUser(input)` calls `PATCH /api/v1/users/me` through `authorizedFetch`, and `auth.updateUser` replaces the in-memory `AuthUser` only if the authenticated generation is still current.

- [ ] **Step 2: Verify failure**

```powershell
npm run test -w apps/web -- QuizPage.test.ts DashboardPage.test.ts ProfilePage.test.ts auth.api.test.ts auth.store.test.ts
```

Expected: FAIL because pages and web profile update plumbing are missing.

- [ ] **Step 3: Reconcile the exact user update contract**

Move the landed route's local schema into `packages/shared/src/auth.ts`:

```ts
export const UpdateUserInput = Type.Partial(Type.Object({
  displayName: Type.String({ minLength: 2, maxLength: 50 }),
  timezone: Type.String({ minLength: 1, maxLength: 100 }),
}, { additionalProperties: false }))
```

Keep the existing server-side trim and `Intl.DateTimeFormat(..., { timeZone })` validation. The route continues returning `AuthUser`. Add `authApi.updateUser`, backed by `authorizedFetch`, and `auth.updateUser`; do not add `/profile` API or store access tokens outside memory.

- [ ] **Step 4: Implement quiz and dashboard**

Start a `QUIZ` session, create one issuance key, request 10 questions or fewer when the server returns fewer eligible questions, and retry a lost response with the identical key/body until the encrypted replay is recovered or the user explicitly abandons the session. Keep question tokens only in memory, lock options after answer, announce feedback with `aria-live="polite"`, reuse a separate stable answer key on answer retry, and complete after the final response.

Dashboard renders exact Task 3 values. Seven bars use the returned dates/values, due CTA routes to `/review`, and recent deck links use only returned items.

- [ ] **Step 5: Implement `/profile` and one-per-session timezone synchronization**

Replace the `/app/profile` placeholder with the design route `/profile` under authenticated `AppLayout`. Profile edits display name/timezone through `auth.updateUser`, shows metrics from stats, and logs out.

After each newly established authenticated user session, compare `Intl.DateTimeFormat().resolvedOptions().timeZone` with `auth.user.timezone`. If it is a non-empty valid IANA value and differs, call the same `auth.updateUser({ timezone })` once for that user/session. Track the attempt in memory, clear it on logout/user change, and do not retry automatically after failure.

- [ ] **Step 6: Verify**

```powershell
npm run test -w apps/web -- QuizPage.test.ts DashboardPage.test.ts ProfilePage.test.ts auth.api.test.ts auth.store.test.ts
npm run test:integration -w apps/api -- auth.integration.test.ts study-stats.integration.test.ts
npm run typecheck
npm run build -w apps/web
```

Expected: PASS; `/profile` is authenticated, timezone PATCH uses the existing user route, no unsupported HSK label appears, and the production web build succeeds.

- [ ] **Step 7: Commit**

```powershell
git add packages/shared apps/api/src/modules/users apps/web
git commit -m "feat: add quiz and learning dashboard"
```

---

### Task 8: Header-Only Test Clock, Study E2E, and Completion Gate

**Files:**
- Create: `apps/api/src/plugins/test-clock.ts`
- Create: `apps/api/src/plugins/test-clock.test.ts`
- Modify: `apps/api/src/config/env.ts`, `apps/api/src/app.ts`
- Modify: `compose.test.yaml`
- Modify: `package.json`
- Create: `tests/e2e/test-clock.ts`
- Create: `tests/e2e/stack-health.ts`
- Create: `tests/e2e/stack-health.node-test.ts`
- Modify: `tests/e2e/global-teardown.ts`
- Create: `tests/e2e/study-loop.spec.ts`
- Modify: `README.md`

**Interfaces:**
- Adds only a test-clock header adapter; no production query parameter, request-body time, clock mutation endpoint, or general debug route is allowed.
- Consumes the Task 3 injected `Clock` and the full phase-2 stack.
- Produces E2E regression coverage for exact retry replay, first-close-wins, schedule persistence, speech fallback, and stats.

- [ ] **Step 1: Write failing adapter security tests**

Use headers `x-hanzi-test-now` and `x-hanzi-test-clock-secret`. Tests must prove:

- With `NODE_ENV=test` and a configured `STUDY_TEST_CLOCK_SECRET`, a valid distinct secret plus an RFC 3339 UTC instant scopes `Clock.now()` to that request.
- Missing/wrong secret with a test-time header returns 403 `TEST_CLOCK_UNAUTHORIZED`; malformed instant returns 400 `VALIDATION_FAILED`.
- Outside `NODE_ENV=test`, either clock header returns 403 `TEST_CLOCK_FORBIDDEN` and never changes time.
- The adapter fails app startup if test mode enables it without a secret of at least 32 characters.
- `STUDY_TEST_CLOCK_SECRET` is separate from `JWT_ACCESS_SECRET`, is present only in `compose.test.yaml`, is redacted from logs, is not emitted into the web bundle, and is never sent except by `tests/e2e/test-clock.ts`. Use a distinct test-only 32+ character value in those two test files; it is an environment gate, never a production credential.

- [ ] **Step 2: Implement the fail-closed request-scoped adapter**

Back the injected clock with request context so parallel requests cannot leak one test instant into another. Register header inspection before study routes. With no header, delegate to `SystemClock`; with valid test headers, run only that request in the supplied instant. Always reject the headers in production rather than ignoring them.

Run: `npm run test -w apps/api -- test-clock.test.ts`

Expected: PASS for request isolation, secret isolation, malformed time, and production rejection.

- [ ] **Step 3: Write the failing E2E journey including duplicate mutations**

Set `T0 = 2026-08-05T10:00:00.000Z` through the secret request-clock helper. Register a learner, open the official seed deck, and start an open `FLASHCARD` session whose `deckId` is that official deck. At `T0`, rate one official card `AGAIN` through that flashcard session and assert the server result is due at exactly `T0 + 10 minutes`. This rating is the one authoritative attempt for the item; do not also call the plain flashcard-attempt endpoint.

Advance the request clock to exactly `T0 + 10 minutes`, start a distinct open global `REVIEW` session with `deckId: null`, load `/review/due`, and assert that official card is present through the official-global membership rule. Rate it `GOOD` through the review session with a new captured `Idempotency-Key`. Assert its returned `dueAt` is exactly `GOOD answeredAt + 24 hours` (`2026-08-06T10:10:00.000Z`). Replay the identical `GOOD` request at the same clock and assert deep equality, one `GOOD` attempt, and one schedule transition; changed payload with that key is 409 `IDEMPOTENCY_CONFLICT`.

At one millisecond before the returned `dueAt`, assert the card is absent from global due; at exactly `dueAt`, assert it is present. This sequence deliberately uses `FLASHCARD` mode for `AGAIN` and `REVIEW` mode for `GOOD`, with both sessions open and the card/deck relationship revalidated. Start a separate open `QUIZ` session before quiz issuance/answer so no quiz request borrows either rating session.

Complete one study session twice with different `completedItems` bodies and assert both responses equal the first close, duration is server-derived, and dashboard minutes are not doubled. Exercise the encrypted quiz-issuance lost-response retry and answer once. Reload/login and assert persistence.

- [ ] **Step 4: Add unsupported-speech and route-auth E2E cases**

Stub `window.speechSynthesis` as undefined and verify text study plus attempt recording remain usable with the Vietnamese fallback message. Visit each study/profile route signed out and assert login redirect; confirm public deck detail remains readable signed out but its study CTA requires login.

- [ ] **Step 5: Run the complete verification gate**

Create `tests/e2e/stack-health.ts` to run exactly:

```text
docker compose --project-name hanzi-e2e --file compose.test.yaml ps --all --format json
```

Parse both Compose JSON-array and JSON-lines output. Before teardown, require services `db`, `api`, and `web` to be `running` with health `healthy`, and `migrate` to be `exited` with exit code 0; `db-test` is not part of the Playwright dependency graph and is not required. Error messages include service/state/health but no environment values. `global-teardown.ts` calls this inspection first, always executes the existing exact-project `down --volumes --remove-orphans` in `finally`, then reports inspection/cleanup failures without losing the first failure. `stack-health.node-test.ts` supplies fixture JSON for healthy, unhealthy, missing, nonzero-migrate, JSON-lines, and parser-error cases and proves cleanup still runs after inspection failure. Add that node test to `test:e2e-lifecycle` in `package.json`.

```powershell
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run test:e2e-lifecycle
npm run test:e2e
git status --short
```

Expected: all commands pass; `npm run test:e2e` logs a successful pre-teardown inspection of project `hanzi-e2e`/`compose.test.yaml`, then removes that project's containers and volumes; migration fresh/upgrade/reseed tests pass; duplicate rating/completion do not double-count; and only intended Task 8 files are dirty before its commit. Do not run unqualified `docker compose ps` after Playwright teardown because it targets the wrong default project and cannot prove E2E health.

- [ ] **Step 6: Document and commit**

Document Space/R/1–4 shortcut safety and the browser-speech fallback. Document only that deterministic time is an isolated E2E facility; do not publish the secret value.

```powershell
git add apps/api/src/plugins/test-clock.ts apps/api/src/plugins/test-clock.test.ts apps/api/src/config/env.ts apps/api/src/app.ts compose.test.yaml package.json tests/e2e/test-clock.ts tests/e2e/stack-health.ts tests/e2e/stack-health.node-test.ts tests/e2e/global-teardown.ts tests/e2e/study-loop.spec.ts README.md
git commit -m "test: cover Hanzi study loop"
```

## Phase-2 Completion Gate

```powershell
git status --short
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run test:e2e-lifecycle
npm run test:e2e
```

Expected: clean worktree; all checks pass; scheduling and exact idempotent results remain stable across retry, logout, and restart; no GET creates study state; test-clock headers fail closed outside the isolated E2E environment; and the intended `hanzi-e2e` Compose services are inspected before deterministic teardown/cleanup.
