import { createHash, timingSafeEqual } from 'node:crypto'
import { config } from '../config.js'

const digest = (value) => createHash('sha256').update(value).digest()

// A shared-secret check for the admin API: "Authorization: Bearer <ADMIN_TOKEN>".
// This is deliberately simple; real accounts and roles are v3 work.
//
// - No ADMIN_TOKEN configured -> 404, so the admin API doesn't even appear to exist.
// - Hashing both sides gives equal-length buffers, which timingSafeEqual needs,
//   and the constant-time compare doesn't reveal how many characters matched.
export function requireAdmin(token = config.adminToken) {
  const expected = token ? digest(token) : null
  return (req, res, next) => {
    if (!expected) return res.status(404).json({ error: `no route for ${req.method} ${req.path}` })
    const header = req.get('authorization') ?? ''
    const given = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    if (!given || !timingSafeEqual(digest(given), expected)) {
      return res.status(401).json({ error: 'admin token missing or wrong' })
    }
    // Admin data must never be stored by a browser or proxy cache.
    res.set('Cache-Control', 'no-store')
    next()
  }
}
