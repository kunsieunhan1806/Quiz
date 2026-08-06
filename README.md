# Hanzi

Hanzi is a phase-one vocabulary deck platform with registration, private and public decks, copying, and an official 30-card starter deck.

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

The journey is serialized, uses unique users and deck titles, starts the full E2E stack on `127.0.0.1:8080`, and tears down its containers and volume. If a run is interrupted, cleanup is safe and explicit:

```powershell
docker compose --project-name hanzi-e2e --file compose.test.yaml down -v --remove-orphans
```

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
