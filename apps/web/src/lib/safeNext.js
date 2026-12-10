/**
 * Where to go after signing in, from "?next=...". Only paths on this site:
 * "?next=https://evil.com" or "?next=//evil.com" must never send a freshly
 * signed-in shopper to another site (an "open redirect", a phishing favourite).
 */
export function safeNext(value, fallback = '/account') {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : fallback
}
