import { pool } from '../db/pool.js'

// Open models sometimes invent products. Every /products/<slug> link in a
// reply is checked against the catalogue before anyone sees it: a link to a
// product that doesn't exist becomes plain text, and the reply gets a warning.
// This catches invented products that come with a link; a made-up name
// WITHOUT a link can't be caught this way, which is why the prompts insist on
// linking every product.
const PRODUCT_LINK = /\[([^\]]+)\]\(\/products\/([a-z0-9-]+)\/?\)/g

export async function verifyProductLinks(text) {
  const slugs = [...new Set([...text.matchAll(PRODUCT_LINK)].map((m) => m[2]))]
  if (!slugs.length) return { text, unknownProducts: [] }

  const { rows } = await pool.query('SELECT slug FROM products WHERE slug = ANY($1::text[]) AND is_active', [slugs])
  const known = new Set(rows.map((r) => r.slug))
  const unknownProducts = slugs.filter((slug) => !known.has(slug))
  if (!unknownProducts.length) return { text, unknownProducts }

  const cleaned = text.replace(PRODUCT_LINK, (whole, name, slug) => (known.has(slug) ? whole : `${name} (not found in our catalogue)`))
  return {
    text: `${cleaned}\n\n_Note: ${unknownProducts.length} product${unknownProducts.length > 1 ? 's' : ''} above could not be found in the catalogue; double-check before acting on ${unknownProducts.length > 1 ? 'them' : 'it'}._`,
    unknownProducts,
  }
}
