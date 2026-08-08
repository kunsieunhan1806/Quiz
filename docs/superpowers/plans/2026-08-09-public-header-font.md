# Auth-Aware Public Header and Vietnamese Font Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the public header reflect the authenticated learner and replace mixed Vietnamese heading glyphs with a consistent Be Vietnam Pro type system.

**Architecture:** Keep session restoration in the existing router/auth-store boundary and make `PublicLayout` a reactive consumer of that store. Bundle one Vietnamese-capable font family locally through Fontsource and point both existing typography tokens at it, leaving the dedicated Hanzi fallback stack unchanged.

**Tech Stack:** Vue 3, Pinia 4, Vue Router 4, Vitest, Vue Test Utils, Fontsource 5.3, Vite 8, Docker Compose

## Global Constraints

- Authenticated public navigation is exactly the learner display name plus a `Vào học` link to the existing `dashboard` route.
- Guest public navigation remains exactly `Đăng nhập` plus `Bắt đầu học`.
- `PublicLayout` must not issue an additional refresh request; router bootstrap remains the session-restoration owner.
- Use `Be Vietnam Pro` weights 400, 600, and 700 for application typography.
- Preserve the dedicated Chinese-character fallback stack in `StudyCard.vue`.
- Preserve existing layout, colors, spacing, routes, and the running development database volume.
- Every production change requires a semantic RED before implementation.

---

## File Structure

- `apps/web/src/layouts/PublicLayout.vue`: renders mutually exclusive guest/authenticated header actions from `useAuthStore()`.
- `apps/web/src/layouts/PublicLayout.test.ts`: owns guest/authenticated header behavior and route assertions.
- `apps/web/src/assets/fonts.css`: imports local Be Vietnam Pro weights and defines both typography tokens.
- `apps/web/src/assets/fonts.test.ts`: locks the font imports, tokens, and package dependency while rejecting legacy families.
- `apps/web/src/pages/LandingPage.vue`: gives landing headings the approved 700 weight instead of the current Caprasimo-specific 400.
- `apps/web/package.json` and `package-lock.json`: replace Caprasimo/Figtree packages with `@fontsource/be-vietnam-pro@^5.3.0`.

### Task 1: Reactive authenticated public header

**Files:**
- Create: `apps/web/src/layouts/PublicLayout.test.ts`
- Modify: `apps/web/src/layouts/PublicLayout.vue`

**Interfaces:**
- Consumes: `useAuthStore(): { user: AuthUser | null; isAuthenticated: boolean }` and the existing named routes `landing`, `login`, `register`, and `dashboard`.
- Produces: `[data-testid="public-user"]` text for the authenticated display name and `[data-testid="public-dashboard"]` for the dashboard action.

- [ ] **Step 1: Write the failing authenticated-header test and the guest control**

```ts
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, expect, it } from 'vitest'
import { useAuthStore } from '../features/auth/auth.store'
import PublicLayout from './PublicLayout.vue'

function harness() {
  const pinia = createPinia()
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/', name: 'landing', component: { template: '<div />' } },
    { path: '/login', name: 'login', component: { template: '<div />' } },
    { path: '/register', name: 'register', component: { template: '<div />' } },
    { path: '/app', name: 'dashboard', component: { template: '<div />' } },
  ] })
  return { pinia, router }
}

describe('PublicLayout header actions', () => {
  it('shows only guest actions without an authenticated session', async () => {
    const { pinia, router } = harness()
    await router.push('/')
    const wrapper = mount(PublicLayout, { global: { plugins: [pinia, router] } })

    expect(wrapper.text()).toContain('Đăng nhập')
    expect(wrapper.text()).toContain('Bắt đầu học')
    expect(wrapper.find('[data-testid="public-user"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="public-dashboard"]').exists()).toBe(false)
  })

  it('replaces guest actions with the learner name and dashboard link', async () => {
    const { pinia, router } = harness()
    await router.push('/')
    const auth = useAuthStore(pinia)
    auth.accessToken = 'header-token'
    auth.user = { id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }
    const wrapper = mount(PublicLayout, { global: { plugins: [pinia, router] } })

    expect(wrapper.get('[data-testid="public-user"]').text()).toBe('Mai')
    expect(wrapper.get('[data-testid="public-dashboard"]').attributes('href')).toBe('/app')
    expect(wrapper.text()).toContain('Vào học')
    expect(wrapper.text()).not.toContain('Đăng nhập')
    expect(wrapper.text()).not.toContain('Bắt đầu học')
  })

  it('reacts when an authenticated session starts and ends after mount', async () => {
    const { pinia, router } = harness()
    await router.push('/')
    const auth = useAuthStore(pinia)
    const wrapper = mount(PublicLayout, { global: { plugins: [pinia, router] } })

    auth.accessToken = 'reactive-header-token'
    auth.user = { id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d', email: 'mai@example.com', displayName: 'Mai', timezone: 'Asia/Bangkok' }
    await nextTick()
    expect(wrapper.get('[data-testid="public-user"]').text()).toBe('Mai')
    expect(wrapper.text()).not.toContain('Đăng nhập')

    auth.accessToken = null
    auth.user = null
    await nextTick()
    expect(wrapper.text()).toContain('Đăng nhập')
    expect(wrapper.find('[data-testid="public-user"]').exists()).toBe(false)
  })
})
```

- [ ] **Step 2: Run the focused test and verify semantic RED**

Run:

```powershell
npm test -w @hanzi/web -- PublicLayout.test.ts
```

Expected: the guest control passes and both authenticated-state tests fail because `PublicLayout` has no `public-user` element and still renders guest actions.

- [ ] **Step 3: Implement the minimal reactive header**

Add the store in `PublicLayout.vue`:

```ts
import { useAuthStore } from '../features/auth/auth.store'

const auth = useAuthStore()
```

Replace only `.header-actions` with:

```vue
<div class="header-actions">
  <template v-if="auth.isAuthenticated">
    <span data-testid="public-user" class="public-user">{{ auth.user?.displayName }}</span>
    <RouterLink data-testid="public-dashboard" class="register-link" :to="{ name: 'dashboard' }">Vào học</RouterLink>
  </template>
  <template v-else>
    <RouterLink class="login-link" :to="{ name: 'login' }">Đăng nhập</RouterLink>
    <RouterLink class="register-link" :to="{ name: 'register' }">Bắt đầu học</RouterLink>
  </template>
</div>
```

Extend the existing scoped rule so `.public-user` uses the heading token and remains compact at the current mobile breakpoint:

```css
.login-link, .public-user { color: var(--hz-clay-dark); font-family: var(--hz-font-heading); }
.public-user { max-width: 12rem; overflow: hidden; font-size: .9rem; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
```

- [ ] **Step 4: Run focused and adjacent navigation tests**

Run:

```powershell
npm test -w @hanzi/web -- PublicLayout.test.ts AppLayout.test.ts router.test.ts
```

Expected: all tests pass; no additional auth refresh is observed or introduced.

- [ ] **Step 5: Commit the header fix**

```powershell
git add apps/web/src/layouts/PublicLayout.vue apps/web/src/layouts/PublicLayout.test.ts
git commit -m "fix: reflect login in public navigation"
```

### Task 2: Unified Vietnamese-safe typography

**Files:**
- Create: `apps/web/src/assets/fonts.test.ts`
- Modify: `apps/web/src/assets/fonts.css`
- Modify: `apps/web/src/pages/LandingPage.vue`
- Modify: `apps/web/package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Consumes: the existing CSS custom properties `--hz-font-heading` and `--hz-font-body` used throughout the application.
- Produces: both properties resolving to `'Be Vietnam Pro', system-ui, sans-serif`, with local weights 400, 600, and 700.

- [ ] **Step 1: Write the failing typography contract test**

```ts
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

describe('application typography', () => {
  it('uses only bundled Be Vietnam Pro application fonts', async () => {
    const css = await readFile(new URL('./fonts.css', import.meta.url), 'utf8')
    const packageJson = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {
      dependencies: Record<string, string>
    }

    expect(css).toContain("@fontsource/be-vietnam-pro/400.css")
    expect(css).toContain("@fontsource/be-vietnam-pro/600.css")
    expect(css).toContain("@fontsource/be-vietnam-pro/700.css")
    expect(css).toContain("--hz-font-heading: 'Be Vietnam Pro', system-ui, sans-serif")
    expect(css).toContain("--hz-font-body: 'Be Vietnam Pro', system-ui, sans-serif")
    expect(css).not.toMatch(/caprasimo|figtree/i)
    expect(packageJson.dependencies['@fontsource/be-vietnam-pro']).toBe('^5.3.0')
    expect(packageJson.dependencies).not.toHaveProperty('@fontsource/caprasimo')
    expect(packageJson.dependencies).not.toHaveProperty('@fontsource/figtree')
  })
})
```

- [ ] **Step 2: Run the typography test and verify semantic RED**

Run:

```powershell
npm test -w @hanzi/web -- fonts.test.ts
```

Expected: FAIL because legacy Caprasimo/Figtree imports and dependencies remain and Be Vietnam Pro is absent.

- [ ] **Step 3: Replace the font packages through npm**

Run:

```powershell
npm uninstall @fontsource/caprasimo @fontsource/figtree -w @hanzi/web
npm install @fontsource/be-vietnam-pro@^5.3.0 -w @hanzi/web
```

Expected: `apps/web/package.json` and root `package-lock.json` remove both legacy packages and lock Be Vietnam Pro 5.3.x.

- [ ] **Step 4: Replace imports and typography tokens**

Set `apps/web/src/assets/fonts.css` to:

```css
@import '@fontsource/be-vietnam-pro/400.css';
@import '@fontsource/be-vietnam-pro/600.css';
@import '@fontsource/be-vietnam-pro/700.css';

:root {
  --hz-font-heading: 'Be Vietnam Pro', system-ui, sans-serif;
  --hz-font-body: 'Be Vietnam Pro', system-ui, sans-serif;
}
```

In `LandingPage.vue`, change the existing heading rule to:

```css
h1, h2 { font-family: var(--hz-font-heading); font-weight: 700; }
```

- [ ] **Step 5: Run the typography and landing tests**

Run:

```powershell
npm test -w @hanzi/web -- fonts.test.ts LandingPage.test.ts PublicLayout.test.ts
```

Expected: all tests pass and the guest/authenticated navigation remains green.

- [ ] **Step 6: Verify the Hanzi-specific fallback was not changed**

Run:

```powershell
rg -n "Noto Sans CJK SC.*Microsoft YaHei.*PingFang SC" apps/web/src/features/study/components/StudyCard.vue
```

Expected: one matching dedicated Chinese-character font rule.

- [ ] **Step 7: Commit the typography change**

```powershell
git add apps/web/src/assets/fonts.css apps/web/src/assets/fonts.test.ts apps/web/src/pages/LandingPage.vue apps/web/package.json package-lock.json
git commit -m "style: unify Vietnamese application typography"
```

### Task 3: Full verification and running-app inspection

**Files:**
- Verify only; no planned source edits.

**Interfaces:**
- Consumes: the completed public-header and typography behavior from Tasks 1–2.
- Produces: a healthy rebuilt development stack at `http://127.0.0.1:8080` without resetting its PostgreSQL volume.

- [ ] **Step 1: Run the complete web and repository static gates**

Run:

```powershell
npm test -w @hanzi/web
npm run typecheck
npm run lint -- --max-warnings=0
npm run build
git diff --check
```

Expected: every command exits 0; the build includes Be Vietnam Pro assets and no Caprasimo/Figtree assets.

- [ ] **Step 2: Rebuild the running development stack without deleting data**

Run:

```powershell
docker compose -f compose.yaml up --build -d --wait
docker compose -f compose.yaml ps --all
```

Expected: `db`, `api`, and `web` are healthy; `migrate` exits 0; the existing development volume is preserved.

- [ ] **Step 3: Verify proxied health endpoints**

Run:

```powershell
(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8080/healthz).StatusCode
(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8080/api/health).Content
```

Expected: web returns 200 and API reports both application and database status `ok`.

- [ ] **Step 4: Inspect the real authenticated and guest states**

In the browser already opened at `http://127.0.0.1:8080`:

1. Refresh the authenticated landing page and confirm the header shows the learner name plus `Vào học`, with no `Đăng nhập` or `Bắt đầu học`.
2. Sign out, return to `/`, and confirm the header shows only `Đăng nhập` plus `Bắt đầu học`.
3. Confirm the hero title uses uniform Be Vietnam Pro glyphs for every accented Vietnamese character and remains legible at desktop and the existing mobile breakpoint.

Expected: both auth states and the font match the approved design with no console font/CSP errors.

- [ ] **Step 5: Push the reviewed commits to the existing PR branch**

```powershell
git status --short
git push origin codex/hanzi-app
```

Expected: the worktree is clean and Pull Request #1 updates with the design and implementation commits.
