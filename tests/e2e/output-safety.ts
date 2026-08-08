import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'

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

function outputEntries(root: string): string[] {
  const entries: string[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      entries.push(relative(root, path).replaceAll('\\', '/'))
      if (entry.isDirectory()) visit(path)
    }
  }
  if (existsSync(root)) visit(root)
  return entries
}

function cleanPassedStatus(path: string): boolean {
  let value: unknown
  try { value = JSON.parse(readFileSync(path, 'utf8')) as unknown } catch { return false }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const status = value as Record<string, unknown>
  return status.status === 'passed'
    && Array.isArray(status.failedTests)
    && status.failedTests.length === 0
}

export function assertPlaywrightOutputSafe(root: string): void {
  const resultsRoot = join(root, 'test-results')
  const statusPath = join(resultsRoot, '.last-run.json')
  if (!cleanPassedStatus(statusPath)) {
    throw new Error('Playwright status file was not a clean passed run')
  }
  const entries = outputEntries(resultsRoot)
  if (
    entries.length !== 1
    || entries[0] !== '.last-run.json'
    || existsSync(join(root, 'playwright-report'))
  ) {
    throw new Error('Playwright output safety audit rejected unexpected artifacts')
  }
}
