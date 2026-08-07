import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
