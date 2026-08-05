const fallbackRedirect = '/app'
const unsafeCharacters = /[\\\u0000-\u001f\u007f]/
const encodedByte = /%[\da-f]{2}/i
const maxDecodePasses = 3

export function sanitizeRedirect(value: unknown, origin = window.location.origin): string {
  if (typeof value !== 'string') return fallbackRedirect
  let candidate = value

  for (let pass = 0; pass <= maxDecodePasses; pass += 1) {
    const normalized = normalizeInternalPath(candidate, origin)
    if (!normalized) return fallbackRedirect
    if (!encodedByte.test(candidate)) return candidate.includes('%') && pass === 0 ? fallbackRedirect : normalized
    if (pass === maxDecodePasses) return fallbackRedirect
    try {
      candidate = decodeURIComponent(candidate)
    } catch {
      return fallbackRedirect
    }
  }
  return fallbackRedirect
}

function normalizeInternalPath(candidate: string, origin: string): string | null {
  if (!candidate.startsWith('/') || candidate.startsWith('//') || unsafeCharacters.test(candidate)) return null
  try {
    const target = new URL(candidate, origin)
    const normalized = `${target.pathname}${target.search}${target.hash}`
    if (target.origin !== origin || !normalized.startsWith('/') || normalized.startsWith('//') || unsafeCharacters.test(normalized)) return null
    return normalized
  } catch {
    return null
  }
}
