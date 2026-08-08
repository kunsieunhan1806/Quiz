function normalized(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-US').replaceAll(/[^a-z0-9]/gu, '')
}

function nestedJson(value: string): unknown | undefined {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try { return JSON.parse(trimmed) as unknown } catch { return undefined }
}

function publicRuntimeMedia(value: string): boolean {
  return /^\/course-media\/[a-z0-9][a-z0-9/_-]*\.mp3$/iu.test(value)
}

function forbiddenMetadata(value: string): boolean {
  const token = normalized(value)
  return token.includes('correct')
    || token.includes('answerkey')
    || token.includes('privateanswer')
    || token.includes('snapshot')
    || token.includes('sourcecard')
    || token.includes('sourcedeck')
    || token.includes('sourcepage')
    || token.includes('sourcepath')
    || token.includes('explanation')
}

function isPublicGrammarExplanation(
  key: string,
  parent: Record<string, unknown>,
  responsePath: string,
  jsonPath: readonly (string | number)[],
): boolean {
  return key === 'explanation'
    && parent.type === 'GRAMMAR'
    && /^\/api\/v1\/courses\/[^/]+\/lessons\/[^/]+$/u.test(responsePath)
    && jsonPath.length === 4
    && jsonPath[0] === 'lesson'
    && jsonPath[1] === 'steps'
    && typeof jsonPath[2] === 'number'
    && jsonPath[3] === 'explanation'
}

function forbiddenKey(
  key: string,
  parent: Record<string, unknown>,
  responsePath: string,
  jsonPath: readonly (string | number)[],
): boolean {
  const token = normalized(key)
  if (token === 'selectedoptionid' || token === 'answeredat') return false
  if (token === 'explanation' && isPublicGrammarExplanation(key, parent, responsePath, jsonPath)) return false
  return forbiddenMetadata(key)
    || token.includes('answer')
    || token.includes('source')
    || token.includes('private')
}

function sourceNames(paths: readonly string[]): string[] {
  const names = new Set<string>()
  for (const path of paths) {
    const canonical = path.replaceAll('\\', '/').toLocaleLowerCase('en-US')
    names.add(canonical)
    const name = canonical.slice(canonical.lastIndexOf('/') + 1)
    if (name) names.add(name)
  }
  return [...names].filter(Boolean)
}

function forbiddenString(value: string, canonicalNames: readonly string[]): boolean {
  const nested = nestedJson(value)
  if (nested !== undefined) return false
  if (forbiddenMetadata(value)) return true
  if (/(?:^|[^a-z0-9])[a-z]:[\\/]/iu.test(value)) return true
  if (!publicRuntimeMedia(value) && /(?:^|[\s"'=(])\/(?!course-media\/)[^\s"'<>]+/iu.test(value)) return true
  if (publicRuntimeMedia(value)) return false
  const folded = value.replaceAll('\\', '/').toLocaleLowerCase('en-US')
  return canonicalNames.some((candidate) => folded.includes(candidate))
}

export function coursePreSubmitPrivacyFindingCount(
  value: unknown,
  canonicalSourcePaths: readonly string[],
  responsePath = '',
): number {
  const canonicalNames = sourceNames(canonicalSourcePaths)
  let findings = 0
  const visit = (item: unknown, path: readonly (string | number)[]): void => {
    if (Array.isArray(item)) {
      item.forEach((child, index) => visit(child, [...path, index]))
      return
    }
    if (typeof item === 'string') {
      const parsed = nestedJson(item)
      if (parsed !== undefined) visit(parsed, path)
      else if (forbiddenString(item, canonicalNames)) findings += 1
      return
    }
    if (!item || typeof item !== 'object') return
    const record = item as Record<string, unknown>
    for (const [key, child] of Object.entries(record)) {
      const childPath = [...path, key]
      if (forbiddenKey(key, record, responsePath, childPath)) findings += 1
      visit(child, childPath)
    }
  }
  visit(value, [])
  return findings
}

export function assertCoursePreSubmitPrivacy(
  value: unknown,
  canonicalSourcePaths: readonly string[],
  responsePath = '',
): void {
  const findings = coursePreSubmitPrivacyFindingCount(value, canonicalSourcePaths, responsePath)
  if (findings > 0) throw new Error(`Pre-submit course privacy audit rejected ${findings} finding${findings === 1 ? '' : 's'}`)
}
