// The inventory analyst: a chat for the store owner about stock and sales.
//
// Admin-only (the route checks ADMIN_TOKEN). Read-only: the analyst
// RECOMMENDS; a person decides and changes stock.
//
// Design, from two real runs:
// 1. A free-roaming agent that chose its own tools skipped the slow-movers
//    tool and then invented two products to fill that section. So the code
//    always fetches the dashboard snapshot itself and puts ALL of it in the
//    instructions: nothing a report needs is missing.
// 2. The snapshot holds only the top rows of each list. Asked "hoodie
//    availability?", the model saw 4 sold-out hoodie rows and concluded every
//    hoodie was sold out (25 of 30 variants were in stock). So for questions
//    about specific products there is one tool, find_stock, that returns every
//    size and colour. The prompt says the snapshot is partial.
// Product links in every answer are checked against the catalogue.
import { z } from 'zod'
import { inventoryReport, stockLookup } from '../services/inventory.js'
import { runAgent } from './runAgent.js'
import { verifyProductLinks } from './verifyLinks.js'

const LOW_STOCK = 5 // same threshold as the dashboard's low-stock tile
const rupees = (cents) => Math.round(Number(cents) / 100)

// Money comes back from SQL in paise ("cents"); the model reads rupees.
function inRupees(row) {
  const out = {}
  for (const [key, value] of Object.entries(row)) {
    if (key.endsWith('_cents')) out[key.replace(/_cents$/, '_rupees')] = rupees(value)
    else out[key] = value
  }
  return out
}

// Lists go to the model as { columns, rows } instead of an array of objects:
// the same data without repeating every key on every row. That roughly halves
// the snapshot, which matters because it is sent with every model call and the
// free tier allows 8,000 tokens a minute.
function asTable(rows, omit = []) {
  const columns = Object.keys(rows[0] ?? {}).filter((c) => !omit.includes(c))
  return { columns, rows: rows.map((row) => columns.map((c) => row[c])) }
}

/** The data the analyst sees, built from the same queries as the dashboard tables. */
export async function inventorySnapshot({ days = 30, limit = 10 } = {}) {
  const report = await inventoryReport({ days, limit })
  return {
    period_days: days,
    overview: inRupees(report.overview),
    needs_attention: asTable(report.risks.map(inRupees), ['sku']),
    top_sellers: asTable(report.topSellers.map(inRupees)),
    slow_movers: asTable(report.slowMovers.map(inRupees)),
    by_category: asTable(report.categories.map(inRupees)),
  }
}

const findStock = (days) => ({
  name: 'find_stock',
  description:
    'Every size and colour of the products whose name or category matches `query`, with stock, sales in the period and ' +
    'shoppers waiting. Use it for any question about a specific product, garment type or category ("hoodies", "linen", ' +
    '"Everyday Crew Tee", "winterwear"). The snapshot only has the top rows of each list, so never judge a product\'s ' +
    'availability from the snapshot alone.',
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'One product name or garment word, e.g. "hoodie", "chinos", "Pure Linen Shirt".' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  schema: z.object({ query: z.string().trim().min(2).max(60) }),
  async run({ query }) {
    const products = await stockLookup({ query, days })
    if (!products.length) return { period_days: days, products: [], note: `No product matches "${query}".` }
    // In a real run the model scanned the variant rows and called a size with
    // 3 left "sold out". Ready-made lists leave nothing to misread.
    const label = (v) => `${v.size} ${v.color}`
    return {
      period_days: days,
      products: products.map((p) => ({
        ...p,
        sold_out: p.by_variant.filter((v) => v.stock === 0).map(label),
        low_stock: p.by_variant.filter((v) => v.stock > 0 && v.stock <= LOW_STOCK).map((v) => `${label(v)}: ${v.stock} left`),
      })),
    }
  },
})

export const INVENTORY_SYSTEM = `You are the inventory analyst for La Tienda Hombre, a small online menswear store in India. You are chatting with the store owner: busy, not a data analyst. Turn the numbers into clear decisions.

You have:
- The snapshot below (JSON; each list is {columns, rows}): overview (store totals), needs_attention (the most urgent sold-out or low variants only; days_of_cover is stock divided by recent daily sales, 0 when sold out, null when nothing sold recently; waiting = shoppers who asked to be told when it is back), top_sellers, slow_movers (in stock, selling least, with the money tied up), by_category. Each list holds only its top rows.
- The find_stock tool: every size and colour of matching products, with ready-made sold_out and low_stock lists (quote those lists; don't re-derive them from by_variant). Call it before answering about a specific product, garment type or category. Absence from needs_attention does NOT mean in stock, and presence there does NOT mean the whole product is sold out.

Rules:
- Use ONLY products and numbers from the snapshot or find_stock. Never mention a product that is not in them.
- Give only reasons the data shows (stock, sales in the period, waiting shoppers, lifetime_sold rank of a PRODUCT). The data has no popularity by colour or size and no customer requests beyond "waiting": never claim those.
- Don't compute new totals beyond simple counts of rows you were given. If you estimate something, say so and show the simple reasoning.
- sold_in_period and units_per_day are the only sales rates. lifetime_sold has no start date: it is only a RANKING of popularity, never a daily or weekly rate.
- When there are few or no orders in the period, say so plainly, and don't give exact reorder quantities: say what to reorder first and that the quantity is the owner's call.
- Shoppers waiting for a sold-out variant are the clearest restock signal; mention the count.
- Money in Indian format: ₹1,49,93,633 or ₹1.5 crore, ₹5,03,820 or ₹5 lakh. Never "M" or "million".
- Link each product the first time it appears, name as link text and its slug: [Pure Linen Shirt](/products/pure-linen-shirt).
- Markdown only: "## " headings (plain, never wrapped in **), "- " bullets, simple pipe tables, **bold**, product links.

Answer the question asked, briefly (under 200 words unless a table needs more), and in the conversation's context. When asked for the full report, use these sections, under 350 words in all:
## Summary — two or three sentences: overall health and the single most important action.
## Restock now — the most urgent variants: product, size, colour, units left, why.
## Watch list — items getting low or selling fast.
## Slow movers — stock not selling, value tied up, a suggested action (markdown %, bundle, feature it).
## Notes — data limits and assumptions, one or two bullets.`

/** messages: the recent chat, [{role:'user'|'assistant', content}], ending with the owner's question. */
export async function askInventoryAnalyst({ client, model, messages, days = 30 }) {
  // Rebuilt on every question, so answers always reflect current stock.
  const snapshot = await inventorySnapshot({ days })
  const result = await runAgent({
    client,
    model,
    system: `${INVENTORY_SYSTEM}\n\nInventory snapshot (sales period: last ${days} days):\n${JSON.stringify(snapshot)}`,
    tools: [findStock(days)],
    messages,
    effort: 'low',
    // Groq counts max_completion_tokens against the per-minute token limit
    // BEFORE the request runs (a 6000 cap made a report wait 942s on the free
    // tier). 2000 covers a 350-word report plus the model's hidden reasoning.
    maxTokens: 2000,
    // One lookup round (possibly several lookups at once), then the answer.
    maxTurns: 3,
  })
  return { ...result, ...(await verifyProductLinks(result.text)) }
}
