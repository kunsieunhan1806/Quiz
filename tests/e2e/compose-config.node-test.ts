import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

function renderedApiNodeEnv(nodeEnv: string): string {
  const rendered = spawnSync(
    'docker',
    ['compose', '--file', 'compose.yaml', 'config', '--format', 'json'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        JWT_ACCESS_SECRET: 'compose-config-test-secret-with-at-least-32-characters',
        NODE_ENV: nodeEnv,
      },
    },
  )
  assert.equal(rendered.status, 0, rendered.stderr)
  const config = JSON.parse(rendered.stdout) as {
    services: { api: { environment: { NODE_ENV: string } } }
  }
  return config.services.api.environment.NODE_ENV
}

test('local Compose honors an explicit development environment for HTTP refresh cookies', () => {
  assert.equal(renderedApiNodeEnv('development'), 'development')
})

test('Compose defaults an empty runtime environment to production', () => {
  assert.equal(renderedApiNodeEnv(''), 'production')
})

test('raises auth budgets only in the isolated E2E stack', () => {
  const production = readFileSync(new URL('../../compose.yaml', import.meta.url), 'utf8')
  const isolated = readFileSync(new URL('../../compose.test.yaml', import.meta.url), 'utf8')
  assert.doesNotMatch(production, /AUTH_(?:REGISTER|REFRESH)_RATE_LIMIT_MAX/u)
  assert.match(isolated, /AUTH_REGISTER_RATE_LIMIT_MAX:\s*'10'/u)
  assert.match(isolated, /AUTH_REFRESH_RATE_LIMIT_MAX:\s*'20'/u)
})

test('keeps the login route on its independent five-attempt boundary', () => {
  const routes = readFileSync(new URL('../../apps/api/src/modules/auth/auth.routes.ts', import.meta.url), 'utf8')
  const loginRoute = routes.match(/app\.post\('\/api\/v1\/auth\/login',[\s\S]*?\n\s{2}\}\)/u)?.[0]
  assert.ok(loginRoute, 'login route must remain registered')
  assert.match(loginRoute, /rateLimit:\s*\{\s*max:\s*5,\s*timeWindow:\s*'15 minutes'\s*\}/u)
  assert.doesNotMatch(loginRoute, /registerRateLimitMax|refreshRateLimitMax/u)
})
