# Hanzi

Hanzi is a vocabulary study platform with registration, private and public decks, copying, an official 30-card starter deck, flashcards, quizzes, HSK practice exams, spaced review, and learning dashboards.

> The HSK labels and starter content in this repository are learning aids. This project is not affiliated with, endorsed by, or an official source of Chinese proficiency testing materials.

## Prerequisites

- Node.js 24.x and the bundled npm version
- Docker Desktop or Docker Engine with Docker Compose v2
- Git

Use the committed `package-lock.json`; install host dependencies with `npm ci`.

## Environment

Create a development-only environment file before running host-side tooling:

```powershell
Copy-Item .env.example .env
```

On macOS or Linux, use `cp .env.example .env`. The checked-in JWT value is deliberately rejected and Compose will refuse to start until it is replaced. Generate a secret with either Node.js or OpenSSL:

```powershell
node -e "console.log(require('node:crypto').randomBytes(64).toString('base64url'))"
openssl rand -base64 64
```

Paste one generated value after `JWT_ACCESS_SECRET=` in `.env`. Never reuse it across environments and never commit `.env`.

Development and test data are deliberately separate:

- `compose.yaml` owns the local development database `hanzi` in `postgres_data`.
- `db-test` in `compose.test.yaml` exposes `hanzi_test` only on `127.0.0.1:5433` for integration tests.
- `npm run test:e2e` owns `hanzi_e2e_test` in the dedicated `hanzi-e2e` Compose project. It resets only that project's volume before the suite and removes it afterward.

## Clean Docker start

From the repository root:

```powershell
npm ci
docker compose down -v
docker compose up --build -d
docker compose ps
```

`docker compose down -v` permanently deletes only this project's local development volume. Omit it when you want to preserve existing local data.

Open the app at <http://127.0.0.1:8080>. The development web port binds explicitly to loopback; API and PostgreSQL have no host port. Check the proxied API at <http://127.0.0.1:8080/api/health> and the web health endpoint at <http://127.0.0.1:8080/healthz>. `docker compose ps` should report `web`, `api`, and `db` as healthy; `migrate` should have exited successfully.

The Compose startup runs `prisma migrate deploy` and the idempotent seed automatically. To rerun them explicitly:

```powershell
docker compose run --rm migrate npx prisma migrate deploy
docker compose run --rm migrate npx tsx prisma/seed.ts
```

## Local checks

The application runtime is containerized; Node.js on the host runs the development checks and database tooling:

```powershell
npm run typecheck
npm test
npm run build
```

For integration tests, start only the test-designated database and migrate it before the suite:

```powershell
docker compose --project-name hanzi-integration --file compose.test.yaml up -d --wait db-test
$env:TEST_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5433/hanzi_test'
$env:DATABASE_URL = $env:TEST_DATABASE_URL
npx prisma migrate deploy
npx tsx prisma/seed.ts
$env:DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:65432/hanzi_application'
npm run test:integration
docker compose --project-name hanzi-integration --file compose.test.yaml down -v
```

The deliberately unused `DATABASE_URL` proves that integration tests cannot truncate the development database. The test URL must keep a test-designated database name.

Install Chromium once, then run the isolated browser journey:

```powershell
npx playwright install chromium
npm run test:e2e
```

The journeys are serialized, use isolated fixture accounts and content, start the full E2E stack on `127.0.0.1:8080`, and tear down its containers and volume. If the expected `hanzi-app` development web container owns that port, the runner temporarily stops only its exact container ID and restores that same container healthy afterward. A different Docker container or non-Docker owner is left untouched and makes the run fail fast. If a run is interrupted, cleanup is safe and explicit:

```powershell
docker compose --project-name hanzi-e2e --file compose.test.yaml down -v --remove-orphans
```

Deterministic study time is available only inside this isolated E2E stack through a request-scoped test facility. It is not a production route or user-facing setting; its environment gate remains private to the test configuration.

## HSK 1 course content

The complete HSK 1 course contains 15 lessons and 3 checkpoints. Course content is read-only, versioned repository data in `content/courses`; validate it before a production build with `npm run validate:course-content`. Validation records source and runtime SHA-256 hashes, checks the 150-word official vocabulary scope plus the documented 10 out-of-level teaching items, and classifies reserved mock tracks separately from the 121 lesson tracks and 1 introduction track. The API loads only the sanitized bundled runtime content, while the browser serves the 122 bundled MP3 files from `/course-media`.

The course UI and content APIs require authentication. Once authenticated, every lesson remains directly open from its real roadmap link without completing prerequisites. Static media URLs are served without authentication from the same origin. Lesson and checkpoint progress is saved per account: a learner can resume the current lesson step after signing out and back in, while another account does not inherit that progress. A temporary offline save queues only after an authenticated lesson has loaded, then flushes after reconnecting; offline first load is not supported. The course and checkpoints are learning aids, not official HSK certification or testing materials, and this project is not affiliated with or endorsed by an official HSK testing body.

## Study controls and speech fallback

Flashcard and due-review pages support these shortcuts:

- <kbd>Space</kbd> flips the current card.
- <kbd>R</kbd> plays Chinese pronunciation when browser speech synthesis is available.
- <kbd>1</kbd>–<kbd>4</kbd> select Quên, Khó, Tốt, or Dễ only after the answer is revealed and while no save is pending.

Shortcuts are intentionally ignored while typing or activating an input, textarea, select, button, link, or editable region. They are also ignored for key repeats, text composition, already-handled events, and Alt/Ctrl/Meta combinations, so ordinary browser and assistive-technology controls keep their meaning.

Browser speech is progressive enhancement. When speech synthesis or a Chinese voice is unavailable, Hanzi shows a Vietnamese fallback message and keeps the card text, reveal controls, ratings, and attempt recording fully usable; it does not send card text to an external speech service.

## Hanzi writing practice

Writing practice is supported for the 45 unique characters in the official starter deck: 你, 好, 谢, 再, 见, 请, 对, 不, 起, 没, 关, 系, 我, 他, 她, 是, 有, 人, 中, 国, 越, 南, 学, 生, 老, 师, 习, 汉, 语, 名, 字, 什, 么, 谁, 哪, 儿, 多, 少, 今, 天, 明, 喜, 欢, 朋, and 友. Their stroke and median data is served by this application's own origin from `/hanzi-data/<character>.json`; writing practice does not fetch character data from a third-party service.

While the writing page is active, press <kbd>H</kbd> for a stroke hint, <kbd>R</kbd> to restart the current character, or <kbd>Enter</kbd> to continue after the current result has been saved. If local stroke data is missing, the page shows an explicit retry/skip state; skipping records an incomplete, zero-stroke result and does not increase the completed-character count. A deck with no CJK characters shows a separate empty state and does not start a writing session.

The writer checks stroke order and direction. It is a practice aid, not an assessment of visual or calligraphic quality. Local character assets remove third-party network dependence, but disconnected first-load use is not supported: the application and its local web origin must already be reachable.

## HSK practice exams

Practice exams are currently available only for HSK 1 and use the official 30-card starter deck. You can choose either 10 questions in 10 minutes (5 listening and 5 reading) or 20 questions in 20 minutes (10 listening and 10 reading). HSK 2–6 are shown only as unavailable future levels. These are learning exercises, not official HSK examinations, and the project is not affiliated with or endorsed by an official testing body.

Starting a new exam requires browser speech-synthesis support. Hanzi uses the browser-provided speech API and makes no external TTS request of its own, but the available Chinese voices, their implementation, and their quality depend on the browser and operating system and are not guaranteed. Each listening question can be played at most twice. A play is counted by the server before speech starts; if the device speech engine then fails, that play is not refunded. An already-started exam can still be resumed without speech support so that its visible choices and reading section remain usable and the exam can be submitted.

Answer choices are saved without revealing correctness. Correct option markers, listening text, explanations, and per-question correctness are withheld from start, resume, and answer responses until the exam is finalized. Results report the percentage correct for the full exam, listening section, and reading section, followed by the selected answer, correct answer, and explanation for every question.

If an answer request loses connectivity after the exam is already loaded, the latest selection for each question is kept in a versioned queue scoped to that account and attempt. Reopening the same attempt on the same browser restores that queue and reconnecting flushes its latest revisions in order. This does not provide an offline first load: the application, account session, and exam response must already be reachable. A normal manual submission waits for queued answers to synchronize. Expiry remains server-authoritative; when time runs out the exam locks and is finalized even if a local answer cannot be synchronized, and the result identifies how many device-side answers were not included in the server score.

## Architecture and ports

| Component | Development address | Test address | Purpose |
| --- | --- | --- | --- |
| nginx/Vue web | `127.0.0.1:8080` | `127.0.0.1:8080` during E2E | SPA, `/healthz`, and `/api` reverse proxy |
| Fastify API | internal `api:3000` | internal `api:3000` | authentication, health, and deck APIs |
| PostgreSQL | internal `db:5432` | integration `127.0.0.1:5433`; E2E internal only | persistent application data |
| migrate job | one-shot container | one-shot E2E container | schema migrations and 30-card starter seed |

The browser talks only to nginx. nginx proxies `/api/*` to Fastify, and Fastify is the only long-running service that connects to PostgreSQL.

## Troubleshooting

- Port 8080 already in use: stop the other local stack before `npm run test:e2e`; Playwright intentionally refuses to reuse an existing server.
- A service is unhealthy: run `docker compose logs db migrate api web`, fix the first failing dependency, then repeat the clean start.
- Integration database is stale: run the `hanzi-integration` `down -v` command above, then recreate and migrate it. Do not reset the development project for a test failure.
- Chromium is missing: run `npx playwright install chromium` locally, or `npx playwright install --with-deps chromium` on Linux CI.
- Node engine warnings: confirm `node --version` reports 24.x, remove `node_modules`, and rerun `npm ci`.
- Seed verification: after a clean start, Explore should show the official `HSK 1 — Khởi đầu` deck with exactly 30 cards.
