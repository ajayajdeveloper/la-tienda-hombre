import { pool } from '../db/pool.js'

// Offers a shopper can use right now. Shared by GET /api/coupons and the
// shopping assistant, so both always describe the same offers.
export async function listActiveCoupons() {
  const { rows } = await pool.query(
    `SELECT code, description, discount_type, discount_value, max_discount_cents, min_subtotal_cents
     FROM coupons
     WHERE is_active
       AND (starts_at IS NULL OR starts_at <= now())
       AND (expires_at IS NULL OR expires_at > now())
       AND (usage_limit IS NULL OR times_used < usage_limit)
     ORDER BY min_subtotal_cents`
  )
  return rows
}
