# Hanzi Writing Practice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add guided Hanzi stroke animation and stroke-order/direction practice for characters in a deck, with local character data, resilient fallbacks, and persisted writing attempts.

**Architecture:** Keep stroke rendering and quiz evaluation in the browser through Hanzi Writer. Package only the starter characters' stroke JSON into the web image, isolate the library behind a Vue-friendly adapter, and send compact validated outcome metadata to the existing study API.

**Tech Stack:** Existing phases 1–2, Hanzi Writer, hanzi-writer-data, Vue 3, Vitest/jsdom, Fastify/Prisma, Playwright.

## Global Constraints

- Complete the phase-2 completion gate before starting.
- Practice checks stroke order/direction only; never claim to grade beauty or free-form handwriting.
- Never use Hanzi Writer's default runtime CDN loader.
- Starter characters work offline. Missing character data shows retry/skip and does not lose the session.
- One card may contain multiple CJK characters; punctuation, Latin text, and duplicate characters are skipped.
- Persist only character, stroke count, mistakes, hints, completion, card/session references, and timestamps.
- Keep the approved Hanzi palette and mobile-first writing canvas.

## Locked File Additions

```text
scripts/build-hanzi-data.ts
apps/web/public/hanzi-data/*.json
apps/web/src/features/writing/
  characters.ts
  writer.adapter.ts
  writing.api.ts
  WritingPage.vue
  components/WritingCanvas.vue
  components/WritingToolbar.vue
apps/api/src/modules/writing/
  writing.service.ts
  writing.routes.ts
packages/shared/src/writing.ts
```

---

### Task 1: Local Stroke-Data Build Pipeline

**Files:**
- Create: `scripts/build-hanzi-data.ts`
- Create: `apps/web/src/features/writing/characters.ts`, `characters.test.ts`
- Modify: root `package.json`, `apps/web/package.json`, `Dockerfile.web`
- Generated: `apps/web/public/hanzi-data/*.json`

**Interfaces:**
- Produces `extractCjkCharacters(text: string): string[]`.
- Produces `npm run build:hanzi-data`.
- Runtime URL contract: `/hanzi-data/${encodeURIComponent(character)}.json`; generated filenames use the actual validated CJK character, for example `你.json`.

- [ ] **Step 1: Install dependencies and write failing extraction tests**

```powershell
npm install -w apps/web hanzi-writer
npm install -D hanzi-writer-data
```

```ts
// apps/web/src/features/writing/characters.test.ts
import { describe, expect, it } from 'vitest'
import { extractCjkCharacters } from './characters.js'

describe('extractCjkCharacters', () => {
  it('returns unique CJK ideographs in display order', () => {
    expect(extractCjkCharacters('谢谢你，Alice！谢谢')).toEqual(['谢', '你'])
  })

  it('supports extension-A characters and ignores punctuation', () => {
    expect(extractCjkCharacters('㐀。你好')).toEqual(['㐀', '你', '好'])
  })
})
```

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/web -- characters.test.ts`

Expected: FAIL because the extractor is missing.

- [ ] **Step 3: Implement Unicode extraction**

Use code-point iteration and these ranges: `3400–4DBF`, `4E00–9FFF`, `F900–FAFF`, `20000–2FA1F`. Deduplicate with a Set while preserving first occurrence.

- [ ] **Step 4: Build the exact local data set**

`build-hanzi-data.ts` imports the 30 phase-1 starter cards, extracts every CJK character from `hanzi`, verifies the corresponding JSON exists under `hanzi-writer-data`, and copies each file to `apps/web/public/hanzi-data/` using the actual character plus `.json` as its filename. The extractor guarantees the filename stem is exactly one CJK code point, so path separators cannot enter the output path. It empties only that generated directory before rebuilding and fails if a starter character is missing.

Add `predev` and `prebuild` in the web workspace so the data is generated before Vite runs. Ensure the final Nginx image contains the directory.

- [ ] **Step 5: Verify generated assets and no CDN reference**

```powershell
npm run build:hanzi-data
npm run test -w apps/web -- characters.test.ts
npm run build -w apps/web
```

Expected: tests/build pass and each unique starter character has one JSON. Runtime network isolation is verified in Task 5 instead of inspecting source text.

- [ ] **Step 6: Commit source and deterministic generated assets**

```powershell
git add scripts apps/web/public/hanzi-data apps/web/src/features/writing/characters.ts apps/web/src/features/writing/characters.test.ts apps/web/package.json package.json package-lock.json Dockerfile.web
git commit -m "feat: package local Hanzi stroke data"
```

---

### Task 2: Hanzi Writer Adapter and Canvas Component

**Files:**
- Create: `apps/web/src/features/writing/writer.adapter.ts`, `writer.adapter.test.ts`
- Create: `apps/web/src/features/writing/components/WritingCanvas.vue`, `WritingCanvas.test.ts`

**Interfaces:**
- Produces `createWriterAdapter(target, character, callbacks): WriterAdapter`.
- `WriterAdapter` methods: `animate()`, `startQuiz()`, `undoCurrentStroke()`, `restartQuiz()`, `showHint()`, `destroy()`.
- Callback result: `{ character; strokeCount; mistakes; hints; completed }`.

- [ ] **Step 1: Write failing adapter tests**

Test local URL loading, completion metadata, mistake count, hint count, unfinished-stroke cancellation, full-character restart, cleanup, and a 404 path yielding typed error `WRITING_DATA_UNAVAILABLE` without unhandled promise rejection.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/web -- writer.adapter.test.ts WritingCanvas.test.ts`

Expected: FAIL because adapter/component are absent.

- [ ] **Step 3: Implement the adapter boundary**

Create Hanzi Writer with width/height derived from the target container, padding 14, stroke color `#8c491a`, radical color `#7a8a5e`, outline color `rgba(140,73,26,.16)`, and `charDataLoader` that fetches only `/hanzi-data/${encodeURIComponent(character)}.json`. Track `onMistake` and `onComplete` from quiz mode. `undoCurrentStroke` dispatches a pointer-cancel for the currently active, not-yet-accepted gesture and is disabled between gestures; accepted strokes are not undone. `restartQuiz` cancels and restarts the whole character. `showHint` animates the full character, increments the hint counter, then restarts quiz mode.

- [ ] **Step 4: Implement the canvas component**

The component owns one adapter instance, destroys it on character change/unmount, emits `complete` and `unavailable`, labels the practice region, includes a Tianzige-style dashed grid behind SVG, tracks whether a pointer gesture is active, and honors reduced motion by skipping automatic animation.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- writer.adapter.test.ts WritingCanvas.test.ts
npm run typecheck -w apps/web
```

Expected: PASS; changing characters calls `destroy` exactly once per old instance.

- [ ] **Step 6: Commit**

```powershell
git add apps/web/src/features/writing
git commit -m "feat: add guided Hanzi writing canvas"
```

---

### Task 3: Writing Attempt API

**Files:**
- Create: `packages/shared/src/writing.ts`
- Create: `apps/api/src/modules/writing/writing.service.ts`, `writing.routes.ts`
- Modify: `apps/api/src/app.ts`, `packages/shared/src/index.ts`
- Test: `apps/api/test/writing.integration.test.ts`

**Interfaces:**
- Produces `POST /api/v1/writing/attempts`.
- Input: `{ sessionId; cardId; character; strokeCount; mistakes; hints; completed; clientAttemptId }`.
- Output: `{ attemptId; recordedAt }`.

- [ ] **Step 1: Write failing validation/authorization tests**

Cover: successful WRITING session; replay of `clientAttemptId` returns the same attempt; non-WRITING session 409; another user's session/card 403; character not present in card 400; negative/over-limit counters 400; incomplete attempts may record but do not increment `completedItems`.

- [ ] **Step 2: Verify failure**

Run: `npm run test:integration -w apps/api -- writing.integration.test.ts`

Expected: FAIL with route not found.

- [ ] **Step 3: Define exact validation**

`character` must be one CJK code point and occur in the source card. `strokeCount` 1–64, `mistakes` 0–200, `hints` 0–50, `clientAttemptId` UUID. Metadata stored under:

```ts
type WritingAttemptMetadata = {
  character: string
  strokeCount: number
  mistakes: number
  hints: number
  completed: boolean
}
```

- [ ] **Step 4: Implement transactional persistence**

Verify session ownership/mode and card visibility. Upsert by `clientAttemptId` through the unique StudyAttempt column from phase 2. Create mode `WRITING`, `isCorrect = completed`, and increment session `completedItems` only for a newly inserted completed attempt.

- [ ] **Step 5: Verify**

```powershell
npm run test:integration -w apps/api -- writing.integration.test.ts
npm run typecheck
```

Expected: PASS, including idempotent retry.

- [ ] **Step 6: Commit**

```powershell
git add apps/api packages/shared
git commit -m "feat: record Hanzi writing attempts"
```

---

### Task 4: Writing Session UI

**Files:**
- Create: `apps/web/src/features/writing/writing.api.ts`, `WritingPage.vue`
- Create: `apps/web/src/features/writing/components/WritingToolbar.vue`, `WritingSessionSummary.vue`
- Test: `apps/web/src/features/writing/WritingPage.test.ts`
- Modify: `apps/web/src/app/router.ts`, `apps/web/src/features/decks/DeckDetailPage.vue`

**Interfaces:**
- Produces route `/write/:deckId`.
- Consumes phase-2 StudySession and Task-3 attempt API.
- Keyboard: `H` hint, `R` reset, `Enter` next after completion.

- [ ] **Step 1: Write failing page tests**

Test unique-character queue across cards, visible card/pinyin/meaning context, undo disabled outside an active gesture, hint/restart controls, completed attempt submission, duplicate retry ID, next-character transition, missing-data skip, all-unavailable zero state, progress, and final summary.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/web -- WritingPage.test.ts`

Expected: FAIL because page is absent.

- [ ] **Step 3: Implement queue and API state**

Load deck cards, map each unique character to its first source card, create WRITING StudySession, and generate one stable clientAttemptId per character. Do not submit on every stroke; submit once on completion or explicit skip with `completed: false`.

- [ ] **Step 4: Implement approved mobile-first UI**

Use paper background, surface canvas, clay strokes, olive success state, current character/pinyin/meaning, progress pill, Tianzige grid, undo-equivalent reset, hint, and next action. Announce correct stroke and unavailable-data states with `aria-live`. Disable shortcut handling while a form control has focus.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- WritingPage.test.ts
npm run typecheck -w apps/web
npm run build -w apps/web
```

Expected: PASS; page remains usable when every local JSON fetch rejects.

- [ ] **Step 6: Commit**

```powershell
git add apps/web
git commit -m "feat: add Hanzi writing practice flow"
```

---

### Task 5: Writing E2E, Fallback, and Documentation

**Files:**
- Create: `tests/e2e/writing.spec.ts`
- Modify: `README.md`, CI workflow if generated-data validation needs an explicit command

**Interfaces:**
- Produces regression coverage for local data, persistence, keyboard controls, and fallback.

- [ ] **Step 1: Write E2E journey**

Open the starter deck, start writing, complete one supported character through the deterministic Hanzi Writer test adapter, use one hint, finish, and assert the session summary plus dashboard attempt increase.

- [ ] **Step 2: Add missing-data journey**

Create a deck with `龘` only, intercept its local JSON with 404, verify the unavailable message and skip action, and verify no completed writing count is added.

In the supported-character journey, listen to every Playwright `request` event from navigation through completed practice and fail the test if any request origin differs from `http://127.0.0.1:8080`. This proves fonts, Hanzi Writer code, and stroke data use the local Dockerized app rather than a CDN.

- [ ] **Step 3: Add build integrity check**

Add `npm run verify:hanzi-data` that compares the starter character set with generated filenames and fails on missing/extra files. Run it in CI before the web build.

- [ ] **Step 4: Run completion gate**

```powershell
npm run verify:hanzi-data
npm run typecheck
npm run test
npm run test:e2e
```

Expected: all checks pass; the writing E2E observes no request outside the local app origin.

- [ ] **Step 5: Document and commit**

README explains supported starter characters, local-data behavior, keyboard controls, and that stroke practice does not grade handwriting quality.

```powershell
git add tests/e2e/writing.spec.ts README.md .github package.json package-lock.json
git commit -m "test: cover Hanzi writing practice"
```

## Phase-3 Completion Gate

```powershell
git status --short
npm run verify:hanzi-data
npm run typecheck
npm run test
npm run test:e2e
```

Expected: clean worktree; all checks pass; writing works offline for starter characters.
