// Passwordless sign-in: email -> 6-digit code -> session cookie.
//
// Why no passwords: nothing to leak, crack or reuse across sites, and no
// "forgot password" flow (which would need email anyway). The email inbox IS
// the proof of identity, so signing up and signing in are the same flow.
//
// Secrets are stored only as SHA-256 hashes:
// - the code: someone reading the database can't type it in;
// - the session token: someone reading the database can't become a user.
// A 6-digit code is easy to brute-force OFFLINE from its hash, which is why it
// also expires in 10 minutes, is single-use, and allows 5 wrong guesses.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { pool, withTransaction } from '../db/pool.js'

export const CODE_TTL_MINUTES = 10
export const MAX_CODE_ATTEMPTS = 5
export const MAX_CODES_PER_HOUR = 5
export const SESSION_DAYS = 30

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
// The email is part of the hash, so a code row can't be used for another email.
const hashCode = (email, code) => sha256(`${email.toLowerCase()}:${code}`)

/**
 * Create and return a new code for `email`, or null if this email already got
 * MAX_CODES_PER_HOUR codes (the caller must still answer exactly as if a code
 * was sent, so the response doesn't reveal anything).
 */
export async function issueCode(email) {
  const { rows: [{ recent }] } = await pool.query(
    `SELECT count(*)::int AS recent FROM login_codes
     WHERE lower(email) = lower($1) AND created_at > now() - interval '1 hour'`,
    [email]
  )
  if (recent >= MAX_CODES_PER_HOUR) return null

  // randomInt uses the OS's secure random source; Math.random() is guessable.
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  await pool.query(
    `INSERT INTO login_codes (email, code_hash, expires_at)
     VALUES ($1, $2, now() + make_interval(mins => $3))`,
    [email, hashCode(email, code), CODE_TTL_MINUTES]
  )
  // Housekeeping: codes are useless after they expire, so don't keep them.
  await pool.query(`DELETE FROM login_codes WHERE expires_at < now() - interval '1 day'`)
  return code
}

/**
 * Check a code. Only the newest unused, unexpired code for the email counts;
 * asking for a new code makes the older ones useless.
 * Returns the user (created on first sign-in) or null.
 */
export async function verifyCode(email, code) {
  return withTransaction(async (client) => {
    // FOR UPDATE: two simultaneous guesses can't both read attempts = 4.
    const { rows: [row] } = await client.query(
      `SELECT id, code_hash, attempts FROM login_codes
       WHERE lower(email) = lower($1) AND used_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1
       FOR UPDATE`,
      [email]
    )
    if (!row || row.attempts >= MAX_CODE_ATTEMPTS) return null

    const given = Buffer.from(hashCode(email, code))
    const expected = Buffer.from(row.code_hash)
    if (!timingSafeEqual(given, expected)) {
      await client.query('UPDATE login_codes SET attempts = attempts + 1 WHERE id = $1', [row.id])
      return null
    }
    await client.query('UPDATE login_codes SET used_at = now() WHERE id = $1', [row.id])

    // First successful sign-in creates the account. Each sign-in records
    // consent again, because the sign-in form asks for it every time.
    const { rows: [user] } = await client.query(
      `INSERT INTO users (email, privacy_accepted_at, last_login_at) VALUES ($1, now(), now())
       ON CONFLICT ((lower(email))) DO UPDATE SET last_login_at = now(), privacy_accepted_at = now()
       RETURNING id, email, name, phone, created_at`,
      [email.toLowerCase()]
    )

    // The shopper just proved they own this inbox, so guest orders placed with
    // it are theirs. (Never do this WITHOUT the code: anyone could type
    // someone else's email and see their orders.)
    await client.query(
      `UPDATE orders SET user_id = $1 WHERE user_id IS NULL AND lower(customer_email) = lower($2)`,
      [user.id, email]
    )
    return user
  })
}

/** A new session; returns the raw token for the cookie (the only place it exists). */
export async function createSession(userId) {
  const token = randomBytes(32).toString('base64url')
  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`,
    [sha256(token), userId, SESSION_DAYS]
  )
  return token
}

export async function userForSession(token) {
  if (!token) return null
  const { rows: [user] } = await pool.query(
    `SELECT u.id, u.email, u.name, u.phone, u.created_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)]
  )
  return user ?? null
}

export async function deleteSession(token) {
  if (token) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)])
}
