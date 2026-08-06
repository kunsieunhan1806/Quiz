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
- Produces models `ReviewState`, `StudyAttempt`, `StudySession`, and `QuizQuestionSnapshot`.
- Produces unique keys `(userId, cardId)`, `(userId, idempotencyKey)`, `(userId, quizQuestionJti)`, and quiz snapshot `jti`/`tokenHash`.
- Preserves every pre-existing `User`, `Deck`, and `Card` UUID and never creates review state during migration or reseeding.

- [ ] **Step 1: Write the failing relational and migration tests**

Add explicit tests with these fixtures and assertions:

```ts
it('allows the same retry UUID for different users but not twice for one user', async () => {
  const key = randomUUID()
  const first = await createAttemptFixture({ userId: userA.id, idempotencyKey: key })
  await expect(createAttemptFixture({ userId: userB.id, idempotencyKey: key })).resolves.toBeDefined()
  await expect(createAttemptFixture({ userId: userA.id, idempotencyKey: key }))
    .rejects.toMatchObject({ code: 'P2002' })
  expect(first.idempotencyKey).toBe(key)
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

model QuizQuestionSnapshot {
  id              String           @id @default(uuid()) @db.Uuid
  jti             String           @unique @db.Uuid
  tokenHash       String           @unique @db.Char(64)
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
  user            User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  deck            Deck?            @relation(fields: [deckId], references: [id], onDelete: SetNull)
  card            Card?            @relation(fields: [cardId], references: [id], onDelete: SetNull)
  session         StudySession?     @relation(fields: [sessionId], references: [id], onDelete: SetNull)
  createdAt       DateTime          @default(now())
  @@unique([sessionId, position])
  @@index([userId, expiresAt])
}
```

`startedAt` and `answeredAt` deliberately have no database `now()` default: the API writes the injected `Clock` instant so tests and production use the same path. `resultSnapshot` stores the exact successful response DTO for byte-equivalent semantic replay; it never contains secrets.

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
- Modify: `packages/shared/src/index.ts`, `packages/shared/src/errors.ts`
- Modify: `apps/api/src/errors.ts`, `apps/api/src/app.ts`, `apps/api/test/database.ts`
- Test: `apps/api/src/modules/study/clock.test.ts`
- Test: `apps/api/test/review.integration.test.ts`
- Test: `apps/api/test/study-attempts.integration.test.ts`
- Test: `apps/api/test/study-sessions.integration.test.ts`
- Test: `apps/api/test/study-concurrency.integration.test.ts`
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

For every response DTO above, export a same-named TypeBox schema (`StudySessionDto`, `StudyAttemptResult`, `RateCardResult`, `DueReviewItem`, `DueReviewResponse`, `SevenDayPoint`, and `DashboardStats`) and derive the TypeScript type with `Static<typeof Schema>`; do not maintain handwritten response types beside schemas. Register request and response schemas on every Fastify study route so runtime serialization and the web import use the same contract.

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
- Stats have seven local-day buckets, accuracy only from `isCorrect !== null`, duration only from closed sessions, no abandoned-session minutes, and recent decks limited to five accessible decks ordered by `lastStudiedAt DESC, id ASC`. A formerly public foreign deck made private after study is omitted; no GET performs writes.

Run:

```powershell
npm run test -w apps/api -- clock.test.ts
npm run test:integration -w apps/api -- review.integration.test.ts study-attempts.integration.test.ts study-sessions.integration.test.ts study-concurrency.integration.test.ts study-stats.integration.test.ts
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

Every transaction that can update a streak must lock rows in this order:

1. `SELECT ... FROM "User" WHERE id = $userId FOR UPDATE`.
2. The owned `StudySession` row, when present, `FOR UPDATE`.
3. The operation row: `ReviewState`/`Card` for rating or `QuizQuestionSnapshot` for quiz.

Never acquire these locks in the reverse order. Under the user lock, compute a SHA-256 request fingerprint over canonical JSON prefixed by an operation domain such as `hanzi-study-attempt:v1\0flashcard\0`, `...\0rate\0`, or `...\0quiz-answer\0`. The fingerprint excludes the idempotency key itself.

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

Complete sessions with a user-owned `FOR UPDATE` lookup. If already closed, return its persisted DTO. Otherwise set `endedAt = clock.now()`, `durationSeconds = min(7200, max(0, floor((endedAt-startedAt)/1000)))`, and the first request's `completedItems`. This is server-clock, first-close-wins behavior.

Due queries must join existing `ReviewState`; never `upsert` during GET. Rating may create the first state from `{ intervalDays: 0, easeFactor: 2.5, repetitions: 0, lapses: 0 }`, calls Task 2 with the single captured `now`, and persists review state, attempt, result snapshot, and streak atomically.

- [ ] **Step 6: Implement seven-day stats and recent-deck visibility**

Calculate the seven calendar labels in user timezone and query UTC boundaries derived from those labels. Sum closed `StudySession.durationSeconds`; group attempts by the local `answeredAt` date; calculate accuracy from attempts whose `isCorrect` is non-null. `dueCount` uses the same global membership predicate as `/review/due`.

Recent decks come from attempts with non-null deck IDs, then re-check current visibility (`ownerId = userId OR visibility = PUBLIC`) at read time. Omit deleted/inaccessible decks, require non-null `lastStudiedAt`, limit to five, and calculate each deck's due count only from that user's existing review states.

- [ ] **Step 7: Verify Task 3**

```powershell
npm run test -w apps/api -- clock.test.ts
npm run test:integration -w apps/api -- review.integration.test.ts study-attempts.integration.test.ts study-sessions.integration.test.ts study-concurrency.integration.test.ts study-stats.integration.test.ts
npm run typecheck
```

Expected: PASS, including exact replay, payload conflict, user-first concurrency, no-write GETs, DST, first-close-wins, and recent visibility.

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
- Modify: `packages/shared/src/study.ts`
- Modify: `apps/api/src/modules/study/study.repository.ts`
- Modify: `apps/api/src/modules/study/study.service.ts`
- Modify: `apps/api/src/modules/study/study.routes.ts`
- Test: `apps/api/test/quiz.integration.test.ts`

**Interfaces:**
- Produces `generateDeckQuiz(cards, options): GeneratedQuizQuestion[]`.
- Produces `POST /api/v1/study/quiz` and `POST /api/v1/study/quiz/answer`.
- Uses server `QuizQuestionSnapshot` rows and an opaque 256-bit random `questionToken`; correct answers never appear in pre-answer DTOs or token contents.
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

Add TypeBox schemas with UUIDs, `questionCount` integer 1–50, `questionToken` base64url length 43, `selectedOptionId` UUID, and `additionalProperties: false`.

Pure tests assert deterministic question/type/card ordering from domain-separated seed `hanzi-study-quiz-seed:v1\0${userId}\0${deckId}\0${sessionId}`, four options when four distinct display values exist, all distinct values for two or three, and omission of a question type when fewer than two distinct display values exist. Include cards with duplicate `meaningVi`, duplicate `pinyin`, and duplicate `hanzi`; no question may display duplicate labels even when their source card IDs differ. Assert the public mapper has no correct ID or explanation.

- [ ] **Step 2: Verify generator failure**

Run: `npm run test -w apps/api -- quiz-generator.test.ts`

Expected: FAIL because the generator is absent.

- [ ] **Step 3: Implement deterministic generation and snapshot issuance**

Derive the local PRNG state from SHA-256 of the exact seed domain above. Generate internal questions with a random UUID `jti`, random UUID option IDs, correct option ID, and Vietnamese explanation. The service validates an authenticated, user-owned, open `QUIZ` session whose `deckId` equals the requested visible deck.

For each question, generate `questionToken = base64url(randomBytes(32))`, store only `SHA-256("hanzi-study-quiz-token:v1\0" + questionToken)` plus the entire prompt/options/correct ID/explanation snapshot and a 15-minute server-clock expiry. Return the plaintext token once. The token is opaque random material, not a JWT and not a base64-encoded answer.

- [ ] **Step 4: Write failing API integration tests for hardened scoring**

Assert authentication and visible-deck access; strict open `QUIZ` session/deck matching; malformed, unknown, or tampered token = 400 `QUIZ_QUESTION_INVALID`; expired snapshot = 409 `QUIZ_QUESTION_EXPIRED`; option not present in the snapshot = 400 `VALIDATION_FAILED`.

Then assert:

- Pre-answer JSON contains no `correctOptionId`, `explanation`, source card ID, or answer-bearing token payload.
- Answering uses the snapshot even if the source card is edited, moved, the deck becomes private, or the source card/deck is deleted after issuance. Snapshot foreign keys become null, but the authenticated learner to whom it was issued can still score it until expiry.
- Same `Idempotency-Key`, token, and selection returns the exact original `QuizAnswerResult` and one `StudyAttempt`; same key with a different token/selection is `IDEMPOTENCY_CONFLICT`.
- Snapshot `jti` is copied to `StudyAttempt.quizQuestionJti`. A second key cannot create a second answer for that `jti`: the same selection replays the stored result, while a different selection returns 409 `QUIZ_ANSWER_CONFLICT`.
- Correct/incorrect attempts, session ID, and immediate Vietnamese explanation are persisted through the shared attempt path and advance streak once.

- [ ] **Step 5: Implement answer resolution and verify**

Hash the supplied token with the quiz-token domain, lock user → session → snapshot, validate ownership/open mode/expiry, and score only against stored option/correct fields. Never reload card text for scoring or explanation. Resolve the `(userId, quizQuestionJti)` unique race using the stable-jti replay/conflict behavior above.

Run:

```powershell
npm run test -w apps/api -- quiz-generator.test.ts
npm run test:integration -w apps/api -- quiz.integration.test.ts
npm run typecheck
```

Expected: PASS for duplicate display values, opaque tokens, edits/deletes, stable jti, exact idempotent answer replay, and strict session checks.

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

Assert every study call uses `authorizedFetch`, bearer refresh semantics, JSON error envelopes, and abort signals. `recordFlashcardAttempt`, `rateCard`, and `answerQuiz` accept a caller-created UUID and send it only as `Idempotency-Key`; a retry reuses it. Session completion sends only `{ completedItems }`, caches the first response, and suppresses sequential double submit.

Router tests assert unauthenticated visits to `/study/:deckId/flashcards`, `/study/:deckId/quiz`, `/review`, `/app`, and `/profile` redirect to login with the full redirect query; authenticated users enter them. The existing `/decks/:deckId` public route remains outside `AppLayout`.

Speech tests assert exact `zh-CN`, then first `zh*`, cancellation before speak, rate 0.85, and a non-throwing unsupported state.

- [ ] **Step 2: Verify failures**

```powershell
npm run test -w apps/web -- study.api.test.ts study.store.test.ts speech.test.ts router.test.ts
```

Expected: FAIL because study client modules and protected routes are missing.

- [ ] **Step 3: Implement authenticated API and retry-safe store**

Use `crypto.randomUUID()` once when a displayed card/question interaction begins and retain that UUID until success, explicit skip, or session reset. Do not generate keys inside a retrying API function. Keep active sessions and opaque quiz tokens in memory only.

Expose `recordFlashcardAttempt({ sessionId, deckId, cardId }, idempotencyKey)`, `rateCard(cardId, { sessionId, rating }, idempotencyKey)`, and `answerQuiz(input, idempotencyKey)`. Invalidation on logout/user change clears session, due items, pending keys, tokens, and late results. Completion is best-effort on page unload using `fetch(..., { keepalive: true })` with Authorization and `{ completedItems }`; normal navigation awaits the standard authenticated API response.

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

Quiz tests cover opaque-token answer requests, stable idempotency key on retry, immediate correct/incorrect state, explanation only after answer, next question, one attempt per question, and first-close session summary.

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

Start a `QUIZ` session, request 10 questions or fewer when the server returns fewer eligible questions, keep question tokens only in memory, lock options after answer, announce feedback with `aria-live="polite"`, reuse the stable key on retry, and complete after the final response.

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
- Create: `tests/e2e/test-clock.ts`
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

Register a learner; open the official seed deck; complete a flashcard item; run a quiz; open review and rate one card `GOOD` with a captured `Idempotency-Key`. Replay the identical rating request and assert deep equality with the original JSON, one attempt row through observable stats, and one schedule transition. Replay with changed payload and assert 409 `IDEMPOTENCY_CONFLICT`.

Complete the study session twice with different `completedItems` bodies and assert both responses equal the first close, duration is server-derived, and dashboard minutes are not doubled. Reload/login and assert persistence. Use the secret E2E header to advance exactly 24 hours and assert the `GOOD` card becomes due again.

- [ ] **Step 4: Add unsupported-speech and route-auth E2E cases**

Stub `window.speechSynthesis` as undefined and verify text study plus attempt recording remain usable with the Vietnamese fallback message. Visit each study/profile route signed out and assert login redirect; confirm public deck detail remains readable signed out but its study CTA requires login.

- [ ] **Step 5: Run the complete verification gate**

```powershell
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run test:e2e-lifecycle
npm run test:e2e
docker compose ps
git status --short
```

Expected: all commands pass, services are healthy, migration fresh/upgrade/reseed tests pass, duplicate rating/completion do not double-count, and only intended Task 8 files are dirty before its commit.

- [ ] **Step 6: Document and commit**

Document Space/R/1–4 shortcut safety and the browser-speech fallback. Document only that deterministic time is an isolated E2E facility; do not publish the secret value.

```powershell
git add apps/api/src/plugins/test-clock.ts apps/api/src/plugins/test-clock.test.ts apps/api/src/config/env.ts apps/api/src/app.ts compose.test.yaml tests/e2e/test-clock.ts tests/e2e/study-loop.spec.ts README.md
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

Expected: clean worktree; all checks pass; scheduling and exact idempotent results remain stable across retry, logout, and restart; no GET creates study state; test-clock headers fail closed outside the isolated E2E environment.
