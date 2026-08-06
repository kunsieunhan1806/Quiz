import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

function isTraceArtifact(name: string): boolean {
  const normalized = name.toLowerCase()
  return normalized.endsWith('.trace')
    || normalized.endsWith('.zip')
}

export function findTraceArtifacts(roots: string[]): string[] {
  const matches: string[] = []

  const visit = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const entryPath = join(path, entry.name)
      if (entry.isDirectory()) visit(entryPath)
      else if (isTraceArtifact(entry.name)) matches.push(entryPath)
    }
  }

  for (const root of roots) {
    if (existsSync(root)) visit(root)
  }

  return matches
}

export function assertNoTraceArtifacts(roots: string[]): void {
  const traceCount = findTraceArtifacts(roots).length
  if (traceCount > 0) {
    throw new Error(`Playwright trace artifacts are forbidden; found ${traceCount}`)
  }
}

export function clearPlaywrightOutputs(root: string): void {
  for (const directory of ['test-results', 'playwright-report']) {
    rmSync(join(root, directory), { recursive: true, force: true })
  }
}
