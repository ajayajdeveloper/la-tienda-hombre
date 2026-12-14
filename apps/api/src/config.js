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
  // Customer sign-in emails a one-time code through Gmail (free, ~500/day).
  // MAIL_APP_PASSWORD is a Gmail *app password* (Google Account -> Security ->
  // 2-Step Verification -> App passwords), never the account's real password.
  // Unset: in development codes are printed to the API console instead; in
  // production sign-in is switched off (the shop still works for guests).
  MAIL_USER: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || undefined)
    .refine((v) => v === undefined || z.string().email().safeParse(v).success, 'must be an email address'),
  MAIL_APP_PASSWORD: z
    .string()
    .optional()
    // Google shows app passwords in groups ("abcd efgh ijkl mnop"); spaces are not part of it.
    .transform((v) => v?.replace(/\s+/g, '') || undefined),
  // Online payments. Both keys or neither: without them checkout offers cash
  // on delivery only. Use TEST keys (rzp_test_...) unless the business has
  // finished Razorpay's KYC. The secret never leaves the server.
  RAZORPAY_KEY_ID: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || undefined)
    .refine((v) => v === undefined || /^rzp_(test|live)_\w+$/.test(v), 'must look like rzp_test_...'),
  RAZORPAY_KEY_SECRET: z.string().trim().optional().transform((v) => v || undefined),
  // Set when a webhook is configured in the Razorpay dashboard (its own secret,
  // not the key secret). Without it the webhook endpoint is off.
  RAZORPAY_WEBHOOK_SECRET: z.string().trim().optional().transform((v) => v || undefined),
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
  razorpay:
    env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET
      ? { keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET, webhookSecret: env.RAZORPAY_WEBHOOK_SECRET }
      : null,
  mail: env.MAIL_USER && env.MAIL_APP_PASSWORD ? { user: env.MAIL_USER, pass: env.MAIL_APP_PASSWORD } : null,
}
