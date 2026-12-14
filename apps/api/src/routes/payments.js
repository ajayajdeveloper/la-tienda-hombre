import { Router } from 'express'
import { z } from 'zod'
import { HttpError, badRequest } from '../lib/httpError.js'
import { validate } from '../lib/validate.js'
import { writeLimiter } from '../middleware/rateLimits.js'
import { confirmPayment, startPayment } from '../services/payments.js'

const uuid = z.string().uuid()

// What Razorpay's pay window hands the browser on success. All three are
// strings Razorpay made; the signature is what we check.
const verifyBody = z.object({
  razorpay_order_id: z.string().trim().min(1).max(64),
  razorpay_payment_id: z.string().trim().min(1).max(64),
  razorpay_signature: z.string().trim().regex(/^[a-f0-9]{64}$/, 'bad signature format'),
})

/** gateway: the payment provider, or null when online payment is off. */
export function paymentsRouter({ gateway }) {
  const router = Router()

  // Should checkout offer "Pay online"? (The key id is public by design.)
  router.get('/config', (req, res) => {
    res.set('Cache-Control', 'public, max-age=300')
    res.json({ enabled: Boolean(gateway) })
  })

  router.use((req, res, next) => {
    if (!gateway) return next(new HttpError(503, 'Online payment is not available right now.'))
    next()
  })

  // "Pay now" on the order page after closing the pay window: same Razorpay order again.
  router.post('/:publicId/checkout', writeLimiter, async (req, res) => {
    const publicId = validate(uuid, req.params.publicId)
    res.set('Cache-Control', 'no-store')
    res.json(await startPayment(gateway, publicId))
  })

  // The browser reports success. We believe it only if the signature checks
  // out with our secret; then we also ask Razorpay for the payment itself.
  router.post('/verify', writeLimiter, async (req, res) => {
    const body = validate(verifyBody, req.body)
    const ok = gateway.verifyPayment({
      orderId: body.razorpay_order_id,
      paymentId: body.razorpay_payment_id,
      signature: body.razorpay_signature,
    })
    if (!ok) throw badRequest('Payment could not be verified.')

    // Belt and braces: the payment must belong to this Razorpay order. The
    // method ("upi", "card") is shown on the order page. If Razorpay can't be
    // reached right now, the valid signature is enough.
    let method = null
    try {
      const payment = await gateway.getPayment(body.razorpay_payment_id)
      if (payment.order_id !== body.razorpay_order_id) throw badRequest('Payment could not be verified.')
      method = payment.method ?? null
    } catch (err) {
      if (err instanceof HttpError) throw err
      console.error('[payments] could not fetch payment details:', err.status ?? '', err.message)
    }

    const result = await confirmPayment(gateway, {
      providerOrderId: body.razorpay_order_id,
      paymentId: body.razorpay_payment_id,
      method,
    })
    res.json(result)
  })

  return router
}

/**
 * Razorpay calls this directly when a payment succeeds, so an order is
 * confirmed even if the shopper's phone died before the browser could report
 * it. Mounted with the RAW body: the signature covers the exact bytes sent,
 * and re-serialised JSON wouldn't match.
 */
export function paymentWebhook({ gateway }) {
  return async (req, res) => {
    if (!gateway?.webhookEnabled) return res.status(404).json({ error: 'webhook not configured' })
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : ''
    if (!gateway.verifyWebhook(raw, req.get('x-razorpay-signature'))) {
      return res.status(400).json({ error: 'bad signature' })
    }

    let event
    try {
      event = JSON.parse(raw)
    } catch {
      return res.status(400).json({ error: 'bad json' })
    }

    // payment.captured and order.paid both carry the payment entity.
    if (event.event === 'payment.captured' || event.event === 'order.paid') {
      const payment = event.payload?.payment?.entity
      if (payment?.order_id && payment?.id) {
        try {
          await confirmPayment(gateway, { providerOrderId: payment.order_id, paymentId: payment.id, method: payment.method ?? null })
        } catch (err) {
          // Unknown order (e.g. a payment from another app on the same account): acknowledge and move on.
          if (err.status !== 404) throw err
        }
      }
    }
    // 200 for everything we accept, including events we ignore; otherwise
    // Razorpay keeps retrying them.
    res.json({ ok: true })
  }
}
