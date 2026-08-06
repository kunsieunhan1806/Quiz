import { execFile } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const apiRoot = new URL('../', import.meta.url)
const compiledTest = new URL('../dist/vitest-discovery-sentinel.test.js', import.meta.url)
const vitestCli = new URL('../../../node_modules/vitest/vitest.mjs', import.meta.url)

describe('API unit test discovery', () => {
  afterEach(() => rm(compiledTest, { force: true }))

  it('does not discover compiled tests from ignored build output', async () => {
    await mkdir(new URL('../dist/', import.meta.url), { recursive: true })
    await writeFile(compiledTest, [
      "import { test } from 'vitest'",
      "test('compiled sentinel', () => {})",
    ].join('\n'))

    const discoveryOutput = await listCompiledSentinel()

    expect(discoveryOutput).not.toContain('dist/vitest-discovery-sentinel.test.js')
  })
})

async function listCompiledSentinel(): Promise<string> {
  const { stdout, stderr } = await execFileAsync(process.execPath, [
    fileURLToPath(vitestCli),
    'list',
    '--config',
    'vitest.config.ts',
    'dist/vitest-discovery-sentinel.test.js',
  ], { cwd: fileURLToPath(apiRoot) })
  return `${stdout}${stderr}`
}
