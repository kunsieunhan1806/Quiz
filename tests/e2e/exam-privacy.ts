export type StringOccurrence = Readonly<{ path: string; value: string }>

export type DomStringOccurrence = Readonly<{
  path: string
  value: string
  publicExamText: boolean
}>

function parseNestedJson(value: string): unknown | undefined {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try { return JSON.parse(trimmed) as unknown } catch { return undefined }
}

export function collectContainingStringOccurrences(
  value: unknown,
  target: string,
  path = '$',
  output: StringOccurrence[] = [],
): StringOccurrence[] {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => { collectContainingStringOccurrences(entry, target, `${path}[${index}]`, output) })
  } else if (typeof value === 'string') {
    const nested = parseNestedJson(value)
    if (nested !== undefined) collectContainingStringOccurrences(nested, target, `${path}<json>`, output)
    else if (value.includes(target)) output.push({ path, value })
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (key.includes(target)) output.push({ path: `${path}.<key>`, value: key })
      collectContainingStringOccurrences(entry, target, `${path}.${key}`, output)
    }
  }
  return output
}

export function hasPrivateDomSubstring(
  occurrences: readonly DomStringOccurrence[],
  target: string,
): boolean {
  if (target.length === 0) throw new Error('DOM privacy helper received an empty target')
  return occurrences.some((occurrence) => !occurrence.publicExamText && occurrence.value.includes(target))
}
