import { Router } from 'express'
import { z } from 'zod'
import { HttpError } from '../lib/httpError.js'
import { validate } from '../lib/validate.js'
import { authCodeLimiter, authVerifyLimiter } from '../middleware/rateLimits.js'
import { clearSessionCookie, sessionToken, setSessionCookie } from '../middleware/session.js'
import { createSession, deleteSession, issueCode, verifyCode } from '../services/auth.js'
import { signInEmail } from '../services/mailer.js'

const email = z.string().trim().toLowerCase().email().max(120)
const requestBody = z.object({ email })
const verifyBody = z.object({
  email,
  code: z.string().trim().regex(/^\d{6}$/, 'the code is 6 digits'),
  // The sign-in form has an "I agree to the privacy notice" checkbox. The
  // server checks it too, so consent can't be skipped by calling the API directly.
  consent: z.literal(true, { errorMap: () => ({ message: 'please accept the privacy notice' }) }),
})

const publicUser = ({ id, email, name, phone, created_at }) => ({ id, email, name, phone, createdAt: created_at })

/** mailer: { send({to, subject, text}) } or null when sign-in is switched off. */
export function authRouter({ mailer }) {
  const router = Router()

  // Who am I? Always 200 (signed out is a normal state, not an error), so the
  // browser console stays clean on every page load.
  router.get('/me', (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    res.json({ user: req.user ? publicUser(req.user) : null, signInEnabled: Boolean(mailer) })
  })

  router.post('/request-code', authCodeLimiter, async (req, res) => {
    if (!mailer) throw new HttpError(503, 'Sign-in is not available right now.')
    const { email: address } = validate(requestBody, req.body)

    const code = await issueCode(address)
    if (code) {
      try {
        await mailer.send({ to: address, ...signInEmail(code) })
      } catch (err) {
        // Log the failure, never the address or the code.
        console.error('[auth] sending the sign-in email failed:', err.code ?? err.message)
        throw new HttpError(502, 'We could not send the email. Please try again in a minute.')
      }
    }
    // The same answer whether the email has an account, is new, or hit the
    // hourly limit: the response never reveals who shops here.
    res.json({ ok: true })
  })

  router.post('/verify', authVerifyLimiter, async (req, res) => {
    const { email: address, code } = validate(verifyBody, req.body)
    const user = await verifyCode(address, code)
    // One message for wrong, expired, used up or never sent.
    if (!user) throw new HttpError(400, 'That code is wrong or has expired. Check the latest email, or ask for a new code.')

    setSessionCookie(res, await createSession(user.id))
    res.set('Cache-Control', 'private, no-store')
    res.json({ user: publicUser(user) })
  })

  router.post('/logout', async (req, res) => {
    await deleteSession(sessionToken(req))
    clearSessionCookie(res)
    res.status(204).end()
  })

  return router
}

export { publicUser }
