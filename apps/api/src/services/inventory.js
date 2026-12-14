// Inventory numbers for the admin dashboard and the inventory analyst agent.
//
// Design rule: SQL does the arithmetic, the AI does the judgement. Every
// number the analyst quotes comes from one of these queries, so it can be
// checked against the dashboard table it sits next to. The model never adds
// up stock itself.
//
// "Sold in the period" counts order lines from real sales: not cancelled, not
// online orders still waiting for payment, and not ones that expired unpaid.
// `sold_count` on products is the lifetime counter (seeded for demo data).
import { pool } from '../db/pool.js'

export const DEFAULTS = { days: 30, lowStock: 5, limit: 15 }

// Units sold per variant in the last `days` days. Reused as a CTE below.
const SALES_CTE = `
  sales AS (
    SELECT oi.product_variant_id AS variant_id,
           sum(oi.quantity)::int AS units,
           sum(oi.quantity * oi.unit_price_cents)::bigint AS revenue_cents
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.status IN ('pending', 'confirmed', 'shipped', 'delivered') AND o.created_at >= now() - make_interval(days => $1::int)
    GROUP BY oi.product_variant_id
  )`

// Shoppers waiting on a "notify me when it's back" request.
const WAITING_CTE = `
  waiting AS (
    SELECT variant_id, count(*)::int AS people
    FROM stock_notifications WHERE notified_at IS NULL
    GROUP BY variant_id
  )`

export async function overview({ days = DEFAULTS.days, lowStock = DEFAULTS.lowStock } = {}) {
  const { rows: [row] } = await pool.query(
    `WITH ${SALES_CTE}, ${WAITING_CTE}
     SELECT count(DISTINCT p.id)::int AS active_products,
            count(v.id)::int AS variants,
            COALESCE(sum(v.stock_quantity), 0)::int AS units_in_stock,
            COALESCE(sum(v.stock_quantity::bigint * p.base_price_cents), 0)::bigint AS stock_value_cents,
            count(*) FILTER (WHERE v.stock_quantity = 0)::int AS sold_out_variants,
            count(*) FILTER (WHERE v.stock_quantity BETWEEN 1 AND $2)::int AS low_stock_variants,
            count(DISTINCT p.id) FILTER (WHERE NOT EXISTS (
              SELECT 1 FROM product_variants v2 WHERE v2.product_id = p.id AND v2.stock_quantity > 0
            ))::int AS fully_sold_out_products,
            COALESCE(sum(s.units), 0)::int AS units_sold_in_period,
            COALESCE(sum(s.revenue_cents), 0)::bigint AS revenue_in_period_cents,
            COALESCE(sum(w.people), 0)::int AS shoppers_waiting_for_restock
     FROM products p
     JOIN product_variants v ON v.product_id = p.id
     LEFT JOIN sales s ON s.variant_id = v.id
     LEFT JOIN waiting w ON w.variant_id = v.id
     WHERE p.is_active`,
    [days, lowStock]
  )
  const { rows: [orders] } = await pool.query(
    `SELECT count(*)::int AS orders_in_period
     FROM orders WHERE status IN ('pending', 'confirmed', 'shipped', 'delivered') AND created_at >= now() - make_interval(days => $1::int)`,
    [days]
  )
  return { period_days: days, low_stock_threshold: lowStock, ...row, ...orders }
}

/**
 * Variants that need attention, most urgent first: sold out while people are
 * waiting, then the fewest days of stock left at the current sales rate, then
 * the lowest stock.
 */
export async function stockRisks({ days = DEFAULTS.days, lowStock = DEFAULTS.lowStock, limit = DEFAULTS.limit } = {}) {
  const { rows } = await pool.query(
    `WITH ${SALES_CTE}, ${WAITING_CTE},
     rated AS (
       SELECT p.name AS product, p.slug, v.sku, v.size, v.color, v.stock_quantity AS stock,
              COALESCE(s.units, 0) AS sold_in_period,
              round(COALESCE(s.units, 0)::numeric / $1, 2)::float AS units_per_day,
              COALESCE(w.people, 0) AS waiting,
              p.sold_count AS lifetime_sold
       FROM products p
       JOIN product_variants v ON v.product_id = p.id
       LEFT JOIN sales s ON s.variant_id = v.id
       LEFT JOIN waiting w ON w.variant_id = v.id
       WHERE p.is_active
     )
     SELECT *,
            CASE WHEN stock = 0 THEN 0
                 WHEN units_per_day > 0 THEN round((stock / units_per_day)::numeric, 1)::float END AS days_of_cover
     FROM rated
     WHERE stock <= $2 OR waiting > 0 OR (units_per_day > 0 AND stock / units_per_day < 14)
     -- Sold out counts as 0 days left, even if nothing sold in the period;
     -- among equals, the more popular product comes first.
     ORDER BY (stock = 0 AND waiting > 0) DESC,
              CASE WHEN stock = 0 THEN 0 WHEN units_per_day > 0 THEN stock / units_per_day END ASC NULLS LAST,
              stock ASC, lifetime_sold DESC
     LIMIT $3`,
    [days, lowStock, limit]
  )
  return rows
}

export async function topSellers({ days = DEFAULTS.days, limit = DEFAULTS.limit } = {}) {
  const { rows } = await pool.query(
    `WITH ${SALES_CTE}
     SELECT p.name AS product, p.slug, c.name AS category,
            COALESCE(sum(s.units), 0)::int AS sold_in_period,
            COALESCE(sum(s.revenue_cents), 0)::bigint AS revenue_in_period_cents,
            p.sold_count AS lifetime_sold,
            sum(v.stock_quantity)::int AS stock
     FROM products p
     JOIN categories c ON c.id = p.category_id
     JOIN product_variants v ON v.product_id = p.id
     LEFT JOIN sales s ON s.variant_id = v.id
     WHERE p.is_active
     GROUP BY p.id, c.name
     ORDER BY sold_in_period DESC, lifetime_sold DESC
     LIMIT $2`,
    [days, limit]
  )
  return rows
}

/** In stock but not selling: money tied up on the shelf, biggest first. */
export async function slowMovers({ days = DEFAULTS.days, limit = DEFAULTS.limit } = {}) {
  const { rows } = await pool.query(
    `WITH ${SALES_CTE}
     SELECT p.name AS product, p.slug, c.name AS category,
            sum(v.stock_quantity)::int AS stock,
            sum(v.stock_quantity::bigint * p.base_price_cents)::bigint AS stock_value_cents,
            COALESCE(sum(s.units), 0)::int AS sold_in_period,
            p.sold_count AS lifetime_sold,
            (p.compare_at_price_cents > p.base_price_cents) AS already_discounted,
            (current_date - p.created_at::date) AS days_listed
     FROM products p
     JOIN categories c ON c.id = p.category_id
     JOIN product_variants v ON v.product_id = p.id
     LEFT JOIN sales s ON s.variant_id = v.id
     WHERE p.is_active
     GROUP BY p.id, c.name
     HAVING sum(v.stock_quantity) > 0
     ORDER BY sold_in_period ASC, lifetime_sold ASC, stock_value_cents DESC
     LIMIT $2`,
    [days, limit]
  )
  return rows
}

/** Per top-level category (Shirts, T-Shirts, Bottoms, Winterwear). */
export async function categoryBreakdown({ days = DEFAULTS.days } = {}) {
  const { rows } = await pool.query(
    `WITH ${SALES_CTE}
     SELECT COALESCE(parent.name, c.name) AS category,
            count(DISTINCT p.id)::int AS products,
            sum(v.stock_quantity)::int AS stock,
            sum(v.stock_quantity::bigint * p.base_price_cents)::bigint AS stock_value_cents,
            count(*) FILTER (WHERE v.stock_quantity = 0)::int AS sold_out_variants,
            COALESCE(sum(s.units), 0)::int AS sold_in_period
     FROM products p
     JOIN categories c ON c.id = p.category_id
     LEFT JOIN categories parent ON parent.id = c.parent_id
     JOIN product_variants v ON v.product_id = p.id
     LEFT JOIN sales s ON s.variant_id = v.id
     WHERE p.is_active
     GROUP BY COALESCE(parent.name, c.name)
     ORDER BY stock_value_cents DESC`,
    [days]
  )
  return rows
}

/**
 * Every size and colour of the products matching `query` (name, category or
 * parent category, e.g. "hoodie", "linen", "winterwear"), with stock, recent
 * sales and waiting shoppers. Used by the analyst chat for questions the
 * top-N snapshot can't answer, like "hoodie availability?".
 */
export async function stockLookup({ query, days = DEFAULTS.days, limit = 6 }) {
  // "hoodies" should match "Hoodie": also try the word without a trailing s.
  const words = [query.trim(), query.trim().replace(/s$/i, '')].map((w) => `%${w.replace(/[%_\\]/g, '\\$&')}%`)
  const { rows } = await pool.query(
    `WITH ${SALES_CTE}, ${WAITING_CTE},
     matched AS (
       SELECT p.id, p.name, p.slug, COALESCE(parent.name || ' > ', '') || c.name AS category, p.sold_count
       FROM products p
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN categories parent ON parent.id = c.parent_id
       WHERE p.is_active AND (p.name ILIKE ANY($2) OR c.name ILIKE ANY($2) OR parent.name ILIKE ANY($2))
       ORDER BY p.sold_count DESC
       LIMIT $3
     )
     SELECT m.name AS product, m.slug, m.category,
            sum(v.stock_quantity)::int AS total_stock,
            count(*) FILTER (WHERE v.stock_quantity = 0)::int AS sold_out_variants,
            count(*)::int AS variants,
            COALESCE(sum(s.units), 0)::int AS sold_in_period,
            json_agg(json_build_object(
              'size', v.size, 'color', v.color, 'stock', v.stock_quantity,
              'sold_in_period', COALESCE(s.units, 0), 'waiting', COALESCE(w.people, 0)
            ) ORDER BY v.color, v.size) AS by_variant
     FROM matched m
     JOIN product_variants v ON v.product_id = m.id
     LEFT JOIN sales s ON s.variant_id = v.id
     LEFT JOIN waiting w ON w.variant_id = v.id
     GROUP BY m.id, m.name, m.slug, m.category, m.sold_count
     ORDER BY m.sold_count DESC`,
    [days, words, limit]
  )
  return rows
}

/** Everything the dashboard shows, in one call. */
export async function inventoryReport(options = {}) {
  const [summary, risks, sellers, slow, categories] = await Promise.all([
    overview(options),
    stockRisks(options),
    topSellers(options),
    slowMovers(options),
    categoryBreakdown(options),
  ])
  return { overview: summary, risks, topSellers: sellers, slowMovers: slow, categories }
}
