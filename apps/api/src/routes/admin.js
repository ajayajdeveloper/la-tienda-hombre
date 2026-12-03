import { Router } from 'express'
import { z } from 'zod'
import { config } from '../config.js'
import { HttpError } from '../lib/httpError.js'
import { validate } from '../lib/validate.js'
import { requireAdmin } from '../middleware/adminAuth.js'
import { analystLimiter } from '../middleware/rateLimits.js'
import { inventoryReport } from '../services/inventory.js'
import { askInventoryAnalyst } from '../ai/inventoryAgent.js'
import { describeAiError } from '../ai/runAgent.js'
import { chatMessages } from '../ai/chatSchema.js'

const reportQuery = z.object({
  days: z.coerce.number().int().min(7).max(365).default(30),
  lowStock: z.coerce.number().int().min(0).max(100).default(5),
})

const analystBody = z.object({
  // The recent chat, same shape as the shopping assistant's.
  messages: chatMessages,
  // The same sales period the dashboard is showing.
  days: z.coerce.number().int().min(7).max(365).default(30),
})

export function adminRouter({ getClient, adminToken = config.adminToken }) {
  const router = Router()
  router.use(requireAdmin(adminToken))

  // Plain numbers, no AI: the dashboard tables. Free and instant.
  router.get('/inventory', async (req, res) => {
    const { days, lowStock } = validate(reportQuery, req.query)
    res.json(await inventoryReport({ days, lowStock }))
  })

  // The AI analyst: a chat about the same numbers. Each question gets a fresh
  // snapshot, plus a stock lookup tool for specific products.
  router.post('/inventory/analyst', analystLimiter, async (req, res) => {
    const client = getClient()
    if (!client) throw new HttpError(503, 'AI is not configured: set GROQ_API_KEY.')
    const { messages, days } = validate(analystBody, req.body ?? {})

    try {
      const result = await askInventoryAnalyst({ client, model: config.aiModel, messages, days })
      res.json({
        reply: result.text,
        days,
        usage: result.usage,
        stopReason: result.stopReason,
        toolsUsed: result.toolCalls.map((c) => c.name),
        unknownProducts: result.unknownProducts,
      })
    } catch (err) {
      const mapped = describeAiError(err)
      if (!mapped) throw err
      console.error('[analyst]', err.status ?? '', err.message)
      throw new HttpError(mapped.status, mapped.message)
    }
  })

  return router
}
