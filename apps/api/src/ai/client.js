import Groq from 'groq-sdk'
import { config } from '../config.js'

// One client per process, created only if a key is configured. Returning null
// (instead of throwing) is what lets the shop run normally without AI.
let client
export function defaultAiClient() {
  if (!config.groqApiKey) return null
  // maxRetries: the SDK already retries 429/5xx with backoff; 2 retries keeps a
  // shopper's worst-case wait reasonable. timeout is in milliseconds.
  client ??= new Groq({ apiKey: config.groqApiKey, maxRetries: 2, timeout: 60_000 })
  return client
}
