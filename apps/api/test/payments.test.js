// Online payments. The gateway's network calls (create order, fetch payment,
// refund) are faked, but its SIGNATURE CHECKS are the real code, with a known
// test secret: that's the part that decides whether money counts as paid.
import './setup.js'
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { razorpayGateway } from '../src/services/paymentGateway.js'
import { topSellers } from '../src/services/inventory.js'
import { customer, orderBody, pool, resetDatabase, stockOf, variantWithStock } from './helpers.js'

before(resetDatabase)
after(() => pool.end())

const KEY_SECRET = 'test_key_secret_0123456789'
const WEBHOOK_SECRET = 'test_webhook_secret_abc'
const sign = (secret, text) => createHmac('sha256', secret).update(text).digest('hex')

function fakeGateway({ failCreate = false } = {}) {
  const real = razorpayGateway({ keyId: 'rzp_test_fake', keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET })
  const calls = { create: [], refund: [] }
  let n = 0
  return {
    ...real,
    calls,
    async createOrder(args) {
      if (failCreate) throw Object.assign(new Error('razorpay down'), { status: 500 })
      calls.create.push(args)
      return { id: `order_fake${++n}` }
    },
    async getPayment(paymentId) {
      return { id: paymentId, order_id: this.lastOrderFor?.[paymentId], method: 'upi', status: 'captured' }
    },
    async refund(paymentId, amountCents) {
      calls.refund.push({ paymentId, amountCents })
    },
  }
}

const gateway = fakeGateway()
const app = createApp({ getAiClient: () => null, mailer: null, paymentGateway: gateway })

async function onlineOrder({ quantity = 1, couponCode } = {}) {
  const v = await variantWithStock(3)
  const before = await stockOf(v.id)
  const key = randomUUID()
  const res = await request(app)
    .post('/api/orders')
    .set('Idempotency-Key', key)
    .send(orderBody([{ variantId: v.id, quantity }], { paymentMethod: 'online', ...(couponCode ? { couponCode } : {}) }))
    .expect(201)
  return { res, order: res.body, variant: v, before, key }
}

/** What Razorpay's pay window would hand the browser after a successful payment. */
function paidResponse(providerOrderId, paymentId = `pay_${randomUUID().slice(0, 8)}`) {
  gateway.lastOrderFor = { ...gateway.lastOrderFor, [paymentId]: providerOrderId }
  return {
    razorpay_order_id: providerOrderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: sign(KEY_SECRET, `${providerOrderId}|${paymentId}`),
  }
}

const expireNow = (publicId) =>
  pool.query(`UPDATE orders SET payment_expires_at = now() - interval '1 minute' WHERE public_id = $1`, [publicId])

describe('starting an online payment', () => {
  it('is offered only when a gateway is configured', async () => {
    assert.equal((await request(app).get('/api/payments/config')).body.enabled, true)
    const off = createApp({ getAiClient: () => null, mailer: null, paymentGateway: null })
    assert.equal((await request(off).get('/api/payments/config')).body.enabled, false)
    const v = await variantWithStock(2)
    await request(off)
      .post('/api/orders')
      .set('Idempotency-Key', randomUUID())
      .send(orderBody([{ variantId: v.id, quantity: 1 }], { paymentMethod: 'online' }))
      .expect(400)
  })

  it('holds the stock and asks Razorpay for exactly the order total', async () => {
    const { order, variant, before } = await onlineOrder({ quantity: 2 })
    assert.equal(order.status, 'pending_payment')
    assert.ok(order.payment_expires_at)
    assert.equal(await stockOf(variant.id), before - 2)

    assert.equal(order.checkout.keyId, 'rzp_test_fake')
    assert.equal(order.checkout.amountCents, order.total_cents)
    assert.equal(gateway.calls.create.at(-1).amountCents, order.total_cents)
    assert.ok(order.checkout.timeoutSeconds > 0 && order.checkout.timeoutSeconds <= 15 * 60)
    assert.equal(order.checkout.prefill.email, customer.email)
  })

  it('reuses the same Razorpay order on retries and on "Pay now"', async () => {
    const { order, variant, key } = await onlineOrder()
    const created = gateway.calls.create.length
    const replay = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send(orderBody([{ variantId: variant.id, quantity: 1 }], { paymentMethod: 'online' }))
      .expect(200)
    assert.equal(replay.body.checkout.providerOrderId, order.checkout.providerOrderId)
    const again = await request(app).post(`/api/payments/${order.public_id}/checkout`).expect(200)
    assert.equal(again.body.providerOrderId, order.checkout.providerOrderId)
    assert.equal(gateway.calls.create.length, created)
  })

  it('gives the stock back at once if Razorpay is down', async () => {
    const downApp = createApp({ getAiClient: () => null, mailer: null, paymentGateway: fakeGateway({ failCreate: true }) })
    const v = await variantWithStock(2)
    const before = await stockOf(v.id)
    await request(downApp)
      .post('/api/orders')
      .set('Idempotency-Key', randomUUID())
      .send(orderBody([{ variantId: v.id, quantity: 1 }], { paymentMethod: 'online' }))
      .expect(502)
    assert.equal(await stockOf(v.id), before)
  })
})

describe('confirming a payment', () => {
  it('rejects a forged success and keeps the order waiting', async () => {
    const { order } = await onlineOrder()
    const forged = { ...paidResponse(order.checkout.providerOrderId), razorpay_signature: 'a'.repeat(64) }
    await request(app).post('/api/payments/verify').send(forged).expect(400)
    // A real signature for a DIFFERENT Razorpay order doesn't work either.
    const other = paidResponse('order_someone_else')
    await request(app).post('/api/payments/verify').send({ ...other, razorpay_order_id: order.checkout.providerOrderId }).expect(400)
    assert.equal((await request(app).get(`/api/orders/${order.public_id}`)).body.status, 'pending_payment')
  })

  it('confirms on a valid signature, once, and records the method', async () => {
    const { order } = await onlineOrder()
    const paid = paidResponse(order.checkout.providerOrderId)
    const first = await request(app).post('/api/payments/verify').send(paid).expect(200)
    assert.deepEqual(first.body, { status: 'confirmed', publicId: order.public_id })
    const second = await request(app).post('/api/payments/verify').send(paid).expect(200)
    assert.equal(second.body.status, 'already')

    const { body } = await request(app).get(`/api/orders/${order.public_id}`).expect(200)
    assert.equal(body.status, 'confirmed')
    assert.equal(body.payment_expires_at, null)
    assert.equal(body.payment.status, 'paid')
    assert.equal(body.payment.method, 'upi')
    // Never exposed: Razorpay ids, signatures, secrets.
    assert.ok(!JSON.stringify(body).includes(order.checkout.providerOrderId))
  })

  it('counts as a sale only once paid', async () => {
    const { order, variant } = await onlineOrder()
    const { rows: [{ slug }] } = await pool.query('SELECT p.slug FROM products p JOIN product_variants v ON v.product_id = p.id WHERE v.id = $1', [variant.id])
    const soldBefore = (await topSellers({ days: 30, limit: 100 })).find((s) => s.slug === slug).sold_in_period
    await request(app).post('/api/payments/verify').send(paidResponse(order.checkout.providerOrderId)).expect(200)
    const soldAfter = (await topSellers({ days: 30, limit: 100 })).find((s) => s.slug === slug).sold_in_period
    assert.equal(soldAfter, soldBefore + 1)
  })
})

describe('expiry', () => {
  it('gives back stock, sold count and the coupon use when nobody pays', async () => {
    await pool.query(`INSERT INTO coupons (code, description, discount_type, discount_value, usage_limit)
                      VALUES ('PAYTEST', 'test', 'flat', 100, 5) ON CONFLICT (code) DO UPDATE SET times_used = 0`)
    const coupon = { code: 'PAYTEST', times_used: 0 }
    const { order, variant, before } = await onlineOrder({ couponCode: coupon.code })
    assert.equal((await pool.query(`SELECT times_used FROM coupons WHERE code = 'PAYTEST'`)).rows[0].times_used, 1)
    const { rows: [{ sold_count: soldHeld }] } = await pool.query('SELECT p.sold_count FROM products p JOIN product_variants v ON v.product_id = p.id WHERE v.id = $1', [variant.id])

    await expireNow(order.public_id)
    const { body } = await request(app).get(`/api/orders/${order.public_id}`).expect(200)
    assert.equal(body.status, 'expired')
    assert.equal(await stockOf(variant.id), before)
    const { rows: [{ sold_count: soldAfter }] } = await pool.query('SELECT p.sold_count FROM products p JOIN product_variants v ON v.product_id = p.id WHERE v.id = $1', [variant.id])
    assert.equal(soldAfter, soldHeld - 1)
    const { rows: [c] } = await pool.query('SELECT times_used FROM coupons WHERE code = $1', [coupon.code])
    assert.equal(c.times_used, coupon.times_used)
    await request(app).post(`/api/payments/${order.public_id}/checkout`).expect(409)
  })

  it('refunds a payment that arrives after the order expired', async () => {
    const { order } = await onlineOrder()
    await expireNow(order.public_id)
    await request(app).get(`/api/orders/${order.public_id}`).expect(200) // triggers expiry
    const paid = paidResponse(order.checkout.providerOrderId)
    const { body } = await request(app).post('/api/payments/verify').send(paid).expect(200)
    assert.equal(body.status, 'refunded')
    assert.deepEqual(gateway.calls.refund.at(-1), { paymentId: paid.razorpay_payment_id, amountCents: order.total_cents })
    assert.equal((await request(app).get(`/api/orders/${order.public_id}`)).body.payment.status, 'refunded')
  })
})

describe('webhook', () => {
  const event = (providerOrderId, paymentId = `pay_${randomUUID().slice(0, 8)}`) =>
    JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: paymentId, order_id: providerOrderId, method: 'card' } } } })

  it('confirms the order even if the browser never reported back', async () => {
    const { order } = await onlineOrder()
    const raw = event(order.checkout.providerOrderId)
    await request(app).post('/api/payments/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', 'bad').send(raw).expect(400)
    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', sign(WEBHOOK_SECRET, raw))
      .send(raw)
      .expect(200)
    const { body } = await request(app).get(`/api/orders/${order.public_id}`)
    assert.equal(body.status, 'confirmed')
    assert.equal(body.payment.method, 'card')

    // Razorpay retries: the same event again changes nothing.
    await request(app).post('/api/payments/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', sign(WEBHOOK_SECRET, raw)).send(raw).expect(200)
  })

  it('is off without a webhook secret', async () => {
    const noHook = { ...fakeGateway(), webhookEnabled: false }
    const app2 = createApp({ getAiClient: () => null, mailer: null, paymentGateway: noHook })
    await request(app2).post('/api/payments/webhook').set('Content-Type', 'application/json').send('{}').expect(404)
  })
})
