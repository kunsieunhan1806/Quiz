const fallbackRedirect = '/app'
const unsafeCharacters = /[\\\u0000-\u001f\u007f]/

export function sanitizeRedirect(value: unknown, origin = window.location.origin): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || unsafeCharacters.test(value)) {
    return fallbackRedirect
  }

  let decoded: string
  try {
    decoded = decodeURIComponent(value)
  } catch {
    return fallbackRedirect
  }
  if (unsafeCharacters.test(decoded) || decoded.startsWith('//')) return fallbackRedirect

  try {
    const target = new URL(value, origin)
    if (target.origin !== origin) return fallbackRedirect
    return `${target.pathname}${target.search}${target.hash}`
  } catch {
    return fallbackRedirect
  }
}
