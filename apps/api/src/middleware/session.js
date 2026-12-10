// Who is signed in? Reads the session cookie and sets req.user (or null).
//
// The cookie:
// - HttpOnly: page JavaScript can't read it, so an injected script can't steal it.
// - Secure (production): only sent over HTTPS.
// - SameSite=Lax: not sent on requests started by another site (a form on
//   evil.com posting to our API), which is the main defence against CSRF. The
//   second defence: every route that changes data needs a JSON body, and a
//   cross-site page can't send JSON to us without a CORS preflight, which we refuse.
// - Path=/api: never sent with requests for pages, images or scripts.
// - No Domain: it belongs to exactly the host that set it (the shop's domain,
//   since the web app proxies /api through its own domain).
import { config } from '../config.js'
import { HttpError } from '../lib/httpError.js'
import { SESSION_DAYS, userForSession } from '../services/auth.js'

export const SESSION_COOKIE = 'lth_session'

function readCookie(req, name) {
  for (const part of (req.get('cookie') ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return decodeURIComponent(rest.join('='))
  }
  return null
}

const cookieAttributes = (maxAgeSeconds) =>
  ['Path=/api', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`, ...(config.isProduction ? ['Secure'] : [])].join('; ')

export function setSessionCookie(res, token) {
  res.append('Set-Cookie', `${SESSION_COOKIE}=${token}; ${cookieAttributes(SESSION_DAYS * 24 * 60 * 60)}`)
}

export function clearSessionCookie(res) {
  res.append('Set-Cookie', `${SESSION_COOKIE}=; ${cookieAttributes(0)}`)
}

export const sessionToken = (req) => readCookie(req, SESSION_COOKIE)

/** Runs on every /api request: one indexed lookup when a cookie is present, nothing otherwise. */
export async function loadUser(req, res, next) {
  const token = sessionToken(req)
  req.user = token ? await userForSession(token) : null
  // A cookie for an expired or deleted session: tell the browser to drop it.
  if (token && !req.user) clearSessionCookie(res)
  next()
}

export function requireUser(req, res, next) {
  if (!req.user) throw new HttpError(401, 'sign in first')
  // Personal data: never stored by the browser cache or a shared proxy.
  res.set('Cache-Control', 'private, no-store')
  next()
}
