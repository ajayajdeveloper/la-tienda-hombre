// Try the REAL agents against your local database (uses GROQ_API_KEY from
// apps/.env or apps/api/.env; free tier, but it counts against your limits).
//
//   npm run ai:try -w apps/api
//   npm run ai:try -w apps/api -- "Do you have black jeans in 32?"
//
// Prints each answer, the tools the agent called, and the token counts, so you
// can judge answer quality before turning the feature on in production.
import { config } from '../src/config.js'
import { pool } from '../src/db/pool.js'
import { defaultAiClient } from '../src/ai/client.js'
import { askShopper } from '../src/ai/shopperAgent.js'
import { askInventoryAnalyst } from '../src/ai/inventoryAgent.js'

const client = defaultAiClient()
if (!client) {
  console.error('Set GROQ_API_KEY first (in apps/.env or apps/api/.env).')
  process.exit(1)
}

const questions = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['Linen shirts under 2000 in size M?', 'How long to deliver to 110001, and can I pay cash?', 'Write me a poem about the ocean']

function show(label, result, ms) {
  console.log(`\n=== ${label}\n${result.text}`)
  console.log(`--- tools: ${result.toolCalls.map((c) => c.name + (c.error ? '(error)' : '')).join(', ') || 'none'} | turns ${result.turns} | in ${result.usage.inputTokens} (cached ${result.usage.cachedTokens}) out ${result.usage.outputTokens} | ${(ms / 1000).toFixed(1)}s | model ${config.aiModel}`)
}

try {
  for (const q of questions) {
    const started = Date.now()
    show(`Shopper: ${q}`, await askShopper({ client, model: config.aiModel, messages: [{ role: 'user', content: q }] }), Date.now() - started)
  }
  for (const q of ['Write this week’s inventory report.', 'Hoodie availability?']) {
    const t0 = Date.now()
    show(`Inventory analyst: ${q}`, await askInventoryAnalyst({ client, model: config.aiModel, messages: [{ role: 'user', content: q }], days: 7 }), Date.now() - t0)
  }
} finally {
  await pool.end()
}
