# Hanzi Writing Practice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add guided Hanzi stroke animation and stroke-order/direction practice for characters in a deck, with local character data, retry-safe persisted attempts, resilient fallbacks, and the landed study-session lifecycle.

**Architecture:** Bundle the exact starter-character JSON from pinned `hanzi-writer-data`, validate it before replacement, and serve it only from the app origin. Isolate pinned Hanzi Writer 3.7.3 behind an adapter that uses only real library APIs. Persist writing outcomes as ordinary idempotent `StudyAttempt` rows, while the existing study store remains authoritative for session start, local completed-item count, first-close, unload cleanup, logout/user crossover, and late-response suppression.

**Tech Stack:** Node.js 24.x, pinned `hanzi-writer@3.7.3`, pinned `hanzi-writer-data@2.0.1`, Vue 3/Pinia, Vitest/jsdom, Fastify/Prisma/PostgreSQL, Docker/Nginx, Playwright.

## Global Constraints

- Phase 2 is complete at `06ca415bf44f86271453db9e688433eb336d3a6e` before this plan starts.
- Practice checks stroke order and direction only; UI/docs never claim to grade beauty or free-form handwriting.
- Hanzi Writer code, fonts, and character JSON are served by the local application origin. No default CDN loader, remote font, runtime query flag, debug route, global factory, or test-only production hook is allowed.
- “Offline starter data” means no third-party network is needed while the local app origin remains reachable; this phase does not add a service worker or promise disconnected first-load support.
- One card may contain multiple CJK ideographs. Punctuation, Latin text, variation selectors, unassigned gaps, and repeated characters are skipped.
- Writing metadata contains only `character`, `strokeCount`, `mistakes`, `hints`, and `completed`; mandatory `StudyAttempt` system columns remain populated separately.
- `Idempotency-Key` is a required UUID header for writing mutations. Same key/body returns the exact stored result; changed body returns `409 IDEMPOTENCY_CONFLICT`.
- Writing attempts never mutate `StudySession.completedItems` on the server. The landed study store increments its local count exactly once after a successful/replayed completed result, and first-close sends that snapshot.
- Lock order for the first insert is `User → Deck → StudySession → Card`. Exact replay is snapshot-authoritative after locking only the user, even if the source card/deck later changes.
- Keep the approved paper/clay/olive Hanzi palette, responsive Tianzige canvas, keyboard safety, Vietnamese copy, and accessible live status.
- Every targeted API/web test that consumes shared contracts first runs `npm run build -w @hanzi/shared`. All implementation and Docker gates run on Node 24.x; a host Node 22 warning is not runtime evidence.

## Locked File Map

```text
scripts/build-hanzi-data.ts
apps/web/public/hanzi-data/*.json
package.json
package-lock.json
apps/web/package.json
packages/shared/src/writing.ts
packages/shared/src/index.ts
packages/shared/src/errors.ts
packages/shared/test/writing.test.ts
apps/web/src/features/writing/
  characters.ts
  characters.test.ts
  writer.adapter.ts
  writer.adapter.test.ts
  writing.api.ts
  writing.api.test.ts
  WritingPage.vue
  WritingPage.test.ts
  components/WritingCanvas.vue
  components/WritingCanvas.test.ts
  components/WritingToolbar.vue
  components/WritingSessionSummary.vue
apps/web/src/features/study/study.store.ts
apps/web/src/features/study/study.store.test.ts
apps/web/src/app/router.ts
apps/web/src/app/router.test.ts
apps/web/src/features/decks/DeckDetailPage.vue
apps/web/src/features/decks/DeckPagesLifecycle.test.ts
apps/api/src/modules/writing/
  writing.repository.ts
  writing.service.ts
  writing.routes.ts
apps/api/src/modules/study/study.service.ts
apps/api/src/app.ts
apps/api/src/errors.ts
apps/api/test/errors.test.ts
apps/api/test/writing.integration.test.ts
docker/nginx.conf
.github/workflows/ci.yml
tests/e2e/writing.spec.ts
README.md
```

---

### Task 1: Canonical CJK Contract and Local Stroke-Data Pipeline

**Files:**
- Create: `packages/shared/src/writing.ts`, `packages/shared/test/writing.test.ts`
- Create: `apps/web/src/features/writing/characters.ts`, `characters.test.ts`
- Create: `scripts/build-hanzi-data.ts`
- Generated: `apps/web/public/hanzi-data/*.json`
- Modify: `packages/shared/src/index.ts`, root `package.json`, `package-lock.json`, `apps/web/package.json`
- Modify: `docker/nginx.conf`, `.github/workflows/ci.yml`

**Interfaces:**
- Produces `isCjkIdeograph(value: string): boolean` and `extractCjkCharacters(text: string): string[]` from `@hanzi/shared`.
- Produces validated `HanziCharacterData = { strokes: string[]; medians: [number, number][][]; radStrokes?: number[] }`.
- Produces root commands `npm run build:hanzi-data` and read-only `npm run verify:hanzi-data`.
- Runtime URL is exactly `/hanzi-data/${encodeURIComponent(character)}.json`; filenames use one validated code point, for example `你.json`.

- [ ] **Step 1: Pin dependencies and write failing Unicode tests**

```powershell
npm install --save-exact -w apps/web hanzi-writer@3.7.3
npm install --save-exact -D hanzi-writer-data@2.0.1
```

Add shared and web tests that require unique display order for `谢谢你，Alice！谢谢`, Extension A, astral unified ideographs, Extensions G/H, compatibility ideographs, variation-selector removal, rejection of surrogate fragments/path separators, and rejection of representative unassigned gaps. Implement the predicate with the JavaScript `\p{Unified_Ideograph}` binary property over exactly one Unicode code point, not a broad numeric span.

- [ ] **Step 2: Run RED**

```powershell
npm run test -w @hanzi/shared -- writing.test.ts
npm run build -w @hanzi/shared
npm run test -w apps/web -- characters.test.ts
```

Expected: FAIL because the shared writing contract and web wrapper do not exist.

- [ ] **Step 3: Implement the canonical contract and exact build/verify commands**

`apps/web/src/features/writing/characters.ts` re-exports the shared functions; it does not define a second predicate. `scripts/build-hanzi-data.ts` imports the 30 starter cards and imports the canonical extractor source-relatively from `../packages/shared/src/writing.js` (resolved by `tsx`), so clean `npm ci` verification, `predev`, and `prebuild` never depend on an existing untracked shared `dist`. It resolves every dependency/source/destination path, asserts every source and destination remains inside its expected root, parses each dependency JSON, and validates:

```ts
type HanziCharacterData = {
  strokes: string[]
  medians: [number, number][][]
  radStrokes?: number[]
}
```

Each stroke is a non-empty SVG path, `medians.length === strokes.length`, and every median has at least two finite `[x,y]` points. Validate against Hanzi Writer 3.7.3's exact 1024-unit Make Me a Hanzi bounds from `Positioner.ts`: `x` is `0..1024` and `y` is `-124..900`; include accepted boundary/negative-y fixtures and just-outside rejection tests. Build validates all source data into a temporary sibling directory before removing/replacing only `apps/web/public/hanzi-data`. Verify is read-only and fails on missing/extra files, parse/shape errors, or any byte mismatch from pinned `hanzi-writer-data`.

- [ ] **Step 4: Wire build, Nginx, and CI**

Add root scripts:

```json
{
  "build:hanzi-data": "tsx scripts/build-hanzi-data.ts build",
  "verify:hanzi-data": "tsx scripts/build-hanzi-data.ts verify"
}
```

Add these exact web hooks so both clean direct workspace dev/build and root builds create shared `dist` before Vite imports `@hanzi/shared`, then validate/copy stroke data:

```json
{
  "dev": "vite",
  "predev": "npm --prefix ../.. run build -w @hanzi/shared && tsx ../../scripts/build-hanzi-data.ts build",
  "prebuild": "npm --prefix ../.. run build -w @hanzi/shared && tsx ../../scripts/build-hanzi-data.ts build"
}
```

Add this Nginx block before `location /` so missing/corrupt data is never converted to SPA HTML:

```nginx
location ^~ /hanzi-data/ {
  try_files $uri =404;
}
```

CI runs `npm run verify:hanzi-data` immediately after `npm ci` and before typecheck/build. Vite already copies `public/` into `dist`, so `Dockerfile.web` is unchanged.

- [ ] **Step 5: Run GREEN and production-asset checks**

```powershell
npm run build -w @hanzi/shared
npm run build:hanzi-data
npm run verify:hanzi-data
npm run test -w @hanzi/shared -- writing.test.ts
npm run test -w apps/web -- characters.test.ts
npm run build -w apps/web
```

Expected: exact starter set generated; a modified, missing, extra, or malformed JSON makes verification fail without rewriting output.

- [ ] **Step 6: Commit**

```powershell
git add scripts apps/web/public/hanzi-data apps/web/src/features/writing/characters.ts apps/web/src/features/writing/characters.test.ts apps/web/package.json packages/shared package.json package-lock.json docker/nginx.conf .github/workflows/ci.yml
git commit -m "feat: package local Hanzi stroke data"
```

---

### Task 2: Real Hanzi Writer Adapter and Responsive Canvas

**Files:**
- Create: `apps/web/src/features/writing/writer.adapter.ts`, `writer.adapter.test.ts`
- Create: `apps/web/src/features/writing/components/WritingCanvas.vue`, `WritingCanvas.test.ts`

**Interfaces:**
- Produces `createWriterAdapter(target, callbacks): WriterAdapter` and typed `WritingDataUnavailable`/`WritingOperationCancelled` errors.
- `load(character)` resolves `{ character; strokeCount }` from validated local JSON.
- `startQuiz()` resolves `{ character; strokeCount; mistakes; hints; completed: true }` only on completion.
- `cancelActiveStroke()` cancels the active gesture and returns the replacement quiz promise from the current accepted stroke.
- `restartQuiz()` restarts at stroke zero and returns the replacement quiz promise; cumulative mistakes/hints remain part of the same attempt.
- `animate()` and `showHint()` are Promise-returning, single-flight operations.
- `updateDimensions({ width, height })` delegates to the real writer; `dispose()` cancels operations, gates callbacks, clears the target, and resolves after local references are released.

- [ ] **Step 1: Write RED adapter/canvas tests against the real 3.7.3 surface**

Tests mock only documented Hanzi Writer methods: `create`, `setCharacter`, `quiz`, `cancelQuiz`, `animateCharacter`, `highlightStroke`, and `updateDimensions`. Cover local URL/status/JSON/schema failures mapping to `WRITING_DATA_UNAVAILABLE`, `strokes.length` metadata, `acceptBackwardsStrokes:false`, `showHintAfterMisses:false`, mistake/accepted-stroke tracking, manual current-stroke hint count, active-gesture cancel/restart using `quizStartStrokeNum`, stale load/animation callbacks, concurrent hint/reset suppression, generation gating after dispose, and no unhandled rejection.

Canvas tests cover one adapter reused through character changes, Tianzige labelling, reduced motion, gesture-active state, zero-size fallback, `ResizeObserver` updates, observer teardown, and old-character callback suppression.

- [ ] **Step 2: Run RED**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/web -- writer.adapter.test.ts WritingCanvas.test.ts
```

Expected: FAIL because adapter/component are absent.

- [ ] **Step 3: Implement local loader and real library lifecycle**

Fetch only `/hanzi-data/${encodeURIComponent(character)}.json`, require HTTP 200 JSON with the Task-1 shape, and derive `strokeCount` from `strokes.length`. Create one writer with width/height from the component, padding `14`, stroke `#8c491a`, radical `#7a8a5e`, outline `rgba(140,73,26,.16)`, `acceptBackwardsStrokes:false`, `showHintAfterMisses:false`, and a loader backed only by validated local data. Reuse it with `setCharacter` rather than creating one writer per queue item.

Track accepted strokes from `onCorrectStroke` and mistakes from `onMistake`/`onComplete`. `showHint()` calls `highlightStroke(acceptedStrokeCount)` exactly once and never animates the whole character. `cancelActiveStroke()` calls `cancelQuiz()` before document `mouseup/touchend`, then restarts with `{ quizStartStrokeNum: acceptedStrokeCount }`; accepted strokes are never described as undoable. `restartQuiz()` cancels and starts from zero. The library has no `destroy()` API: local `dispose()` increments generation, cancels quiz, settles/cancels adapter promises, clears the target, and makes all later callbacks no-ops; tests must not claim Hanzi Writer removes global listeners.

- [ ] **Step 4: Implement responsive canvas**

The component keeps one adapter instance, loads the new character through it, and never calls a nonexistent library cleanup method. A `ResizeObserver` computes a square canvas from the target width with a deterministic `280px` fallback when zero-sized, calls `updateDimensions`, and disconnects on unmount. It emits `complete`, `unavailable`, and gesture-state events, and ignores cancellation errors while surfacing typed data errors via `aria-live`.

- [ ] **Step 5: Run GREEN**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/web -- writer.adapter.test.ts WritingCanvas.test.ts
npm run typecheck -w apps/web
```

- [ ] **Step 6: Commit**

```powershell
git add apps/web/src/features/writing
git commit -m "feat: add guided Hanzi writing canvas"
```

---

### Task 3: Retry-Safe Writing Attempt API

**Files:**
- Modify: `packages/shared/src/writing.ts`, `packages/shared/test/writing.test.ts`, `packages/shared/src/errors.ts`
- Create: `apps/api/src/modules/writing/writing.repository.ts`, `writing.service.ts`, `writing.routes.ts`
- Create: `apps/api/test/writing.integration.test.ts`
- Modify: `apps/api/src/app.ts`, `apps/api/src/errors.ts`, `apps/api/src/modules/study/study.service.ts`
- Modify: `apps/api/test/errors.test.ts`

**Interfaces:**
- Produces `POST /api/v1/writing/attempts` with required shared `IdempotencyHeaders`.
- Body is exact/strict:

```ts
type RecordWritingAttemptInput = {
  sessionId: string
  deckId: string
  cardId: string
  character: string
  strokeCount: number
  mistakes: number
  hints: number
  completed: boolean
}
```

- Output reuses `StudyAttemptResult = { attemptId; answeredAt }`.
- Metadata is `{ character; strokeCount; mistakes; hints; completed }`.
- Validation: `strokeCount` is `0..64`; `completed:true` requires `strokeCount >= 1`; `mistakes` is `0..200`; `hints` is `0..50`; `character` is one canonical CJK ideograph contained in the source card.

- [ ] **Step 1: Build shared output and write RED integration tests**

```powershell
npm run build -w @hanzi/shared
npm run test:integration -w apps/api -- writing.integration.test.ts
```

Tests cover a completed WRITING attempt on an owned deck and a public foreign deck; incomplete missing-data skip with zero strokes; conditional counter/character/body validation; wrong/closed/non-WRITING/foreign session; hidden/private/missing/replaced deck/card; session/deck/card mismatch; required key; same-key exact replay; changed-body conflict; concurrent same-key deep equality with one row/streak transition; no `completedItems` mutation; request-scoped clock timestamp; replay after source deletion; and attempt-vs-delete/private/card-replacement in both commit orders.

Expected RED: route is absent.

- [ ] **Step 2: Implement exact contracts and error fields**

Use strict TypeBox objects with `additionalProperties:false`. Add `character`, `strokeCount`, `mistakes`, `hints`, and `completed` to the shared/API safe validation field sets, and extend `apps/api/test/errors.test.ts` so only those field identifiers—not messages, values, or schema params—can cross the error boundary. Missing/foreign sessions are `404 STUDY_SESSION_NOT_FOUND`; hidden/missing deck is `404 DECK_NOT_FOUND`; missing/replaced card is `404 CARD_NOT_FOUND`; closed/mode/deck mismatch and changed idempotency reuse follow landed study error codes/statuses. No foreign-resource identifier leaks through 403.

- [ ] **Step 3: Implement repository/service with landed idempotency engine**

`WritingRepository` supplies transaction lock methods for Deck, StudySession, and Card. Extend the exported `studyAttemptRequestHash` operation union with `'writing'`; `WritingService` calls `studyAttemptRequestHash('writing', input)` so the canonical domain-separated SHA-256 covers the exact body without inventing a second hashing implementation. It composes a landed `StudyService` and calls its public `executeIdempotentAttempt` so required `idempotencyKey`, exact `resultSnapshot`, unique-race recovery, request-scoped `Clock`, and one streak update are identical to other study attempts.

For a new key, `executeIdempotentAttempt` locks User first; the callback locks `Deck → StudySession → Card`, then verifies session owned/open/WRITING, `session.deckId === input.deckId`, `card.deckId === input.deckId`, and deck owned-or-PUBLIC. Store `mode:'WRITING'`, `rating:null`, `isCorrect:completed`, metadata above, and the clock instant. Do not update `StudySession.completedItems`. Exact replay returns the stored snapshot before current source validation so lost responses recover after source mutation/deletion.

- [ ] **Step 4: Register the route**

`registerWritingRoutes(app, { clock, jwtAccessSecret })` constructs `WritingRepository` plus the landed study repository/service and is registered after authentication alongside study routes. It never constructs a standalone `SystemClock`.

- [ ] **Step 5: Run GREEN, concurrency repetitions, and schema checks**

```powershell
npm run build -w @hanzi/shared
npm run test:integration -w apps/api -- writing.integration.test.ts
npm run typecheck
npx prisma validate
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
```

Run the same-key and deck-mutation race cases at least ten times. Expected: one attempt/streak transition, no deadlock, no completed-item server mutation, and no schema migration.

- [ ] **Step 6: Commit**

```powershell
git add packages/shared apps/api/src/modules/writing apps/api/src/modules/study/study.service.ts apps/api/src/app.ts apps/api/src/errors.ts apps/api/test/errors.test.ts apps/api/test/writing.integration.test.ts
git commit -m "feat: record Hanzi writing attempts"
```

---

### Task 4: Writing Client and Landed Study Lifecycle

**Files:**
- Create: `apps/web/src/features/writing/writing.api.ts`, `writing.api.test.ts`
- Modify: `apps/web/src/features/study/study.store.ts`, `study.store.test.ts`

**Interfaces:**
- Produces `writingApi.recordAttempt(input, idempotencyKey, signal)` through landed `authorizedFetch`.
- Produces `studyStore.recordWritingAttempt(input, signal)` with identity `writing:${sessionId}:${cardId}:${character}`.
- The interaction payload identity includes every request field; retry retains one key/body after network loss, changed payload while pending conflicts locally, and successful/replayed `completed:true` increments local `completedItems` exactly once.

- [ ] **Step 1: Write RED API/store lifecycle tests**

Cover strict endpoint/body/header, token refresh, one retry key/body, changed-payload conflict, duplicate pending coalescing, completed replay increment once, incomplete skip increment zero, ordinary failure retaining the key, success releasing the key, logout/direct user crossover/reset releasing queued keys, late response suppression, active accepted-session credential cleanup, completion snapshot, and no bearer stored in Pinia or error values.

- [ ] **Step 2: Run RED**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/web -- writing.api.test.ts study.store.test.ts
```

- [ ] **Step 3: Implement the client and extend interaction accounting**

`writing.api.ts` uses the same `authorizedFetch`/error mapping as study API. Extend `InteractionKind` with `writing`. Generalize `runInteraction` with an explicit `countsCompleted(result)` predicate; flashcard/rate/quiz keep `true`, writing returns `input.completed`. The store remains the sole owner of session cleanup, unload keepalive, first-close state, user generation, interaction keys, and late-response publication.

- [ ] **Step 4: Run GREEN and lifecycle stress**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/web -- writing.api.test.ts study.store.test.ts
npm run typecheck -w apps/web
```

Repeat logout/crossover/lost-response/complete-vs-skip ordering cases ten times; all must settle with no duplicate count or credential retention.

- [ ] **Step 5: Commit**

```powershell
git add apps/web/src/features/writing/writing.api.ts apps/web/src/features/writing/writing.api.test.ts apps/web/src/features/study/study.store.ts apps/web/src/features/study/study.store.test.ts
git commit -m "feat: add retry-safe writing client"
```

---

### Task 5: Writing Session Page, Router, and Accessible UX

**Files:**
- Create: `apps/web/src/features/writing/WritingPage.vue`, `WritingPage.test.ts`
- Create: `apps/web/src/features/writing/components/WritingToolbar.vue`, `WritingSessionSummary.vue`
- Modify: `apps/web/src/app/router.ts`, `router.test.ts`
- Modify: `apps/web/src/features/decks/DeckDetailPage.vue`, `DeckPagesLifecycle.test.ts`

**Interfaces:**
- Produces protected route `/write/:deckId`.
- Keyboard: `H` current-stroke hint, `R` restart character, `Enter` next only after recorded completion/skip; form controls and modified shortcuts are ignored.
- Uses landed `studyStore.startSession({ mode:'WRITING', deckId })`, `recordWritingAttempt`, normal `completeSession`, unload keepalive, and accepted-session cleanup.

- [ ] **Step 1: Write RED page/router/CTA tests**

Cover unique-character queue mapped to first source card; multi-character/duplicate/punctuation extraction; no-CJK zero state without creating a session; card/pinyin/meaning context; real canvas event wiring; hint/restart/gesture cancel; stable completed retry; missing-data retry that succeeds without advancing or recording, missing-data skip with zero strokes; all-unavailable summary distinct from no-CJK; pointer/keyboard double completion; skip-vs-complete race; progress and final summary; completion first-close retry; protected route with full redirect; public deck CTA redirect to login; and owner/public deck access.

Lifecycle tests use inverted/deferred promises for route deck-id change, direct unmount, normal route leave, beforeunload duplication, logout/direct user crossover during start/attempt/close, accepted late start, lost attempt response, stale completion response, and both response-before/after teardown. No route may publish another user's character/session data.

- [ ] **Step 2: Run RED**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/web -- WritingPage.test.ts router.test.ts DeckPagesLifecycle.test.ts
```

- [ ] **Step 3: Implement queue and lifecycle**

Load visible deck cards, derive one queue entry per unique CJK character using its first card, and create a WRITING session only when the queue is non-empty. Keep one `AbortController`/route generation per page instance. On `WRITING_DATA_UNAVAILABLE`, retain the same queue item and expose `Thử tải lại` plus `Bỏ qua`; retry re-runs the local data load under a new adapter generation and never records or advances unless it succeeds. Submit exactly once per item after canvas completion or explicit unavailable skip. Do not advance until the retry-safe attempt returns; close with the store's server-confirmed local count. Mirror the landed Flashcard/Review/Quiz accepted-session cleanup and credential release contracts instead of creating a page-local bearer or raw authenticated fetch.

- [ ] **Step 4: Implement approved UI and three distinct empty outcomes**

Use paper surface, clay stroke, olive completion, Tianzige grid, character/pinyin/meaning, progress pill, and Vietnamese actions. Distinguish: deck has no CJK; every character data file is unavailable; user completed/skipped all items. `aria-live` announces accepted stroke/completion/unavailable/retry states. Do not describe restart as undoing accepted strokes or grading handwriting quality.

- [ ] **Step 5: Run GREEN and stress**

```powershell
npm run build -w @hanzi/shared
npm run test -w apps/web -- WritingPage.test.ts router.test.ts DeckPagesLifecycle.test.ts
npm run typecheck -w apps/web
npm run build -w apps/web
```

Repeat route/logout/unload/late-response cases ten times.

- [ ] **Step 6: Commit**

```powershell
git add apps/web/src/features/writing apps/web/src/app/router.ts apps/web/src/app/router.test.ts apps/web/src/features/decks/DeckDetailPage.vue apps/web/src/features/decks/DeckPagesLifecycle.test.ts
git commit -m "feat: add Hanzi writing practice flow"
```

---

### Task 6: Real-Writer E2E, Fallback, Documentation, and Completion Gate

**Files:**
- Create: `tests/e2e/writing.spec.ts`
- Modify: `README.md`

**Interfaces:**
- Produces browser regression coverage for local data, real median drawing, persisted completed/incomplete attempts, session summary, auth routing, and zero external origins.

- [ ] **Step 1: Write the supported-character E2E journey with the real bundle**

Install a Playwright `request` listener before navigation and fail if any request origin differs from `http://127.0.0.1:8080`. Open the official starter deck, enter `/write/:deckId`, fetch the current character's real local JSON from the same origin, validate it, and draw every median with Playwright mouse events. Map each Hanzi Writer point to the canvas square as:

```text
screenX = left + padding + (x / 1024) * (size - 2 * padding)
screenY = top  + padding + ((900 - y) / 1024) * (size - 2 * padding)
```

Use one real hint before completing. Assert saved completion, session summary, exact dashboard attempt increase, and persisted reload. Do not inject a factory, query flag, global hook, debug endpoint, or test-only branch into the production bundle.

- [ ] **Step 2: Add fallback/auth/local-asset E2E**

Create a deck containing `龘`, verify `/hanzi-data/%E9%BE%98.json` is a real Nginx 404 (never `index.html`), verify Vietnamese unavailable/skip UI, record `{ strokeCount:0, completed:false }`, and assert no completed-item count. Test the no-CJK zero state separately. Signed-out `/write/:deckId` redirects with full target; public deck remains readable and its writing CTA routes through login.

- [ ] **Step 3: Run the complete Phase-3 gate on final source**

```powershell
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

Expected: all gates pass on Node 24 Docker; local-data verifier is read-only; writing E2E emits no external request; API races create one attempt/streak transition; health inspection precedes exact `hanzi-e2e` cleanup; any pre-existing development web container used for port 8080 is restored healthy.

- [ ] **Step 4: Document exact scope and commit**

README explains supported starter characters, local-origin data, `H`/`R`/`Enter`, missing-data skip, and that practice checks order/direction rather than visual quality. It does not promise disconnected first-load support.

```powershell
git add tests/e2e/writing.spec.ts README.md
git commit -m "test: cover Hanzi writing practice"
```

## Phase-3 Completion Gate

```powershell
git status --short
npm run verify:hanzi-data
npm run lint
npm run typecheck
npm run test
npm run test:integration
npm run test:e2e-lifecycle
npm run build
docker compose --file compose.yaml build
npm run test:e2e
```

Expected: clean worktree; all checks pass; starter writing works without third-party network; unsupported data is an explicit 404/skip; exact replay is stable; no GET creates state; lifecycle cleanup remains account-safe; no exam files or behaviors are included.
