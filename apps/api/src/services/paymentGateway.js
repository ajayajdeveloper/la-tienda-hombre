// The payment provider, behind a small interface so tests can use a fake
// (no keys, no network), the same pattern as the AI client and the mailer.
//
// A gateway is:
//   publicKey                                   sent to the browser to open the pay window
//   createOrder({ amountCents, receipt, notes }) -> { id }
//   verifyPayment({ orderId, paymentId, signature }) -> boolean
//   verifyWebhook(rawBody, signature)           -> boolean (false when no webhook secret)
//   getPayment(paymentId)                       -> { id, order_id, status, method, amount }
//   refund(paymentId, amountCents)              -> void
//
// We call Razorpay's REST API with fetch instead of their SDK: it's four
// endpoints, and every request and check stays visible here.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { config } from '../config.js'

const API = 'https://api.razorpay.com/v1'

/** Constant-time compare of two hex strings (lengths may differ). */
function sameHex(a, b) {
  const x = Buffer.from(String(a ?? ''), 'utf8')
  const y = Buffer.from(String(b ?? ''), 'utf8')
  return x.length === y.length && timingSafeEqual(x, y)
}

const hmac = (secret, text) => createHmac('sha256', secret).update(text).digest('hex')

export function razorpayGateway({ keyId, keySecret, webhookSecret }) {
  const auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`

  async function call(method, path, body) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      const err = new Error(`Razorpay ${method} ${path} failed: ${res.status} ${data.error?.description ?? ''}`)
      err.status = res.status
      throw err
    }
    return data
  }

  return {
    publicKey: keyId,
    async createOrder({ amountCents, receipt, notes }) {
      // Razorpay amounts are in paise, like ours. The amount is fixed here, on
      // the server: the browser can't change what it will be asked to pay.
      return call('POST', '/orders', { amount: amountCents, currency: 'INR', receipt, notes })
    },
    // Razorpay signs "order_id|payment_id" with the key secret. Only someone
    // holding the secret (Razorpay, and us) can produce it, so a browser can't
    // fake a "payment succeeded" message.
    verifyPayment({ orderId, paymentId, signature }) {
      return sameHex(hmac(keySecret, `${orderId}|${paymentId}`), signature)
    },
    // Webhooks are signed over the exact raw request body with the webhook secret.
    verifyWebhook(rawBody, signature) {
      if (!webhookSecret) return false
      return sameHex(hmac(webhookSecret, rawBody), signature)
    },
    getPayment: (paymentId) => call('GET', `/payments/${encodeURIComponent(paymentId)}`),
    async refund(paymentId, amountCents) {
      await call('POST', `/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountCents })
    },
    webhookEnabled: Boolean(webhookSecret),
  }
}

export function defaultPaymentGateway() {
  return config.razorpay ? razorpayGateway(config.razorpay) : null
}
