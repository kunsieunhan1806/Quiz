const fallbackRedirect = '/app'
const unsafeCharacters = /[\\\u0000-\u001f\u007f]/
const encodedByte = /%[\da-f]{2}/i
const maxDecodePasses = 3

export function sanitizeRedirect(value: unknown, origin = window.location.origin): string {
  if (typeof value !== 'string') return fallbackRedirect
  const splitAt = value.search(/[?#]/)
  const path = splitAt === -1 ? value : value.slice(0, splitAt)
  const suffix = splitAt === -1 ? '' : value.slice(splitAt)
  if (unsafeCharacters.test(suffix)) return fallbackRedirect
  const canonicalPath = sanitizePath(path, origin)
  return canonicalPath ? `${canonicalPath}${suffix}` : fallbackRedirect
}

function sanitizePath(path: string, origin: string): string | null {
  let candidate = path
  for (let pass = 0; pass <= maxDecodePasses; pass += 1) {
    const normalized = normalizeInternalPath(candidate, origin)
    if (!normalized) return null
    let decoded: string
    try {
      decoded = decodeURIComponent(candidate)
    } catch {
      return null
    }
    if (decoded === candidate) return normalized
    if (pass === maxDecodePasses || !encodedByte.test(candidate)) return null
    candidate = decoded
  }
  return null
}

function normalizeInternalPath(candidate: string, origin: string): string | null {
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('?') || candidate.includes('#') || unsafeCharacters.test(candidate)) return null
  try {
    const target = new URL(candidate, origin)
    const normalized = `${target.pathname}${target.search}${target.hash}`
    if (target.origin !== origin || !normalized.startsWith('/') || normalized.startsWith('//') || unsafeCharacters.test(normalized)) return null
    return normalized
  } catch {
    return null
  }
}
