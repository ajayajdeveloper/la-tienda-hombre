import { Router } from 'express'
import { cacheFor } from '../middleware/cache.js'
import { listActiveCoupons } from '../services/coupons.js'

export const couponsRouter = Router()

// Public offers shown as cards on the product page and cart. Whether a code
// applies to a given cart is answered by POST /api/orders/quote.
couponsRouter.get('/', cacheFor(300), async (req, res) => {
  res.json(await listActiveCoupons())
})
