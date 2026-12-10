import { Router } from 'express'
import { z } from 'zod'
import { badRequest } from '../lib/httpError.js'
import { validate } from '../lib/validate.js'
import { writeLimiter } from '../middleware/rateLimits.js'
import { clearSessionCookie, requireUser } from '../middleware/session.js'
import { deleteAccount, exportData, getWishlist, listOrders, setWishlist, updateProfile } from '../services/account.js'
import { publicUser } from './auth.js'

// Everything here is about the signed-in shopper's OWN data: every handler
// uses req.user.id from the session, never an id from the request.
export const accountRouter = Router()
accountRouter.use(requireUser)

const profileBody = z
  .object({
    name: z.string().trim().max(80).optional(),
    // Empty string clears it; otherwise an Indian mobile number (same rule as checkout).
    phone: z.union([z.literal(''), z.string().trim().regex(/^[6-9][0-9]{9}$/, 'Enter a 10-digit mobile number')]).optional(),
  })
  .strict()

accountRouter.patch('/', writeLimiter, async (req, res) => {
  const changes = validate(profileBody, req.body)
  res.json({ user: publicUser(await updateProfile(req.user.id, changes)) })
})

accountRouter.get('/orders', async (req, res) => {
  res.json(await listOrders(req.user.id))
})

accountRouter.get('/wishlist', async (req, res) => {
  res.json({ ids: await getWishlist(req.user.id) })
})

const wishlistBody = z.object({ ids: z.array(z.number().int().positive()).max(100) })
accountRouter.put('/wishlist', async (req, res) => {
  const { ids } = validate(wishlistBody, req.body)
  res.json({ ids: await setWishlist(req.user.id, ids) })
})

// Download my data: a JSON file the browser saves.
accountRouter.get('/export', async (req, res) => {
  const data = await exportData(req.user)
  res.set('Content-Disposition', 'attachment; filename="la-tienda-hombre-my-data.json"')
  res.json(data)
})

// Typing the email again is the "are you sure": it can't be done by one stray click.
const deleteBody = z.object({ confirmEmail: z.string().trim().toLowerCase() })
accountRouter.delete('/', writeLimiter, async (req, res) => {
  const { confirmEmail } = validate(deleteBody, req.body)
  if (confirmEmail !== req.user.email.toLowerCase()) throw badRequest('Type your email address exactly to confirm.')
  await deleteAccount(req.user)
  clearSessionCookie(res)
  res.status(204).end()
})
