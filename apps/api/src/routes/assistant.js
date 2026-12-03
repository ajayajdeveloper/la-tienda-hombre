import { Router } from 'express'
import { z } from 'zod'
import { config } from '../config.js'
import { HttpError } from '../lib/httpError.js'
import { validate } from '../lib/validate.js'
import { assistantLimiter } from '../middleware/rateLimits.js'
import { askShopper } from '../ai/shopperAgent.js'
import { describeAiError } from '../ai/runAgent.js'
import { chatMessages } from '../ai/chatSchema.js'

const chatBody = z.object({ messages: chatMessages })

/** getClient: returns a Groq client, or null when AI is not configured. */
export function assistantRouter({ getClient }) {
  const router = Router()

  // The web asks once whether to show the chat button at all.
  router.get('/status', (req, res) => {
    res.set('Cache-Control', 'public, max-age=300')
    res.json({ enabled: Boolean(getClient()) })
  })

  router.post('/chat', assistantLimiter, async (req, res) => {
    const client = getClient()
    if (!client) throw new HttpError(503, 'The assistant is not configured.')
    const { messages } = validate(chatBody, req.body)

    try {
      const result = await askShopper({ client, model: config.aiModel, messages })
      // Token counts only, never message text: enough to watch cost without
      // storing what shoppers typed.
      if (!config.isTest) console.log(`[assistant] turns=${result.turns} tools=${result.toolCalls.length} in=${result.usage.inputTokens} out=${result.usage.outputTokens} cached=${result.usage.cachedTokens} stop=${result.stopReason}`)
      res.json({ reply: result.text, toolsUsed: result.toolCalls.map((c) => c.name) })
    } catch (err) {
      const mapped = describeAiError(err)
      if (!mapped) throw err
      console.error('[assistant]', err.status ?? '', err.message)
      throw new HttpError(mapped.status, mapped.message)
    }
  })

  return router
}
