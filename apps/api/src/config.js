import 'dotenv/config'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { z } from 'zod'

// Also read apps/.env (shared local secrets, e.g. GROQ_API_KEY). dotenv never
// overrides a variable that is already set, so apps/api/.env and real
// environment variables (Vercel) win. Tests skip it so they never use a real key.
if (process.env.NODE_ENV !== 'test') {
  dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true })
}

// All environment access goes through this module. If a required variable is
// missing or malformed the process exits at boot with a clear message, instead
// of failing later on the first request that happens to need it.
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().url(),
  // Comma-separated list of allowed browser origins. Empty = same-origin only
  // (the production setup, where nginx serves the web app and proxies /api).
  WEB_ORIGIN: z.string().default(''),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  // Behind a reverse proxy (nginx, Render), trust X-Forwarded-For so rate
  // limiting sees the real client IP instead of the proxy's.
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  // AI features are OPTIONAL. Without a key the app runs exactly as before:
  // the assistant endpoints answer 503 and the web hides the chat button.
  GROQ_API_KEY: z.string().trim().optional().transform((v) => v || undefined),
  // Must be a Groq model that supports tool use. gpt-oss-120b is the strongest
  // at calling tools; openai/gpt-oss-20b is faster with higher free limits.
  AI_MODEL: z.string().trim().default('openai/gpt-oss-120b'),
  // Shared secret for /api/admin/*. Unset = the admin API does not exist (404).
  // Long and random: it is the only thing standing between the internet and
  // your inventory numbers. Generate one with: openssl rand -hex 24
  ADMIN_TOKEN: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || undefined)
    .refine((v) => v === undefined || v.length >= 24, 'must be at least 24 characters'),
})

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  console.error('Invalid environment configuration:')
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join('.')}: ${issue.message}`)
  }
  process.exit(1)
}

const env = parsed.data

export const config = {
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  port: env.PORT,
  databaseUrl: env.DATABASE_URL,
  dbPoolMax: env.DB_POOL_MAX,
  webOrigins: env.WEB_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean),
  trustProxy: env.TRUST_PROXY,
  groqApiKey: env.GROQ_API_KEY,
  aiModel: env.AI_MODEL,
  adminToken: env.ADMIN_TOKEN,
}
