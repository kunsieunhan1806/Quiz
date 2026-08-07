# Hanzi HSK Practice Exam Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:subagent-driven-development` task by task. Use TDD for every behavior change and `superpowers:verification-before-completion` before every completion claim.

**Implementation base:** `668b4b55f8b0b57c9235181ccea4bd93df488d55`

**Goal:** Add short, app-generated HSK-style listening and reading practice exams with exactly 10 or 20 questions, server-authoritative 10/20-minute limits, retry-safe autosave/play/submit, offline recovery, and detailed results.

**Architecture:** The API creates an immutable, validated question snapshot from the official HSK1 seed deck. Hidden fields stay server-only. Every mutation has an immutable idempotency record; answers additionally use monotonic per-question revisions. Server time, deterministic row locks, and serializable transactions govern expiry and races. The Vue client uses `authorizedFetch`, user/attempt generations, a versioned local queue, and the existing Mandarin speech/interactive-target helpers.

**Tech stack:** Node 24, Prisma 7/PostgreSQL 18, Fastify/TypeBox, Vue 3/Pinia, Vitest, Playwright, Docker Compose.

## Locked Product Scope

- This is `Bài luyện mô phỏng`, never an official HSK paper or a claim of official scoring.
- MVP enables HSK1 only. Strict schemas accept well-formed `HskLevel`; HSK2–HSK6 return `422 EXAM_LEVEL_UNAVAILABLE`.
- Lengths are exactly 10 or 20 questions; limits are exactly 10 or 20 minutes.
- Every exam is balanced 50/50 listening and reading.
- Browser Web Speech API support is required to start. A runtime speech failure is reported honestly; it does not refund a server-recorded play.
- Listening permits exactly two distinct play actions per question. Lost-response retries with the same idempotency key never consume another play.
- No correctness marker, correct option ID, explanation, speech text, source card ID, or internal card metadata is public before finalization. Only a successful play response may reveal that listening question's speech text.
- Correct option labels necessarily appear among the four visible options; tests must check hidden metadata/correctness, not absence of the correct label.
- All exam responses use `Cache-Control: no-store`. GET endpoints are side-effect-free.
- All mutations use the landed `Idempotency-Key` UUID header and immutable request-hash/outcome history. No tokens or hidden question data are persisted in browser storage.
- Expiry is `now >= expiresAt`, using the landed injected `Clock`; DB `now()` is never the application decision clock.
- Preserve the approved paper/clay/olive visual system and the landed ancestor-aware `isInteractiveTarget` keyboard behavior.

## Locked Public/Internal Contracts

Internal `ExamQuestionSnapshot` lives under the API module and is runtime-validated on write and every read:

```ts
type ExamQuestionSnapshot = {
  id: string // deterministic opaque UUID, never a source card ID
  section: 'LISTENING' | 'READING'
  kind:
    | 'LISTENING_WORD'
    | 'LISTENING_SENTENCE'
    | 'READING_MEANING'
    | 'READING_HANZI'
    | 'READING_PINYIN'
  promptVi: string
  speechText: string | null
  sourceCardId: string
  options: Array<{ id: string; text: string }> // deterministic opaque UUID IDs
  correctOptionId: string
  explanation: string
}
```

Shared public contracts are whitelist-built and never derived by spreading an internal snapshot:

```ts
type ExamQuestionPublic = {
  id: string
  index: number
  section: 'LISTENING' | 'READING'
  kind: ExamQuestionKind
  promptVi: string
  options: Array<{ id: string; text: string }>
  selectedOptionId: string | null
  revision: number
  playCount: number
}

type SaveExamAnswerInput = {
  selectedOptionId: string
  revision: number // starts at 1 and increases for every changed selection
}
```

`speechText` is returned only by the play mutation. A finalized result may add `speechText`, `correctOptionId`, `isCorrect`, and `explanation`, but still omits `sourceCardId` and internal card metadata.

Every start, answer, play, and submit request requires `Idempotency-Key`. The mutation request hash is domain-separated by operation and includes attempt/question/body. Same key + same hash returns the exact stored canonical outcome; same key + changed hash returns the landed `409 IDEMPOTENCY_CONFLICT`.

The immutable outcome contains HTTP status plus a sanitized canonical success payload or canonical domain error `{ code, message, details }`; it excludes request ID and `serverNow`. Auth/schema/ownership/rate-limit failures and retryable internal/serialization failures are not ledgered. Once owned domain processing begins, deterministic outcomes—including stale revision, invalid option membership, play limit, finished attempt, and successful operations—are committed. Key/hash lookup and conflict detection precede finalized-state shortcuts. A new submit key after finalization appends its own `SUBMIT` mutation before returning the canonical result.

`serverNow` is transport metadata, not part of the immutable mutation result snapshot. Routes attach a fresh `clock.now().toISOString()` after the service transaction/replay completes. Replay tests compare canonical payloads after omitting `serverNow` and require replay `serverNow` to be current for that request. The client only accepts time samples from its current user/attempt generation and never lets an older in-flight sample replace a newer accepted sample.

## Locked Files

```text
prisma/migrations/20260806100000_add_practice_exams/migration.sql
apps/api/src/lib/seeded-random.ts
apps/api/src/modules/exams/
  exam-generator.ts
  exam.repository.ts
  exam.service.ts
  exam.routes.ts
packages/shared/src/exams.ts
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
  components/ExamProgress.vue
tests/e2e/exams.spec.ts
tests/e2e/stack.ts
tests/e2e/stack-lifecycle.ts
tests/e2e/stack-lifecycle.node-test.ts
```

The task file lists below are authoritative and may extend this inventory with tests and landed integration files.

---

### Task 1: Exam Persistence, Constraints, and Upgrade-Safe Migration

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20260806100000_add_practice_exams/migration.sql`
- Create: `apps/api/test/exam-schema.integration.test.ts`
- Create: `apps/api/test/exam-migration.integration.test.ts`
- Modify: `apps/api/test/database.ts`
- Modify: `apps/api/test/study-migration.integration.test.ts`

**Schema contract:**

- Add `ExamStatus = IN_PROGRESS | SUBMITTED | EXPIRED` and `ExamMutationKind = START | ANSWER | PLAY | SUBMIT`.
- `ExamAttempt`: UUID, user relation, HSK level, question count, status, explicit `startedAt`, `expiresAt`, nullable `finalizedAt`, validated JSON snapshot, nullable total/listening/reading scores, timestamps, answers, mutations.
- `ExamAnswer`: one row per `(attemptId, questionIndex)`, nullable selection, `revision` default 0, nullable correctness/answeredAt, `playCount` default 0.
- `ExamMutation`: immutable `(userId, idempotencyKey)` ledger with attempt, kind, nullable question index, SHA-256 request hash, canonical HTTP status plus JSON success/domain-error outcome excluding request ID and transport metadata such as `serverNow`, and created timestamp. Never update or delete an operation to make room for a newer one.
- Add inverse relations to `User`.
- SQL checks: question count in `(10,20)`; `expiresAt > startedAt`; question index non-negative; revision non-negative; play count `0..2`; scores null or `0..100`; all three scores and `finalizedAt` are null for `IN_PROGRESS` and non-null for finalized states; selection/revision/answeredAt consistency; request hash length 64; canonical mutation HTTP status is `200..499`.

- [ ] **Step 1: RED schema and migration tests**

Use existing `resetDatabase`; create users directly with Prisma (there is no `createUser` helper). Test unique answer rows, immutable mutation keys, cascades, every check constraint, and explicit Clock-compatible timestamps.

Migration tests must prove:

1. `20260806100000...` sorts after landed `20260806090000_add_study_loop`.
2. Complete sorted migrations apply to an empty safe test schema.
3. A database migrated through the prior latest upgrades without losing seeded/core/study data.
4. Failed/retried migration setup remains recoverable and seed remains idempotent.
5. `study-migration.integration.test.ts` no longer assumes its migration is globally last; it asserts its relative order and schema.

- [ ] **Step 2: Run RED**

```powershell
npm run test:integration -w apps/api -- exam-schema.integration.test.ts exam-migration.integration.test.ts study-migration.integration.test.ts
```

- [ ] **Step 3: Implement by hand, never `migrate dev`**

Edit Prisma schema and append the reviewed SQL migration. Generate the client. All destructive reset/migration operations must pass the landed test-database safety checks and must never target the development database.

- [ ] **Step 4: Verify no drift**

```powershell
npm run prisma:generate
npm run test:integration -w apps/api -- exam-schema.integration.test.ts exam-migration.integration.test.ts study-migration.integration.test.ts
npx prisma validate
```

Run a schema diff from the complete migration chain to `prisma/schema.prisma`; expect no difference.

- [ ] **Step 5: Commit**

```powershell
git add prisma apps/api/test
git commit -m "feat: add practice exam persistence"
```

---

### Task 2: Deterministic, Ambiguity-Safe Exam Generator and DTO Boundary

**Files:**
- Create: `packages/shared/src/exams.ts`
- Modify: `packages/shared/src/index.ts`
- Create: `apps/api/src/lib/seeded-random.ts`
- Modify: `apps/api/src/modules/study/quiz-generator.ts`, `quiz-generator.test.ts`
- Create: `apps/api/src/modules/exams/exam-generator.ts`, `exam-generator.test.ts`

**Generation contract:**

- Move the landed seeded PRNG/shuffle implementation without changing existing quiz bytes/behavior.
- Derive deterministic opaque UUID question/option IDs from `attemptId + index + position` with a domain-separated hash; never expose source card IDs as option/question IDs.
- Sort cards stably before generation. Use the actual `hsk1Starter` export in tests; production later loads the official DB deck rather than importing seed content.
- Exactly half listening and half reading. Alternate kinds deterministically.
- Kind mappings:
  - `LISTENING_WORD`: speech `hanzi`, generic prompt, Vietnamese-meaning options.
  - `LISTENING_SENTENCE`: speech `exampleZh`, generic prompt, Vietnamese-example options.
  - `READING_MEANING`: visible hanzi prompt, Vietnamese-meaning options.
  - `READING_HANZI`: visible Vietnamese meaning prompt, hanzi options.
  - `READING_PINYIN`: visible hanzi prompt, pinyin options.
- Each question has exactly four distinct displayed option texts. Reject ambiguous prompt groups and homophone/duplicate answer labels; IDs alone do not establish distinctness. The real `tā` duplicate for 他/她 must be covered.
- Require at least eight cards with complete examples and enough distinct labels for every requested kind; otherwise throw `EXAM_INSUFFICIENT_CARDS`.
- Explanation includes source hanzi, pinyin, Vietnamese meaning and example without copying official exam questions.
- `toPublicQuestion` constructs the whitelist public DTO and recursively excludes speech/source/key/explanation fields.
- Runtime-validate internal snapshots and public DTOs, including UUIDs, option counts, unique IDs/texts, one correct option, and section/kind compatibility.

- [ ] **Step 1: RED tests**

Cover 10/20 balance; byte determinism; changed seed; exact kind mapping; actual HSK1 seed; ambiguous homophones; duplicate text despite unique IDs; insufficient examples; deterministic UUIDs; snapshot corruption rejection; and recursive public sanitization (including nested/raw JSON string scans for `speechText`, `sourceCardId`, `correctOptionId`, `explanation`, and source card UUIDs).

- [ ] **Step 2: Run RED**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/api -- exam-generator.test.ts quiz-generator.test.ts
```

- [ ] **Step 3: Implement and verify**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/api -- exam-generator.test.ts quiz-generator.test.ts
npm run typecheck
```

- [ ] **Step 4: Commit**

```powershell
git add packages/shared apps/api/src/lib apps/api/src/modules/study apps/api/src/modules/exams
git commit -m "feat: generate HSK practice exam snapshots"
```

---

### Task 3: Strict, Authorized, Retry-Safe Exam Lifecycle API

**Files:**
- Create: `apps/api/src/modules/exams/exam.repository.ts`, `exam.service.ts`, `exam.routes.ts`
- Modify: `apps/api/src/app.ts`
- Create: `apps/api/test/exams.integration.test.ts`
- Modify shared contracts from Task 2 as required by strict route schemas

**Endpoints:**

- `POST /api/v1/exams`
- `GET /api/v1/exams/:attemptId`
- `PUT /api/v1/exams/:attemptId/answers/:questionIndex`
- `POST /api/v1/exams/:attemptId/questions/:questionIndex/play`
- `POST /api/v1/exams/:attemptId/submit`
- `GET /api/v1/exams/:attemptId/result`

Every mutation requires landed strict `IdempotencyHeaders`. Reuse shared `Uuid`, `Instant`, `HskLevel`, authenticated pre-handlers, `authorizedFetch`-compatible safe errors, and `Clock` injected by `buildApp`. TypeBox params/body/response schemas reject additional properties, invalid UUIDs, invalid indices, invalid revisions, and non-enum options.

**Lifecycle semantics:**

- Start accepts any syntactically valid HSK level plus count 10/20; only HSK1 is available. Lock user, replay/create via immutable mutation ledger, allocate attempt UUID before generation, query the official public HSK1 seed deck/cards from DB, explicitly set `startedAt = clock.now()` and expiry, validate/persist the snapshot, return only whitelisted questions. The route appends fresh `serverNow` after either creation or replay.
- GET attempt is side-effect-free. It returns selections/revisions/play counts, effective expiry metadata and `serverNow`, but no hidden fields. If persisted state is still `IN_PROGRESS` while time is expired, return `effectiveStatus: EXPIRED` and `finalizationRequired: true`; the client calls submit.
- Answer uses body `{ selectedOptionId, revision }`. Same operation key/body replays exactly. Higher revision updates; same revision/same selection is semantic replay; same revision/different selection or lower revision returns recorded `409 EXAM_ANSWER_STALE`. Invalid option membership is a recorded safe domain error. Never return correctness.
- Play is listening-only. A new operation key atomically increments at most to two and returns canonical `{ speechText, playCount, remainingPlays }`; the route appends fresh `serverNow`. Retrying the same key replays the same canonical response without incrementing. A third distinct key returns `409 EXAM_PLAY_LIMIT`.
- Submit finalizes once. Before expiry status is `SUBMITTED`; at/after expiry it is `EXPIRED`. Score integers 0–100 overall/listening/reading. Repeated same or different submit keys each append/replay their own immutable outcome and return the canonical stored result once finalized, with fresh route-level `serverNow`.
- Result is read-only and unavailable with `409 EXAM_RESULT_UNAVAILABLE` until persisted finalization. Finalized result may reveal speech/key/correctness/explanation but never source card IDs.
- Ownership is indistinguishable `404 EXAM_NOT_FOUND`; auth failure is landed `401 AUTH_REQUIRED`.
- All successful exam DTOs include fresh `serverNow`. All exam success and error responses use `Cache-Control: no-store`; errors retain the landed `ApiErrorEnvelope` with current request ID and do not add `serverNow`. Recursive integration assertions inspect raw response text before finalization.
- Add explicit per-route rate limits because global rate limiting is disabled: reads 120/min, start/submit 20/min, answers 240/min, plays 120/min. Tests assert headers/status without exhausting unrelated routes.

- [ ] **Step 1: RED integration tests**

Cover strict validation, HSK2 422, ownership 404, start lost-response replay/conflict, official deck selection, exact 10/20 timestamps, recursive sanitization, GET no mutation, answer revisions/replay/stale order, option validation, play lost-response replay/two-limit/non-listening rejection, early/expired submit, section scoring, result gate, repeated/new-key submit, no-store, and route rate-limit isolation. Assert deterministic success/domain-error mutation status/outcomes, non-ledgered pre-domain/retryable failures, key conflict before finalized shortcuts, and current request IDs/fresh transport time on replay.

- [ ] **Step 2: Run RED**

```powershell
npm run build -w @hanzi/shared
npm run test:integration -w apps/api -- exams.integration.test.ts
```

- [ ] **Step 3: Implement using landed patterns**

Register exam routes in `buildApp({ clock })`. Use repository methods and immutable mutation request hashes/canonical outcome snapshots. Validate JSON from the database on every read; malformed snapshots fail closed without leaking content.

- [ ] **Step 4: Verify**

```powershell
npm run build -w @hanzi/shared
npm run test:integration -w apps/api -- exams.integration.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```powershell
git add packages/shared apps/api
git commit -m "feat: add HSK practice exam lifecycle API"
```

---

### Task 4: Expiry, Locks, Concurrency, and Restart Recovery

**Files:**
- Modify: `apps/api/src/modules/exams/exam.repository.ts`, `exam.service.ts`, `exam.routes.ts`
- Create: `apps/api/test/exam-recovery.integration.test.ts`
- Reuse landed PostgreSQL blocker/waiter harnesses where possible

**Lock/retry contract:**

- Every mutation uses a serializable transaction and deterministic `User → ExamAttempt → ExamAnswer/question state → ExamMutation` row-lock order. Start locks User then mutation; existing mutation replay remains ownership-scoped. Key/hash conflict checks happen before status shortcuts. Deterministic success/domain-error outcomes are committed; retryable transaction failures are not. Mutation snapshots/replays exclude request ID and `serverNow`; the route supplies fresh time after the transaction.
- Sample `Clock.now()` only after the attempt lock for attempt mutations. Boundary is exactly `now >= expiresAt`.
- Retry Prisma `P2034` only, at most three retries with injected deterministic backoff (production 10/25/50 ms); do not retry arbitrary errors.
- Finalization sets answer correctness and canonical scores once. If answer/play discovers expiry, persist the operation's canonical `409 EXAM_FINISHED` outcome, return a discriminated service outcome, commit finalization, then map it to the landed error envelope outside the transaction; never throw inside and roll it back.
- GETs do not finalize. Submit is the explicit finalizer. Reads may report effective expiry without hidden result data.

- [ ] **Step 1: RED deterministic race tests**

Use external PostgreSQL blockers and verify PIDs/wait queries. Cover:

- answer at expiry minus 1 ms accepted; at expiry finalizes then returns 409;
- same-key concurrent start/answer/play/submit replays the exact canonical status/payload while route-level `serverNow` and error request IDs remain fresh where applicable;
- different-key concurrent submits return identical stored result;
- answer-wins race is scored; submit-wins race rejects stale answer;
- lower revision arriving late never overwrites a newer selection;
- two different play keys cap at two; same-key lost response counts once;
- serialization failure retries exactly and bounded exhaustion surfaces safely;
- process/app client restart preserves queue-independent DB progress and result; do not vaguely restart the shared database service.

- [ ] **Step 2: Run RED**

```powershell
npm run build -w @hanzi/shared
npm run test:integration -w apps/api -- exam-recovery.integration.test.ts exams.integration.test.ts
```

- [ ] **Step 3: Implement and stress both settlement orders**

Repeat every lock race ten times. Assert one attempt for start replay, play count never exceeds two, exactly one final score, immutable mutation count, and no deadlocks/hangs.

- [ ] **Step 4: Verify**

```powershell
npm run build -w @hanzi/shared
npm run test:integration -w apps/api -- exam-recovery.integration.test.ts exams.integration.test.ts
npm run typecheck -w apps/api
```

- [ ] **Step 5: Commit**

```powershell
git add apps/api
git commit -m "fix: harden exam expiry and retries"
```

---

### Task 5: Authorized Exam Client, Versioned Offline Queue, Store, and Timer

**Files:**
- Create: `apps/web/src/features/exams/exam.api.ts`, `exam.store.ts`, `exam-queue.ts`
- Create: `apps/web/src/features/exams/exam.api.test.ts`, `exam.store.test.ts`, `exam-queue.test.ts`
- Create: `apps/web/src/features/exams/components/ExamTimer.vue`, `ExamTimer.test.ts`

**Queue/storage contract:**

- Use `authorizedFetch`; never store or pass a bearer token from page/store code.
- Queue key is `hanzi:exam-queue:<userId>:<attemptId>`. Payload is versioned and contains only `{ questionIndex, selectedOptionId, revision, idempotencyKey, queuedAt }`.
- Never persist tokens, speech text, options, correct-answer/key metadata, explanations, source metadata, API errors, or whole attempts. Operation idempotency UUIDs are allowed only in the minimal versioned records defined here.
- Persist a second minimal user-scoped pending-operation record `hanzi:exam-ops:<userId>:<attemptId-or-new>` for unaccepted start/play/submit operations: operation kind, attempt/question index where applicable, idempotency UUID, safe request body/identity, and created time only. This makes lost-response retry stable across reload. Clear an operation only after its response/outcome is accepted; apply the same corruption, generation, multi-tab, and cross-user rules as the answer queue.
- Corrupt/unknown-version JSON is quarantined/cleared with a safe UI error, never executed.
- A changed option gets revision `max(server, local)+1` and a fresh UUID operation key. Retry of the same pending selection retains exact revision/key/body. Coalesce to the highest revision per question.
- Serialize direct save and queue flush per question; `flushQueue` is single-flight and sequential. Network/5xx retains entries. `authorizedFetch` handles refresh. Terminal validation errors surface and stop retry loops. `EXAM_ANSWER_STALE` triggers a resume/merge. Finalized attempts clear their queue after result is accepted.
- On reload merge server selections with higher local queued revisions. Equal revision with different choices is a fail-closed multi-tab conflict; a `storage` event triggers merge/resync and never silently overwrites.
- Store has one authenticated user/attempt generation and AbortController. Logout, account crossover, route change and reset abort/suppress late start/resume/save/play/submit responses. No prior user's attempt/question is ever published.
- Start/play/submit keep stable keys until a response is accepted. Concurrent identical actions coalesce; conflicting payloads fail locally.
- Submit awaits pending saves then a queue flush. Early submit is blocked while offline entries remain. At effective expiry, immediately lock answer/play/keyboard mutations and freeze new queue writes. Preserve the remaining unsynced count as client-only state. On reconnect, send/retry the stable submit operation; do not begin new answer/play flushes after the known boundary. If an already in-flight answer/play returns recorded `EXAM_FINISHED`, stop flushing and fetch the canonical result because that mutation may already have finalized the attempt. Support and test both answer-finalizes-first and submit-finalizes-first settlement orders. Show the client-only unsynced count on result before clearing answer/pending-operation storage; never claim the server result contains that count.

**Timer contract:**

- Estimate server offset from request start/response receive midpoint. Resync from fresh `serverNow` only for the current user/attempt generation; tag samples with a local monotonically increasing request sequence and reject a response whose sequence is older than the last accepted sample.
- Recompute from absolute timestamps on every tick, `visibilitychange`, and `pageshow`; clean all timers/listeners.
- At zero the timer locks exam inputs before requesting finalization. Auto-submit is single-flight and keyed by current user/attempt generation. It cannot fire after logout/crossover/unmount or twice after visibility changes.

- [ ] **Step 1: RED tests**

Cover exact API headers/body/no-store errors; durable reload retry for start/play/submit keys; changed answer revision/key; same-selection retry; ordered/coalesced single-flight flush; 401 refresh; network/5xx retention; terminal 4xx; stale merge; corrupt/versioned answer and operation storage; multi-tab events/conflict; no cross-user reads; logout/crossover and both late settlement orders; submit-await-flush; expiry input lock/frozen queue, answer-finalizes and submit-finalizes orders, client-only unsynced reporting; midpoint offset/monotonic sample sequence; visibility/pageshow; one auto-submit; cleanup.

- [ ] **Step 2: Run RED**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/web -- exam.api.test.ts exam.store.test.ts exam-queue.test.ts ExamTimer.test.ts
```

- [ ] **Step 3: Implement and stress**

Use inverted promises for lifecycle/race tests and repeat late-response/logout/storage/timer cases ten times.

- [ ] **Step 4: Verify**

```powershell
npm run test -w apps/web -- exam.api.test.ts exam.store.test.ts exam-queue.test.ts ExamTimer.test.ts
npm run typecheck -w apps/web
npm run build -w apps/web
```

- [ ] **Step 5: Commit**

```powershell
git add apps/web/src/features/exams
git commit -m "feat: add resilient exam state and timer"
```

---

### Task 6: Setup, Exam, Results, Speech, Router, and Accessible UX

**Files:**
- Create: `apps/web/src/features/exams/ExamSetupPage.vue`, `ExamPage.vue`, `ExamResultPage.vue`
- Create: `apps/web/src/features/exams/components/ListeningQuestion.vue`, `ReadingQuestion.vue`, `ExamProgress.vue`
- Create corresponding page/component tests
- Modify: `apps/web/src/app/router.ts`, `router.test.ts`
- Modify: `apps/web/src/layouts/AppLayout.vue`, relevant layout tests
- Modify/reuse: `apps/web/src/features/study/speech.ts`, `shortcuts.ts`, and tests only as needed

**Routes and UX:**

- Protected `/exams`, `/exams/:attemptId`, `/exams/:attemptId/result` preserve full redirect targets.
- Setup enables only HSK1 and exactly 10/20. If the landed Mandarin speech adapter reports unsupported, disable new starts with Vietnamese guidance. Do not require a preloaded `zh-CN` voice list when the APIs can still use browser fallback. A direct/resumed existing attempt on an unsupported browser still loads sanitized questions/timer and permits reading answers, navigation, submit, expiry and result; only play is disabled with guidance.
- Exam page never receives hidden key/explanation/speech/source fields before finalization. Listening options appear before speech, but speech occurs only after the current successful play response. A stale response for another user/attempt/question must not speak. Cancel speech on question change, submit, route leave, unmount, logout, and account crossover.
- Runtime speech failure after server play is reported and consumes that recorded play; never claim a refund.
- No correctness feedback before finalization. Show saved/pending/offline state, section/progress, two-play counter, server timer, confirmation dialog, expiry/unsynced state and resume.
- Result shows exact overall/listening/reading percentages, elapsed/finalized time, selected/correct answers and explanations. Display `Bài luyện mô phỏng` and `Không phải đề thi HSK chính thức`.
- Keys: 1–4 choose option, `P` play, arrows navigate, `Ctrl+Enter` opens submit confirmation. Reuse exported `isInteractiveTarget`; ignore anchors, controls, contenteditable descendants, modifier/composition/repeat, open dialogs, inactive/loading/finalized/result states.
- Modal confirmation traps focus, makes background inert where supported, restores focus, and handles Escape.

- [ ] **Step 1: RED page/router/layout tests**

Setup: HSK1, 10/20, unsupported speech start block, double start, full redirect. Exam: sanitized props/raw HTML, unsupported-speech direct resume with play disabled but reading/submission usable, server-before-speech ordering, stale play suppression, two plays, runtime speech failure, answers/revisions, offline/pending, timer/expiry, resume, submit confirmation/focus, keyboard interactive descendants, route/logout/crossover/unmount cleanup. Result: result gate, exact scores/time, explanations, disclaimer, retry/error states. Use both settlement orders and real router guards rather than bypassing them.

- [ ] **Step 2: Run RED**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/web -- ExamSetupPage.test.ts ExamPage.test.ts ExamResultPage.test.ts router.test.ts
```

- [ ] **Step 3: Implement and verify**

```powershell
npm run test -w apps/web -- ExamSetupPage.test.ts ExamPage.test.ts ExamResultPage.test.ts router.test.ts
npm run typecheck -w apps/web
npm run build -w apps/web
```

- [ ] **Step 4: Commit**

```powershell
git add apps/web
git commit -m "feat: add HSK practice exam screens"
```

---

### Task 7: Isolated Browser Journeys, Documentation, and Final Gate

**Files:**
- Create: `tests/e2e/exams.spec.ts`
- Modify: `README.md`
- Modify: `tests/e2e/stack.ts`, `stack-lifecycle.ts`, `stack-lifecycle.node-test.ts`
- Modify: `.github/workflows/ci.yml` only if the existing generic E2E command does not already discover the new spec

**E2E rules:**

- Reuse the landed `hanzi-e2e` isolated `compose.test.yaml` lifecycle. Never run `docker compose down -v` without an explicit isolated project/file. Extend the checked-in stack orchestrator with unit-tested port ownership handling: if `127.0.0.1:8080` is published by the expected Docker Compose project `hanzi-app`, service `web`, snapshot its exact ID/name/state, stop only that ID, and restore that exact container in `finally`; require healthy restoration only when it was initially running. An initially stopped expected container remains stopped and untouched. If the owner is a different container or non-Docker process, fail fast without stopping it. Inspect isolated db/api/web and migrate status before teardown and clean only exact `hanzi-e2e` resources. Lifecycle tests cover success, startup failure, signal, restore failure, unknown owner, and already-stopped dev web.
- Install deterministic `speechSynthesis` and `SpeechSynthesisUtterance` via `addInitScript`; record calls. Also test a context with no speech APIs is blocked.
- Register once to respect auth rate limits. Start a 10-question HSK1 practice with a stable start key. Verify raw start/GET/answer HTML/JSON contain no hidden field names/values recursively.
- For listening, observe the play response before the speech stub call, retry one play with the same key, consume a second distinct play, and verify a third is disabled/rejected without speech.
- Answer both sections, verify no correctness, submit, and assert exact total/section scores and explanations.
- Offline: abort only answer endpoints, create multiple selections, verify coalesced versioned queue without secrets, reload/resume same account, reconnect/flush in order, then submit and confirm the accepted latest revision.
- Expiry: the landed test clock is request-scoped. Inject guarded `x-hanzi-test-now`/secret headers into relevant browser exam requests or use `testClockFetch`; never add a production query flag, global mutable clock, or bundle hook. Resync the page, verify one auto-submit/result, compare repeated canonical submit payloads exactly after omitting `serverNow`, and assert each transport `serverNow` matches the request-scoped clock.
- Exercise route/logout/account-crossover cleanup and no external network requests. Account for configured auth/exam rate limits without spoofing IPs or weakening production settings.

- [ ] **Step 1: RED then GREEN focused E2E slices**

Implement standard, offline/reload, expiry/idempotency, no-speech, and auth/lifecycle journeys incrementally. Every run must prove pre-teardown health, output safety, exact cleanup, and development-container restoration even on failure.

- [ ] **Step 2: Document exact scope**

README covers HSK1-only availability, 10/20 questions and minutes, two-play rule, speech prerequisite/runtime failure semantics, offline queue/expiry limitations, score meaning, privacy of hidden answers, and the non-official disclaimer. Do not promise offline first load or guaranteed device voices.

- [ ] **Step 3: Review scope and commit Task 7**

Run focused exam E2E slices and orchestration lifecycle tests before commit. Confirm `git diff --check`, exact Task 7 scope, no `.only`, no production test hook, pre-teardown health, exact cleanup, and development-container restoration.

```powershell
git add tests/e2e README.md .github/workflows/ci.yml
git commit -m "test: cover HSK practice exam journeys"
```

- [ ] **Step 4: Run the final Phase-4 gate on the committed source under Node 24**

```powershell
git diff --check
git diff --check 668b4b55f8b0b57c9235181ccea4bd93df488d55..HEAD
npm run prisma:generate
npm run build -w @hanzi/shared
npm run verify:hanzi-data
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run test:e2e-lifecycle
npm run build
docker compose --file compose.yaml build
npm run test:e2e
git status --short
```

Expected: `git status --short` is clean before and after the gate; fresh migration chain and prior-latest upgrade evidence pass; all unit/data/integration/lifecycle/browser tests pass; no pre-submit secret leakage; lost-response canonical replays are exact and transport time is fresh; answer revisions cannot regress; play count never exceeds two; expiry boundary is server-authoritative; E2E output is safe; isolated fresh volume is removed. A development web container that was initially running is restored healthy; one initially stopped remains stopped; one initially absent remains absent.

- [ ] **Step 5: Handle any post-commit gate failure honestly**

If the post-commit gate fails, add a separate TDD fix commit, rerun the entire gate from the clean new HEAD, and obtain scoped re-review. Do not amend away failing evidence or claim completion from pre-commit results.

## Phase-4 Completion Condition

The work is complete only after every task commit has an independent review, the final integrated range review has no Critical/Important/Minor findings, the exact final gate is green on the committed source, `git status --short` is clean, and no isolated E2E resources remain. A development web container that was initially running must be restored healthy; one initially stopped must remain stopped; one initially absent must remain absent.
