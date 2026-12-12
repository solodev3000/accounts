const BASE = 'http://n.invalid'

// Returns `value` only if it is a path on this site ("/account", "/authorize?..."),
// otherwise the fallback. Blocks open redirects such as "//evil.com" or "/\evil.com".
export function safeNext(value: string | string[] | null | undefined, fallback = '/account'): string {
  if (typeof value !== 'string' || value.length > 2000) return fallback
  if (!value.startsWith('/') || value.startsWith('//')) return fallback
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback
  try {
    const url = new URL(value, BASE)
    if (url.origin !== BASE) return fallback
    const path = url.pathname + url.search + url.hash
    // Checked again after resolving: "/.//evil.com" and "/%2e//evil.com" resolve to "//evil.com".
    if (!path.startsWith('/') || path.startsWith('//')) return fallback
    return path
  } catch {
    return fallback
  }
}

export function loginPath(next: string): string {
  return `/login?next=${encodeURIComponent(next)}`
}
