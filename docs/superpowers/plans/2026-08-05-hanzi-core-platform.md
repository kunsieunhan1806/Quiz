# Hanzi Core Platform Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Dockerized Hanzi platform with authentication, the approved visual system, private/public deck management, public discovery, and deck copying.

**Architecture:** Use an npm-workspaces monorepo with a Vue 3 SPA behind Nginx, a Fastify 5 API, Prisma 7 with the PostgreSQL driver adapter, and PostgreSQL 18. Keep HTTP contracts in `@hanzi/shared`, business rules in API services, and all authorization decisions on the server.

**Tech Stack:** Node.js 24 LTS, TypeScript 5.9, Vue 3, Vite, Vue Router 4, Pinia, Fastify 5, TypeBox, Prisma 7, PostgreSQL 18, Vitest, Vue Test Utils, Playwright, Docker Compose.

## Global Constraints

- Product name: `Hanzi`. Copy is Vietnamese and study content is Simplified Chinese.
- Palette: paper `#f5ead8`, surface `#ebddc5`, ink `#201e1d`, clay `#c67139`, olive `#7a8a5e`.
- Self-host Caprasimo and Figtree; do not load fonts or application assets from a runtime CDN.
- Use npm workspaces and commit `package-lock.json`.
- User decks remain private unless their owner explicitly selects `PUBLIC`.
- Never modify or commit `Hanzi App.dc.html`; use it only as a visual reference.
- Every task follows red-green-refactor, runs focused tests, then commits only its own files.
- This is phase 1 of 4. Phase 2 depends on it; phases 3 and 4 depend on phases 1 and 2.

## Locked File Structure

```text
apps/api/src/
  app.ts                 Fastify composition root
  server.ts              process startup/shutdown only
  config/env.ts          validated environment
  db/prisma.ts           Prisma client and adapter
  plugins/               cookie, auth, security, errors
  modules/auth/          auth routes/service/repository/contracts
  modules/decks/         deck/card routes/service/repository
  modules/users/         current-user route
apps/web/src/
  app/                   router, Pinia, app bootstrap
  assets/                self-hosted fonts and global CSS
  components/ui/         reusable visual primitives
  features/auth/         auth API/store/pages
  features/decks/        deck API/store/pages/components
  layouts/               public and authenticated layouts
  pages/                 landing and not-found pages
packages/shared/src/
  auth.ts                auth TypeBox schemas and TS types
  decks.ts               deck/card TypeBox schemas and TS types
  errors.ts              API error envelope
prisma/
  schema.prisma          relational model
  seed.ts                idempotent seed entrypoint
  seed/hsk1-starter.ts   30-card starter data
tests/e2e/               Playwright user journeys
docker/                  Nginx and container entrypoints
```

---

### Task 1: Workspace and Health Vertical Slice

**Files:**
- Create: `package.json`, `package-lock.json`, `tsconfig.base.json`, `.gitignore`, `.dockerignore`, `.env.example`
- Create: `apps/api/package.json`, `apps/api/tsconfig.json`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/api/src/config/env.ts`
- Create: `apps/api/test/health.test.ts`
- Create: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/src/main.ts`, `apps/web/src/App.vue`
- Create: `apps/web/src/App.test.ts`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/errors.ts`, `packages/shared/src/index.ts`

**Interfaces:**
- Produces: `buildApp(options?: { logger?: boolean }): Promise<FastifyInstance>`.
- Produces: `ApiErrorEnvelope = { error: { code: string; message: string; details: unknown; requestId: string } }`.
- Produces: `npm run test`, `npm run typecheck`, `npm run build`.

- [ ] **Step 1: Initialize workspaces and install phase-1 dependencies**

```powershell
npm init -y
npm init -w apps/api -y
npm init -w apps/web -y
npm init -w packages/shared -y
npm pkg set private=true --json
npm pkg set "workspaces[0]=packages/*" "workspaces[1]=apps/*"
npm pkg set "engines.node=24.x"
npm pkg set name=@hanzi/api -w apps/api
npm pkg set name=@hanzi/web -w apps/web
npm pkg set name=@hanzi/shared -w packages/shared
npm install -D typescript@5.9 vitest @types/node
npm install -w apps/api fastify@5 @sinclair/typebox
npm install -D -w apps/api tsx
npm install -w apps/web vue@3 vue-router@4 pinia
npm install -D -w apps/web vite @vitejs/plugin-vue @vue/test-utils jsdom vue-tsc
npm install -w packages/shared @sinclair/typebox
npm install -w apps/api @hanzi/shared@*
npm install -w apps/web @hanzi/shared@*
```

Expected: one root lockfile resolves all three workspaces.

- [ ] **Step 2: Write failing API and Vue smoke tests**

```ts
// apps/api/test/health.test.ts
import { describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'

describe('GET /api/health', () => {
  it('returns a stable payload and request id', async () => {
    const app = await buildApp({ logger: false })
    const response = await app.inject({ method: 'GET', url: '/api/health' })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: 'ok' })
    expect(response.headers['x-request-id']).toBeTruthy()
    await app.close()
  })
})
```

```ts
// apps/web/src/App.test.ts
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import App from './App.vue'

describe('App', () => {
  it('renders the Hanzi product name', () => {
    expect(mount(App).text()).toContain('Hanzi')
  })
})
```

- [ ] **Step 3: Run tests to verify the red state**

Run: `npm run test --workspaces --if-present`

Expected: FAIL because workspace scripts and app modules are missing.

- [ ] **Step 4: Add minimal configuration and implementations**

Use ESM in every package. Add `test`, `typecheck`, and `build` scripts to each workspace. Implement:

```ts
// apps/api/src/app.ts
import Fastify, { type FastifyInstance } from 'fastify'

export async function buildApp(
  options: { logger?: boolean } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? true,
    genReqId: () => crypto.randomUUID(),
  })
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id)
    return payload
  })
  app.get('/api/health', async () => ({ status: 'ok' as const }))
  return app
}
```

```vue
<!-- apps/web/src/App.vue -->
<template><main><h1>Hanzi</h1></main></template>
```

Root scripts:

```json
{
  "scripts": {
    "build": "npm run build --workspaces --if-present",
    "test": "npm run test --workspaces --if-present",
    "typecheck": "npm run typecheck --workspaces --if-present"
  }
}
```

Set `.gitignore` to ignore `node_modules/`, `dist/`, `coverage/`, `.env`, `.env.*` except `.env.example`, `.superpowers/`, Playwright artifacts, and generated Prisma build output. `.env.example` contains `DATABASE_URL`, `TEST_DATABASE_URL`, `JWT_ACCESS_SECRET`, `PORT=3000`, `WEB_PORT=8080`, and `NODE_ENV=development`; `env.ts` rejects a JWT secret shorter than 32 characters.

- [ ] **Step 5: Verify the vertical slice**

```powershell
npm run test
npm run typecheck
npm run build
```

Expected: both tests pass; TypeScript and Vite builds exit 0.

- [ ] **Step 6: Commit**

```powershell
git add package.json package-lock.json tsconfig.base.json .gitignore .dockerignore .env.example apps packages
git commit -m "chore: scaffold Hanzi workspaces"
```

---

### Task 2: Approved Design System, Router, and Layouts

**Files:**
- Create: `apps/web/src/assets/tokens.css`, `global.css`, `fonts.css`
- Create: `apps/web/src/components/ui/HButton.vue`, `HCard.vue`, `HInput.vue`, `HBadge.vue`, `HProgress.vue`
- Create: `apps/web/src/layouts/PublicLayout.vue`, `AppLayout.vue`
- Create: `apps/web/src/pages/LandingPage.vue`, `NotFoundPage.vue`
- Create: `apps/web/src/app/router.ts`, `pinia.ts`
- Modify: `apps/web/src/main.ts`, `apps/web/src/App.vue`
- Test: `apps/web/src/components/ui/ui.test.ts`, `apps/web/src/pages/LandingPage.test.ts`

**Interfaces:**
- Consumes: Vue app from Task 1.
- Produces named routes `landing`, `login`, `register`, `dashboard`, `explore`, `decks`, `deck-new`, `deck-detail`, `deck-edit`, `profile`.
- Produces UI primitives that forward native attributes and expose visible focus states.

- [ ] **Step 1: Add fonts and failing visual tests**

Run: `npm install -w apps/web @fontsource/caprasimo @fontsource/figtree`

```ts
// apps/web/src/components/ui/ui.test.ts
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import HButton from './HButton.vue'

describe('HButton', () => {
  it('blocks native clicks while disabled and emits after being enabled', async () => {
    const wrapper = mount(HButton, { props: { disabled: true }, slots: { default: 'Lưu' } })
    ;(wrapper.get('button').element as HTMLButtonElement).click()
    expect(wrapper.emitted('click')).toBeUndefined()
    await wrapper.setProps({ disabled: false })
    ;(wrapper.get('button').element as HTMLButtonElement).click()
    expect(wrapper.emitted('click')).toHaveLength(1)
  })
})
```

```ts
// apps/web/src/pages/LandingPage.test.ts
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import LandingPage from './LandingPage.vue'

describe('LandingPage', () => {
  it('states the learning promise and starter path', () => {
    const text = mount(LandingPage).text()
    expect(text).toContain('Học tiếng Trung')
    expect(text).toContain('HSK')
    expect(text).toContain('Bắt đầu miễn phí')
  })
})
```

- [ ] **Step 2: Verify failures**

Run: `npm run test -w apps/web -- ui.test.ts LandingPage.test.ts`

Expected: FAIL because components/pages are absent.

- [ ] **Step 3: Implement tokens and primitives**

```css
/* apps/web/src/assets/tokens.css */
:root {
  --hz-paper: #f5ead8;
  --hz-surface: #ebddc5;
  --hz-ink: #201e1d;
  --hz-clay: #c67139;
  --hz-clay-dark: #8c491a;
  --hz-olive: #7a8a5e;
  --hz-olive-dark: #56633f;
  --hz-radius-sm: 8px;
  --hz-radius-md: 16px;
  --hz-radius-lg: 28px;
  --hz-shadow-lg: 0 12px 32px rgb(46 43 37 / 22%);
}
```

Implement each primitive with `<script setup lang="ts">`, semantic HTML, forwarded attributes, and `:focus-visible`. `HButton` variants are `primary | secondary | ghost | danger` and sizes are `sm | md | lg`.

- [ ] **Step 4: Implement layouts, router, and landing page**

`PublicLayout` contains logo, `Lộ trình`, `Tính năng`, login, and register CTAs. `AppLayout` reserves authenticated navigation without faking a session. The landing page follows the approved hierarchy: hero, four feature cards, starter path, CTA, footer.

- [ ] **Step 5: Run component tests and typecheck**

```powershell
npm run test -w apps/web
npm run typecheck -w apps/web
```

Expected: PASS without Vue warnings about extraneous attributes or missing keys.

- [ ] **Step 6: Commit**

```powershell
git add apps/web package.json package-lock.json
git commit -m "feat: add Hanzi design system and layouts"
```

---

### Task 3: PostgreSQL Schema, Seed, and Docker Compose

**Files:**
- Create: `prisma.config.ts`, `prisma/schema.prisma`, `prisma/seed.ts`, `prisma/seed/hsk1-starter.ts`
- Create: `apps/api/src/db/prisma.ts`, `apps/api/test/database.ts`, `seed.integration.test.ts`
- Create: `Dockerfile.api`, `Dockerfile.web`, `compose.yaml`, `compose.test.yaml`
- Create: `docker/nginx.conf`, `docker/api-entrypoint.sh`
- Modify: `apps/api/src/app.ts`, `.env.example`, root/API package files

**Interfaces:**
- Produces `prisma: PrismaClient` using `PrismaPg`.
- Produces `seedDatabase(client: PrismaClient): Promise<void>`.
- Produces `User`, `RefreshSession`, `Deck`, `Card`, `DeckVisibility`, `HskLevel`.
- Produces services `web`, `api`, `db`, `migrate`, and test-only `db-test`.

- [ ] **Step 1: Install Prisma 7 and write the failing seed test**

```powershell
npm install -D prisma@7 tsx
npm install -w apps/api @prisma/client@7 @prisma/adapter-pg pg
npm install -D -w apps/api @types/pg
```

```ts
// apps/api/test/seed.integration.test.ts
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../src/db/prisma.js'
import { resetDatabase } from './database.js'
import { seedDatabase } from '../../../prisma/seed.js'

describe('seedDatabase', () => {
  beforeEach(() => resetDatabase(prisma))
  afterAll(() => prisma.$disconnect())

  it('creates one public 30-card starter deck and stays idempotent', async () => {
    await seedDatabase(prisma)
    await seedDatabase(prisma)
    const decks = await prisma.deck.findMany({
      where: { isOfficialSeed: true },
      include: { cards: true },
    })
    expect(decks).toHaveLength(1)
    expect(decks[0]).toMatchObject({
      title: 'HSK 1 — Khởi đầu',
      visibility: 'PUBLIC',
      hskLevel: 'HSK1',
    })
    expect(decks[0].cards).toHaveLength(30)
    expect(decks[0].cards.every((card) =>
      card.exampleZh && card.examplePinyin && card.exampleVi,
    )).toBe(true)
  })
})
```

- [ ] **Step 2: Start test PostgreSQL and verify failure**

```powershell
docker compose -f compose.test.yaml up -d db-test
npm run test:integration -w apps/api -- seed.integration.test.ts
```

Expected: FAIL because schema/client/seed do not exist.

- [ ] **Step 3: Implement Prisma 7 config and schema**

Use the `prisma-client` generator with output `../apps/api/src/generated/prisma`.

```prisma
enum DeckVisibility { PRIVATE PUBLIC }
enum HskLevel { HSK1 HSK2 HSK3 HSK4 HSK5 HSK6 }

model User {
  id              String           @id @default(uuid()) @db.Uuid
  email           String           @unique
  passwordHash    String
  displayName     String
  timezone        String           @default("Asia/Bangkok")
  currentStreak   Int              @default(0)
  lastStudyDate   DateTime?
  refreshSessions RefreshSession[]
  decks           Deck[]
  createdAt       DateTime         @default(now())
  updatedAt       DateTime         @updatedAt
}

model RefreshSession {
  id        String    @id @default(uuid()) @db.Uuid
  userId    String    @db.Uuid
  tokenHash String    @unique
  expiresAt DateTime
  revokedAt DateTime?
  user      User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  createdAt DateTime  @default(now())
}

model Deck {
  id             String         @id @default(uuid()) @db.Uuid
  ownerId        String         @db.Uuid
  title          String
  description    String         @default("")
  visibility     DeckVisibility @default(PRIVATE)
  hskLevel       HskLevel?
  tags           String[]       @default([])
  sourceDeckId   String?        @db.Uuid
  isOfficialSeed Boolean        @default(false)
  owner          User           @relation(fields: [ownerId], references: [id], onDelete: Cascade)
  sourceDeck     Deck?          @relation("DeckCopies", fields: [sourceDeckId], references: [id], onDelete: SetNull)
  copies         Deck[]         @relation("DeckCopies")
  cards          Card[]
  createdAt      DateTime       @default(now())
  updatedAt      DateTime       @updatedAt
  @@index([ownerId])
  @@index([visibility, hskLevel])
}

model Card {
  id             String   @id @default(uuid()) @db.Uuid
  deckId         String   @db.Uuid
  hanzi          String
  pinyin         String
  meaningVi      String
  exampleZh      String?
  examplePinyin  String?
  exampleVi      String?
  position       Int
  deck           Deck     @relation(fields: [deckId], references: [id], onDelete: Cascade)
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  @@unique([deckId, position])
  @@index([deckId])
}
```

- [ ] **Step 4: Add exact seed vocabulary and idempotency**

Create 30 entries in this order: `你好, 谢谢, 再见, 请, 对不起, 没关系, 我, 你, 他, 她, 是, 不, 有, 没有, 人, 中国, 越南, 学生, 老师, 学习, 汉语, 名字, 什么, 谁, 哪儿, 多少, 今天, 明天, 喜欢, 朋友`.

Every entry has tone-marked pinyin, Vietnamese meaning, and one original beginner sentence with Chinese, pinyin, and Vietnamese translation. Throw if the array is not exactly 30 unique hanzi values or any example field is empty. Upsert system owner `seed@hanzi.local` and deck UUID `00000000-0000-4000-8000-000000000001`; replace only that official deck's cards in one transaction.

- [ ] **Step 5: Implement Docker and database-aware health**

Use `node:24-bookworm-slim` for API build/runtime, `node:24-bookworm-slim` plus `nginxinc/nginx-unprivileged:stable-alpine` for web, and `postgres:18-alpine`. API and migrate run as the image's `node` user; Nginx listens on unprivileged port 8080. The `migrate` service runs:

```sh
npx prisma migrate deploy
npx tsx prisma/seed.ts
```

`api` depends on `db: service_healthy` and `migrate: service_completed_successfully`. Nginx proxies `/api/` to `http://api:3000/api/` and exposes `/healthz`. Update API health to run `SELECT 1` and return `{ status: 'ok', database: 'ok' }`.

- [ ] **Step 6: Migrate and verify from a clean volume**

```powershell
npx prisma migrate dev --name init_core
npm run test:integration -w apps/api -- seed.integration.test.ts
docker compose down -v
docker compose up --build -d
docker compose ps
curl.exe -f http://localhost:8080/healthz
curl.exe -f http://localhost:8080/api/health
```

Expected: test passes; `web`, `api`, `db` are healthy; `migrate` exited 0; both curl calls return 200.

- [ ] **Step 7: Commit**

```powershell
git add prisma prisma.config.ts apps/api compose.yaml compose.test.yaml Dockerfile.api Dockerfile.web docker .env.example package.json package-lock.json
git commit -m "feat: add PostgreSQL schema seed and Docker stack"
```

---

### Task 4: Authentication API and Session Security

**Files:**
- Create: `packages/shared/src/auth.ts`
- Create: `apps/api/src/plugins/security.ts`, `errors.ts`, `auth.ts`
- Create: `apps/api/src/modules/auth/auth.repository.ts`, `auth.service.ts`, `auth.routes.ts`
- Create: `apps/api/src/modules/users/user.routes.ts`
- Modify: `apps/api/src/app.ts`, `apps/api/src/config/env.ts`, `packages/shared/src/index.ts`
- Test: `apps/api/test/auth.integration.test.ts`, `authorization.test.ts`

**Interfaces:**
- Produces `POST /api/v1/auth/register|login|refresh|logout`, `GET /api/v1/users/me`, and `PATCH /api/v1/users/me`.
- Produces `request.user: { id: string; email: string }` after `authenticate`.
- Access JWT lifetime: 15 minutes. Rotated refresh session: 30 days.

- [ ] **Step 1: Install plugins and write failing auth cases**

```powershell
npm install -w apps/api @fastify/cookie @fastify/cors @fastify/helmet @fastify/jwt @fastify/rate-limit argon2
```

Write integration cases for lowercase email registration, duplicate email 409, wrong password 401, `Set-Cookie` with `HttpOnly` and `SameSite=Lax`, authorized `/users/me`, valid display-name/timezone update, invalid IANA timezone 400, refresh rotation invalidating the old cookie, logout revocation, and five failed logins followed by 429.

- [ ] **Step 2: Verify failures**

Run: `npm run test:integration -w apps/api -- auth.integration.test.ts authorization.test.ts`

Expected: FAIL with missing routes/plugins.

- [ ] **Step 3: Define schemas and error codes**

Use TypeBox for `RegisterInput`, `LoginInput`, `AuthUser`, `AuthResponse`. Password: 8–72 characters; display name: 2–50; email: maximum 254 and lowercase. Codes: `VALIDATION_FAILED`, `EMAIL_TAKEN`, `INVALID_CREDENTIALS`, `AUTH_REQUIRED`, `REFRESH_REUSED`, `RATE_LIMITED`.

- [ ] **Step 4: Implement auth and rotation**

Hash with Argon2id. Generate refresh tokens using `randomBytes(32).toString('base64url')` and store only `sha256(token)`. Rotate in one transaction. Cookie: `hanzi_refresh`, path `/api/v1/auth`, 30 days, `httpOnly: true`, `sameSite: 'lax'`, secure only in production.

```ts
type AuthResponse = {
  accessToken: string
  user: {
    id: string
    email: string
    displayName: string
    timezone: string
  }
}
```

- [ ] **Step 5: Register routes and safe error mapping**

Map validation 400, conflict 409, auth 401, rate limit 429, and unexpected errors 500. Redact `authorization`, `cookie`, `password`, and `token` in logs. Never send stack or database details.

`PATCH /users/me` accepts `{ displayName?: string; timezone?: string }`, validates timezone with `Intl.DateTimeFormat(undefined, { timeZone })`, and returns the same public user shape as auth responses.

- [ ] **Step 6: Verify**

```powershell
npm run test:integration -w apps/api -- auth.integration.test.ts authorization.test.ts
npm run test -w apps/api
npm run typecheck -w apps/api
```

Expected: PASS; one active refresh session remains after rotation.

- [ ] **Step 7: Commit**

```powershell
git add apps/api packages/shared package.json package-lock.json
git commit -m "feat: add secure email authentication"
```

---

### Task 5: Authentication UI and Guards

**Files:**
- Create: `apps/web/src/features/auth/auth.api.ts`, `auth.store.ts`, `auth.types.ts`
- Create: `LoginPage.vue`, `RegisterPage.vue`
- Test: `auth.store.test.ts`, `AuthPages.test.ts`
- Modify: `apps/web/src/app/router.ts`, `apps/web/src/layouts/AppLayout.vue`

**Interfaces:**
- Consumes Task 4 auth endpoints.
- Produces `useAuthStore()` with `user`, `accessToken`, `isAuthenticated`, `login`, `register`, `refresh`, `logout`.
- API wrapper retries a 401 once after refresh; access tokens never persist.

- [ ] **Step 1: Write failing tests**

Test in-memory token storage, bootstrap refresh, Vietnamese login error, and unauthenticated redirect to `/login?redirect=/app`.

- [ ] **Step 2: Verify failures**

Run: `npm run test -w apps/web -- auth.store.test.ts AuthPages.test.ts`

Expected: FAIL because auth files are absent.

- [ ] **Step 3: Implement API/store**

Use `fetch` with `credentials: 'include'`. Keep access token in a Pinia ref. Implement `authorizedFetch` with one boolean retry guard.

- [ ] **Step 4: Implement accessible forms**

Use native labels and autocomplete values `email`, `current-password`, `new-password`. Render field errors for 400, conflict for 409, credentials for 401, and retry copy for network/500. Accept only same-origin relative redirect values.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- auth
npm run typecheck -w apps/web
```

Expected: PASS and no token in localStorage/sessionStorage.

- [ ] **Step 6: Commit**

```powershell
git add apps/web
git commit -m "feat: add authentication screens and guards"
```

---

### Task 6: Deck/Card API and Privacy Enforcement

**Files:**
- Create: `packages/shared/src/decks.ts`
- Create: `apps/api/src/modules/decks/deck.repository.ts`, `deck.service.ts`, `deck.routes.ts`
- Modify: `apps/api/src/app.ts`, `packages/shared/src/index.ts`
- Test: `apps/api/test/decks.integration.test.ts`, `deck-permissions.integration.test.ts`

**Interfaces:**
- Produces CRUD under `/api/v1/decks` and `/api/v1/decks/:id/cards`.
- Produces `GET /api/v1/explore/decks` and `POST /api/v1/decks/:id/copy`.
- Produces `DeckDetail` with owner summary, ordered cards, `canEdit`, `canCopy`.

- [ ] **Step 1: Write failing permission-first tests**

Cover owner access, non-owner private read 404, guessed private write 403, public read/no edit, publish requiring two valid cards, stable unique positions, transactional copy, `sourceDeckId`, and source deletion setting copy source to null.

- [ ] **Step 2: Verify failure**

Run: `npm run test:integration -w apps/api -- decks.integration.test.ts deck-permissions.integration.test.ts`

Expected: FAIL with route not found.

- [ ] **Step 3: Define exact validation**

Deck title 1–120, description 0–1000, up to 10 tags of 1–30. Card: hanzi 1–30, pinyin 1–100, meaning 1–200, examples 0–300. Maximum 500 cards. Trim; lowercase/deduplicate tags.

- [ ] **Step 4: Implement services**

Repository performs data access only. Service methods: `getDeckForViewer`, `createDeck`, `updateDeck`, `deleteDeck`, `replaceCards`, `copyDeck`, `searchPublicDecks`. Return 404 for private reads by non-owners.

- [ ] **Step 5: Implement search/copy**

Search public title/description case-insensitively plus exact tag and optional HSK level. Pagination: page 1-based, pageSize 20 default/50 max. Copy inside a Prisma transaction, private by default, title `source.title + ' — Bản sao'`.

- [ ] **Step 6: Verify**

```powershell
npm run test:integration -w apps/api -- decks.integration.test.ts deck-permissions.integration.test.ts
npm run typecheck
```

Expected: all permission assertions pass exactly.

- [ ] **Step 7: Commit**

```powershell
git add apps/api packages/shared
git commit -m "feat: add private and public deck APIs"
```

---

### Task 7: Deck Library, Editor, Explore, and Copy UI

**Files:**
- Create: `apps/web/src/features/decks/decks.api.ts`, `decks.store.ts`
- Create: `DeckListPage.vue`, `DeckDetailPage.vue`, `DeckEditorPage.vue`, `ExplorePage.vue`
- Create: `components/CardEditorRow.vue`, `DeckCard.vue`, `DeckFilters.vue`
- Test: `DeckEditorPage.test.ts`, `ExplorePage.test.ts`
- Modify: router and `AppLayout.vue`

**Interfaces:**
- Consumes Task 6 contracts.
- Produces draft key `hanzi:draft:<userId>:<deckId-or-new>`.
- Produces routes `/decks`, `/decks/new`, `/decks/:id`, `/decks/:id/edit`, `/explore`.

- [ ] **Step 1: Write failing tests**

Cover add/remove/reorder rows, publish disabled below two valid cards, draft restore, successful-save draft deletion, failed-save draft retention, privacy badges, Explore filters, and copy navigation.

- [ ] **Step 2: Verify failure**

Run: `npm run test -w apps/web -- DeckEditorPage.test.ts ExplorePage.test.ts`

Expected: FAIL with missing components.

- [ ] **Step 3: Implement store/editor**

Use stable client row IDs. Save validated draft after 500 ms debounce. Provide up/down buttons as keyboard alternative to drag. Warn before navigation only when form differs from last server state.

- [ ] **Step 4: Implement library/detail/explore**

Use approved tokens. Detail shows hanzi, pinyin, meaning, examples, and reserves the speaker-control location for phase 2. Owners see edit/delete; other users see copy for public decks. Every empty state has one clear action.

- [ ] **Step 5: Verify**

```powershell
npm run test -w apps/web -- DeckEditorPage.test.ts ExplorePage.test.ts
npm run typecheck -w apps/web
npm run build -w apps/web
```

Expected: PASS and Vite emits assets.

- [ ] **Step 6: Commit**

```powershell
git add apps/web
git commit -m "feat: add deck library editor and discovery"
```

---

### Task 8: Core E2E, CI, and Documentation

**Files:**
- Create: `playwright.config.ts`, `tests/e2e/auth-decks.spec.ts`
- Create: `.github/workflows/ci.yml`, `README.md`
- Modify: root `package.json`, `compose.test.yaml`

**Interfaces:**
- Consumes the phase-1 stack.
- Produces `npm run test:e2e` and clean-start instructions.

- [ ] **Step 1: Install Playwright and write the failing journey**

Run: `npm install -D @playwright/test`

E2E: register Alice; create a two-card private deck; confirm absent from Explore; publish; register Bob in another browser context; find/copy; verify Bob edits the copy but cannot edit Alice's original.

- [ ] **Step 2: Verify failure**

Run: `npm run test:e2e`

Expected: FAIL before lifecycle configuration exists.

- [ ] **Step 3: Add deterministic lifecycle**

Run Chromium against `http://127.0.0.1:8080`. Use a dedicated Compose project/volume and reset only the E2E database before the suite.

- [ ] **Step 4: Add CI gates**

Order: `npm ci`, typecheck, unit/component, test PostgreSQL, integration, Compose build, E2E, always-run `docker compose down -v` cleanup.

- [ ] **Step 5: Document and verify clean start**

README covers prerequisites, env setup, startup URLs, health, tests, migration/seed, volume reset, and non-official HSK disclaimer.

```powershell
npm run typecheck
npm run test
docker compose down -v
docker compose up --build -d
npm run test:e2e
docker compose ps
```

Expected: all pass; runtime services are healthy.

- [ ] **Step 6: Commit**

```powershell
git add playwright.config.ts tests .github README.md package.json package-lock.json compose.test.yaml
git commit -m "test: cover core Hanzi user journeys"
```

## Phase-1 Completion Gate

```powershell
git status --short
npm run typecheck
npm run test
npm run test:e2e
docker compose ps
```

Expected: clean worktree; all checks pass; `web`, `api`, `db` healthy; official deck has exactly 30 cards.
