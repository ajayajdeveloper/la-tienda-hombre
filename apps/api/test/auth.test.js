// Sign-in, sessions and the account's own data. A fake mailer records each
// email so the test can read the code, exactly as a shopper reads their inbox.
import './setup.js'
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { orderBody, pool, resetDatabase, variantWithStock } from './helpers.js'

before(resetDatabase)
after(() => pool.end())

function fakeMailer() {
  const sent = []
  return { sent, async send(mail) { sent.push(mail) }, lastCode: () => sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1] }
}

const mailer = fakeMailer()
const app = createApp({ getAiClient: () => null, mailer })
let n = 0
const newEmail = () => `shopper${++n}-${randomUUID().slice(0, 6)}@example.com`

/** Sign in through the real flow; returns a supertest agent that keeps the cookie. */
async function signIn(email = newEmail()) {
  const agent = request.agent(app)
  await agent.post('/api/auth/request-code').send({ email }).expect(200)
  const { body } = await agent.post('/api/auth/verify').send({ email, code: mailer.lastCode(), consent: true }).expect(200)
  return { agent, email, user: body.user }
}

async function placeOrder(client, email) {
  const v = await variantWithStock(2)
  return client
    .post('/api/orders')
    .set('Idempotency-Key', randomUUID())
    .send(orderBody([{ variantId: v.id, quantity: 1 }], { customer: { ...orderBody([]).customer, email } }))
    .expect(201)
}

describe('sign-in codes', () => {
  it('reports whether sign-in is available, and is off without a mailer', async () => {
    const { body } = await request(app).get('/api/auth/me').expect(200)
    assert.deepEqual(body, { user: null, signInEnabled: true })

    const off = createApp({ getAiClient: () => null, mailer: null })
    assert.equal((await request(off).get('/api/auth/me')).body.signInEnabled, false)
    await request(off).post('/api/auth/request-code').send({ email: newEmail() }).expect(503)
  })

  it('emails a 6-digit code and stores only its hash', async () => {
    const email = newEmail()
    await request(app).post('/api/auth/request-code').send({ email }).expect(200, { ok: true })
    const code = mailer.lastCode()
    assert.match(code, /^\d{6}$/)
    assert.equal(mailer.sent.at(-1).to, email)
    const { rows } = await pool.query('SELECT code_hash FROM login_codes WHERE email = $1', [email])
    assert.equal(rows.length, 1)
    assert.notEqual(rows[0].code_hash, code)
    assert.ok(!rows[0].code_hash.includes(code))
  })

  it('answers the same for every email, and stops emailing after 5 codes an hour', async () => {
    const email = newEmail()
    const before = mailer.sent.length
    for (let i = 0; i < 7; i++) await request(app).post('/api/auth/request-code').send({ email }).expect(200, { ok: true })
    assert.equal(mailer.sent.length - before, 5)
  })

  it('needs consent, rejects wrong codes, and locks the code after 5 wrong guesses', async () => {
    const email = newEmail()
    await request(app).post('/api/auth/request-code').send({ email }).expect(200)
    const code = mailer.lastCode()
    const wrong = code === '000000' ? '111111' : '000000'

    await request(app).post('/api/auth/verify').send({ email, code }).expect(400) // no consent
    for (let i = 0; i < 5; i++) await request(app).post('/api/auth/verify').send({ email, code: wrong, consent: true }).expect(400)
    // Even the right code is refused now.
    await request(app).post('/api/auth/verify').send({ email, code, consent: true }).expect(400)
  })

  it('only the newest code works, and only once', async () => {
    const email = newEmail()
    await request(app).post('/api/auth/request-code').send({ email })
    const first = mailer.lastCode()
    await request(app).post('/api/auth/request-code').send({ email })
    const second = mailer.lastCode()
    if (first !== second) await request(app).post('/api/auth/verify').send({ email, code: first, consent: true }).expect(400)
    await request(app).post('/api/auth/verify').send({ email, code: second, consent: true }).expect(200)
    await request(app).post('/api/auth/verify').send({ email, code: second, consent: true }).expect(400)
  })
})

describe('sessions', () => {
  it('sets a safe cookie, stores only its hash, and signs out', async () => {
    const email = newEmail()
    await request(app).post('/api/auth/request-code').send({ email })
    const res = await request(app).post('/api/auth/verify').send({ email, code: mailer.lastCode(), consent: true }).expect(200)
    const cookie = res.headers['set-cookie'][0]
    assert.match(cookie, /^lth_session=[\w-]{40,};/)
    for (const attr of ['HttpOnly', 'SameSite=Lax', 'Path=/api']) assert.ok(cookie.includes(attr), attr)

    const token = cookie.split(';')[0].split('=')[1]
    const { rows } = await pool.query('SELECT token_hash FROM sessions WHERE token_hash = $1', [token])
    assert.equal(rows.length, 0, 'the raw token must not be in the database')

    const me = await request(app).get('/api/auth/me').set('Cookie', `lth_session=${token}`).expect(200)
    assert.equal(me.body.user.email, email)

    await request(app).post('/api/auth/logout').set('Cookie', `lth_session=${token}`).expect(204)
    const after = await request(app).get('/api/auth/me').set('Cookie', `lth_session=${token}`).expect(200)
    assert.equal(after.body.user, null)
  })

  it('treats email case as the same account', async () => {
    const email = newEmail()
    const a = await signIn(email)
    const b = await signIn(email.toUpperCase())
    assert.equal(a.user.id, b.user.id)
  })

  it('account routes need a session', async () => {
    await request(app).get('/api/account/orders').expect(401)
    await request(app).get('/api/account/export').expect(401)
    await request(app).patch('/api/account').send({ name: 'x' }).expect(401)
  })
})

describe('the account', () => {
  it('claims guest orders after the email is verified, and links new orders', async () => {
    const email = newEmail()
    const guest = await placeOrder(request(app), email)
    // Someone else ordering with a different email: never linked.
    await placeOrder(request(app), newEmail())

    const { agent } = await signIn(email)
    const signedIn = await placeOrder(agent, email)
    const { body: orders } = await agent.get('/api/account/orders').expect(200)
    assert.deepEqual(
      orders.map((o) => o.public_id).sort(),
      [guest.body.public_id, signedIn.body.public_id].sort()
    )

    // Another account sees none of them.
    const other = await signIn()
    assert.deepEqual((await other.agent.get('/api/account/orders').expect(200)).body, [])
  })

  it('updates the profile with validation', async () => {
    const { agent } = await signIn()
    const { body } = await agent.patch('/api/account').send({ name: 'Ajay', phone: '9876543210' }).expect(200)
    assert.equal(body.user.name, 'Ajay')
    assert.equal(body.user.phone, '9876543210')
    await agent.patch('/api/account').send({ phone: '12345' }).expect(400)
    await agent.patch('/api/account').send({ email: 'x@y.com' }).expect(400) // email can't be changed here
  })

  it('syncs the wishlist and drops unknown products', async () => {
    const { agent } = await signIn()
    const { rows } = await pool.query('SELECT id FROM products WHERE is_active ORDER BY id LIMIT 2')
    const ids = [rows[1].id, rows[0].id, 999999]
    const { body } = await agent.put('/api/account/wishlist').send({ ids }).expect(200)
    assert.deepEqual(body.ids, [rows[1].id, rows[0].id])
    assert.deepEqual((await agent.get('/api/account/wishlist')).body.ids, [rows[1].id, rows[0].id])
  })

  it('exports everything linked to the account', async () => {
    const { agent, email } = await signIn()
    await placeOrder(agent, email)
    const res = await agent.get('/api/account/export').expect(200)
    assert.match(res.headers['content-disposition'], /attachment/)
    assert.equal(res.body.account.email, email)
    assert.equal(res.body.orders.length, 1)
    assert.ok(res.body.orders[0].items.length >= 1)
    assert.ok(res.body.account.privacy_accepted_at)
  })

  it('deletes the account: personal details erased from orders, sessions gone', async () => {
    const { agent, email, user } = await signIn()
    const order = await placeOrder(agent, email)
    await agent.delete('/api/account').send({ confirmEmail: 'wrong@example.com' }).expect(400)
    await agent.delete('/api/account').send({ confirmEmail: email.toUpperCase() }).expect(204)

    const { rows: [o] } = await pool.query('SELECT * FROM orders WHERE public_id = $1', [order.body.public_id])
    assert.equal(o.customer_name, 'Deleted customer')
    assert.equal(o.customer_email, '')
    assert.equal(o.customer_phone, '')
    assert.equal(o.shipping_address, '')
    assert.equal(o.user_id, null)
    assert.ok(o.total_cents > 0, 'the anonymous sale is kept')

    assert.equal((await pool.query('SELECT 1 FROM users WHERE id = $1', [user.id])).rowCount, 0)
    assert.equal((await pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [user.id])).rowCount, 0)
    assert.equal((await agent.get('/api/auth/me')).body.user, null)
  })
})
