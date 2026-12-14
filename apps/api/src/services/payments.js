// Online payment lifecycle for an order:
//
//   placeOrder(online) -> order 'pending_payment', stock held, expires in 15 min
//   startPayment       -> a Razorpay order for the exact total (reused on retries)
//   confirmPayment     -> after a verified signature (browser) or webhook:
//                         payment 'paid', order 'confirmed'. Runs at most once.
//   expireUnpaidOrders -> unpaid after 15 min: order 'expired', stock, coupon
//                         use and sold count given back.
//
// The browser can ask, but only the server decides: the amount comes from the
// order row, and "paid" needs a signature only Razorpay and we can make.
import { pool, withTransaction } from '../db/pool.js'
import { HttpError, notFound } from '../lib/httpError.js'

export const PAYMENT_WINDOW_MINUTES = 15

/**
 * Give back what unpaid online orders were holding. Called lazily (before
 * reads and writes that care), because Vercel's free plan has no frequent
 * scheduled jobs. SKIP LOCKED: an order being confirmed right now is left
 * alone, and two callers never expire the same order twice.
 */
export async function expireUnpaidOrders() {
  return withTransaction(async (db) => {
    const { rows: expired } = await db.query(
      `UPDATE orders SET status = 'expired'
       WHERE id IN (
         SELECT id FROM orders
         WHERE status = 'pending_payment' AND payment_expires_at < now()
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id, coupon_code`
    )
    if (!expired.length) return 0
    const ids = expired.map((o) => o.id)

    // Stock back (variants that still exist).
    await db.query(
      `UPDATE product_variants v SET stock_quantity = v.stock_quantity + x.qty
       FROM (SELECT product_variant_id AS id, sum(quantity) AS qty FROM order_items
             WHERE order_id = ANY($1::int[]) GROUP BY product_variant_id) x
       WHERE v.id = x.id`,
      [ids]
    )
    // Lifetime sold counter back.
    await db.query(
      `UPDATE products p SET sold_count = GREATEST(p.sold_count - x.qty, 0)
       FROM (SELECT v.product_id, sum(oi.quantity) AS qty
             FROM order_items oi JOIN product_variants v ON v.id = oi.product_variant_id
             WHERE oi.order_id = ANY($1::int[]) GROUP BY v.product_id) x
       WHERE p.id = x.product_id`,
      [ids]
    )
    // Coupon uses back, so a limited coupon isn't used up by an abandoned payment.
    const codes = expired.map((o) => o.coupon_code).filter(Boolean)
    if (codes.length) {
      await db.query(
        `UPDATE coupons c SET times_used = GREATEST(c.times_used - x.n, 0)
         FROM (SELECT code, count(*) AS n FROM unnest($1::text[]) AS code GROUP BY code) x
         WHERE c.code = x.code`,
        [codes]
      )
    }
    return expired.length
  })
}

/**
 * The options the browser needs to open the pay window for a pending order.
 * Creates the Razorpay order the first time; afterwards reuses it, so "Pay
 * now" after closing the window is the same payment, not a second one.
 */
export async function startPayment(gateway, publicId) {
  await expireUnpaidOrders()
  const { rows: [order] } = await pool.query(
    `SELECT id, public_id, status, total_cents, customer_name, customer_email, customer_phone, payment_expires_at
     FROM orders WHERE public_id = $1`,
    [publicId]
  )
  if (!order) throw notFound('order not found')
  if (order.status === 'expired') throw new HttpError(409, 'This order expired before it was paid. Nothing was charged; please order again.')
  if (order.status !== 'pending_payment') throw new HttpError(409, 'This order is not waiting for payment.')

  let { rows: [payment] } = await pool.query(
    `SELECT provider_order_id, amount_cents FROM payments WHERE order_id = $1 AND status = 'created' ORDER BY id DESC LIMIT 1`,
    [order.id]
  )
  if (!payment) {
    const created = await gateway.createOrder({
      amountCents: order.total_cents,
      // receipt: our reference, shown in the Razorpay dashboard. No personal data.
      receipt: order.public_id.slice(0, 40),
      notes: { order: order.public_id },
    })
    ;({ rows: [payment] } = await pool.query(
      `INSERT INTO payments (order_id, provider_order_id, amount_cents) VALUES ($1, $2, $3)
       RETURNING provider_order_id, amount_cents`,
      [order.id, created.id, order.total_cents]
    ))
  }

  const secondsLeft = Math.max(60, Math.floor((new Date(order.payment_expires_at) - Date.now()) / 1000))
  return {
    keyId: gateway.publicKey,
    providerOrderId: payment.provider_order_id,
    amountCents: payment.amount_cents,
    currency: 'INR',
    expiresAt: order.payment_expires_at,
    // The pay window closes itself when the order's hold runs out.
    timeoutSeconds: secondsLeft,
    // Prefill saves typing in the pay window; it's what the shopper entered at checkout.
    // Razorpay wants the mobile with its country code.
    prefill: { name: order.customer_name, email: order.customer_email, contact: order.customer_phone ? `+91${order.customer_phone}` : '' },
  }
}

/**
 * Mark a payment paid and its order confirmed. Safe to call twice (the
 * browser and the webhook both report the same payment): the second call
 * changes nothing. If the order had already expired, the money goes back.
 * Returns { status: 'confirmed' | 'already' | 'refunded', publicId }.
 */
export async function confirmPayment(gateway, { providerOrderId, paymentId, method = null }) {
  const outcome = await withTransaction(async (db) => {
    // Lock the payment, then its order (always in this order, so two callers can't deadlock).
    const { rows: [payment] } = await db.query(
      `SELECT id, order_id, status, provider_payment_id, amount_cents FROM payments
       WHERE provider_order_id = $1 FOR UPDATE`,
      [providerOrderId]
    )
    if (!payment) throw notFound('payment not found')
    const { rows: [order] } = await db.query('SELECT id, public_id, status FROM orders WHERE id = $1 FOR UPDATE', [payment.order_id])

    if (payment.status !== 'created') {
      // Paid for an order that can't be fulfilled, and the refund didn't go
      // through last time (e.g. Razorpay was unreachable): try it again.
      if (payment.status === 'paid' && order.status !== 'confirmed') {
        return { status: 'late', publicId: order.public_id, paymentRowId: payment.id, amountCents: payment.amount_cents, refundPaymentId: payment.provider_payment_id }
      }
      return { status: 'already', publicId: order.public_id }
    }
    await db.query(
      `UPDATE payments SET status = 'paid', provider_payment_id = $2, method = $3, paid_at = now() WHERE id = $1`,
      [payment.id, paymentId, method]
    )
    if (order.status === 'pending_payment') {
      await db.query(`UPDATE orders SET status = 'confirmed', payment_expires_at = NULL WHERE id = $1`, [order.id])
      return { status: 'confirmed', publicId: order.public_id }
    }
    // Paid after the hold expired (or the order was cancelled): the stock
    // may already be sold to someone else, so refund rather than ship.
    return { status: 'late', publicId: order.public_id, paymentRowId: payment.id, amountCents: payment.amount_cents }
  })

  if (outcome.status === 'late') {
    // The payment row is already 'paid' (committed above), so if this refund
    // call fails, the next report of the same payment retries it.
    await gateway.refund(outcome.refundPaymentId ?? paymentId, outcome.amountCents)
    await pool.query(`UPDATE payments SET status = 'refunded', refunded_at = now() WHERE id = $1`, [outcome.paymentRowId])
    return { status: 'refunded', publicId: outcome.publicId }
  }
  return outcome
}

/** For the order page: the latest payment's state, without any provider secrets. */
export async function paymentSummary(orderId) {
  const { rows: [p] } = await pool.query(
    `SELECT status, method, paid_at, refunded_at FROM payments WHERE order_id = $1 ORDER BY id DESC LIMIT 1`,
    [orderId]
  )
  return p ?? null
}

/** Give an order's held stock back right away (e.g. Razorpay couldn't create the payment). */
export async function releaseNow(publicId) {
  await pool.query(
    `UPDATE orders SET payment_expires_at = now() - interval '1 second'
     WHERE public_id = $1 AND status = 'pending_payment'`,
    [publicId]
  )
  await expireUnpaidOrders()
}
