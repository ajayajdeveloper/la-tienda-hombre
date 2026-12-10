// What a signed-in shopper can see and do with their own data.
//
// Every query here filters by the user id from the SESSION (req.user), never
// by an id sent in the request, so one shopper can never reach another's data.
import { pool, withTransaction } from '../db/pool.js'

export async function updateProfile(userId, { name, phone }) {
  const { rows: [user] } = await pool.query(
    `UPDATE users SET name = COALESCE($2, name), phone = COALESCE($3, phone)
     WHERE id = $1 RETURNING id, email, name, phone, created_at`,
    [userId, name ?? null, phone ?? null]
  )
  return user
}

export async function listOrders(userId) {
  const { rows } = await pool.query(
    `SELECT o.public_id, o.status, o.created_at, o.total_cents,
            COALESCE(sum(oi.quantity), 0)::int AS items,
            (array_agg(oi.product_name ORDER BY oi.id))[1] AS first_item
     FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
     WHERE o.user_id = $1
     GROUP BY o.id
     ORDER BY o.created_at DESC
     LIMIT 50`,
    [userId]
  )
  return rows
}

export async function getWishlist(userId) {
  const { rows } = await pool.query(
    'SELECT product_id FROM wishlist_items WHERE user_id = $1 ORDER BY added_at DESC',
    [userId]
  )
  return rows.map((r) => r.product_id)
}

/** Replace the whole wishlist (the browser sends its full list, newest first). */
export async function setWishlist(userId, productIds) {
  return withTransaction(async (client) => {
    await client.query('DELETE FROM wishlist_items WHERE user_id = $1', [userId])
    // Unknown or inactive product ids are dropped instead of failing the save.
    // added_at counts down so the stored order matches the list's order.
    await client.query(
      `INSERT INTO wishlist_items (user_id, product_id, added_at)
       SELECT $1, p.id, now() - (ids.ord * interval '1 second')
       FROM unnest($2::int[]) WITH ORDINALITY AS ids(id, ord)
       JOIN products p ON p.id = ids.id AND p.is_active
       ON CONFLICT DO NOTHING`,
      [userId, productIds]
    )
    const { rows } = await client.query(
      'SELECT product_id FROM wishlist_items WHERE user_id = $1 ORDER BY added_at DESC',
      [userId]
    )
    return rows.map((r) => r.product_id)
  })
}

/**
 * "Download my data" (DPDP Act: the right to access). Everything we hold that
 * is linked to this person, in one JSON file.
 */
export async function exportData(user) {
  const { rows: orders } = await pool.query(
    `SELECT o.public_id, o.created_at, o.status, o.customer_name, o.customer_email, o.customer_phone,
            o.shipping_address, o.pincode, o.payment_method, o.coupon_code,
            o.subtotal_cents, o.discount_cents, o.shipping_cents, o.total_cents,
            COALESCE(json_agg(json_build_object(
              'product', oi.product_name, 'size', oi.size, 'color', oi.color,
              'quantity', oi.quantity, 'unit_price_cents', oi.unit_price_cents
            ) ORDER BY oi.id) FILTER (WHERE oi.id IS NOT NULL), '[]') AS items
     FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
     WHERE o.user_id = $1
     GROUP BY o.id ORDER BY o.created_at`,
    [user.id]
  )
  const { rows: wishlist } = await pool.query(
    `SELECT p.name, p.slug, w.added_at FROM wishlist_items w JOIN products p ON p.id = w.product_id
     WHERE w.user_id = $1 ORDER BY w.added_at DESC`,
    [user.id]
  )
  const { rows: notifications } = await pool.query(
    `SELECT p.name AS product, v.size, v.color, n.created_at, n.notified_at
     FROM stock_notifications n
     JOIN product_variants v ON v.id = n.variant_id JOIN products p ON p.id = v.product_id
     WHERE lower(n.email) = lower($1)`,
    [user.email]
  )
  const { rows: [account] } = await pool.query(
    'SELECT email, name, phone, created_at, last_login_at, privacy_accepted_at FROM users WHERE id = $1',
    [user.id]
  )
  const { rows: [{ active_sessions }] } = await pool.query(
    'SELECT count(*)::int AS active_sessions FROM sessions WHERE user_id = $1 AND expires_at > now()',
    [user.id]
  )
  return {
    exported_at: new Date().toISOString(),
    note: 'Money is in paise (1/100 of a rupee). Reviews are not linked to accounts, so they are not included.',
    account: { ...account, active_sessions },
    orders,
    wishlist,
    back_in_stock_requests: notifications,
  }
}

/**
 * Delete the account (DPDP Act: the right to erasure).
 * - users row: deleted; sessions and wishlist go with it (ON DELETE CASCADE).
 * - orders (the account's, and guest orders placed with the same email): KEPT, because stock counts, sales figures and accounting depend
 *   on them, but every personal detail on them is erased. What remains is an
 *   anonymous record: what was bought, when, and for how much.
 * - back-in-stock requests and pending login codes for the email: deleted.
 */
export async function deleteAccount(user) {
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE orders
       SET customer_name = 'Deleted customer', customer_email = '', customer_phone = '',
           shipping_address = '', pincode = '', user_id = NULL
       WHERE user_id = $1 OR (user_id IS NULL AND lower(customer_email) = lower($2))`,
      [user.id, user.email]
    )
    await client.query('DELETE FROM stock_notifications WHERE lower(email) = lower($1)', [user.email])
    await client.query('DELETE FROM login_codes WHERE lower(email) = lower($1)', [user.email])
    await client.query('DELETE FROM users WHERE id = $1', [user.id])
  })
}
