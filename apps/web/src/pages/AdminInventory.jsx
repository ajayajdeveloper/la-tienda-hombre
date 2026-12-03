import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { errorMessage, useAskAnalystMutation, useGetInventoryQuery } from '../store/apiSlice.js'
import { useDocumentTitle } from '../lib/hooks.js'
import { formatPrice } from '../lib/format.js'
import { ErrorMessage, Skeleton } from '../components/ui/Feedback.jsx'
import Markdown from '../components/assistant/Markdown.jsx'
import { recentForApi } from '../lib/assistant.js'
import styles from './AdminInventory.module.css'

// The admin token lives in sessionStorage: it survives a refresh, is gone
// when the tab closes, and is never put in Redux or the URL.
const TOKEN_KEY = 'lth:admin-token'
const readToken = () => {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}
const writeToken = (value) => {
  try {
    if (value) sessionStorage.setItem(TOKEN_KEY, value)
    else sessionStorage.removeItem(TOKEN_KEY)
  } catch {
    // private mode: the token just won't survive a refresh
  }
}

const rupees = (value) => formatPrice(Number(value))

export default function AdminInventory() {
  useDocumentTitle('Inventory')
  const [token, setToken] = useState(readToken)

  // Search engines must not index admin pages.
  useEffect(() => {
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex'
    document.head.appendChild(meta)
    return () => meta.remove()
  }, [])

  const signOut = () => {
    writeToken('')
    setToken('')
  }

  if (!token) {
    return (
      <SignIn
        onSubmit={(value) => {
          writeToken(value)
          setToken(value)
        }}
      />
    )
  }
  return <Dashboard token={token} onSignOut={signOut} />
}

function SignIn({ onSubmit }) {
  const [value, setValue] = useState('')
  return (
    <div className={`container page ${styles.signIn}`}>
      <h1 className="page-title">Inventory</h1>
      <p className={styles.muted}>Admin only. Enter the ADMIN_TOKEN configured on the API.</p>
      <form
        className={styles.signInForm}
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) onSubmit(value.trim())
        }}
      >
        <label className="field">
          <span>Admin token</span>
          <input className="input" type="password" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="current-password" />
        </label>
        <button className="btn btn-primary" type="submit">
          Open dashboard
        </button>
      </form>
    </div>
  )
}

function Dashboard({ token, onSignOut }) {
  const [days, setDays] = useState(30)
  const { data, error, isFetching, refetch } = useGetInventoryQuery({ token, days })

  if (error?.status === 401 || error?.status === 404) {
    return (
      <div className="container page">
        <ErrorMessage onRetry={onSignOut}>
          {error.status === 401 ? 'That admin token is wrong.' : 'The admin API is switched off: set ADMIN_TOKEN on the API.'}
        </ErrorMessage>
      </div>
    )
  }

  return (
    <div className={`container page ${styles.page}`}>
      <div className={styles.top}>
        <div>
          <p className="eyebrow">Admin</p>
          <h1 className="page-title">Inventory</h1>
        </div>
        <div className={styles.controls}>
          <label className={styles.period}>
            <span className="visually-hidden">Sales period</span>
            <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
          </label>
          <button className="btn btn-outline btn-sm" onClick={refetch} disabled={isFetching}>
            Refresh
          </button>
          <button className="btn btn-ghost btn-sm" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </div>

      {error && <ErrorMessage onRetry={refetch}>{errorMessage(error)}</ErrorMessage>}
      {!data && !error && <Skeleton height="8rem" />}

      {data && (
        <>
          <Overview o={data.overview} />
          <Analyst token={token} days={days} />
          <Table
            title="Needs attention"
            hint="Sold out with shoppers waiting first, then the fewest days of stock left."
            rows={data.risks}
            columns={[
              ['Product', (r) => <Link className="link" to={`/products/${r.slug}`}>{r.product}</Link>],
              ['Size', (r) => r.size],
              ['Colour', (r) => r.color],
              ['Stock', (r) => <span className={r.stock === 0 ? styles.bad : r.stock <= data.overview.low_stock_threshold ? styles.warn : ''}>{r.stock}</span>, 'num'],
              [`Sold (${days}d)`, (r) => r.sold_in_period, 'num'],
              ['Days left', (r) => (r.days_of_cover == null ? '–' : r.days_of_cover), 'num'],
              ['Waiting', (r) => r.waiting || '–', 'num'],
            ]}
          />
          <div className={styles.twoCol}>
            <Table
              title="Top sellers"
              rows={data.topSellers}
              columns={[
                ['Product', (r) => <Link className="link" to={`/products/${r.slug}`}>{r.product}</Link>],
                [`Sold (${days}d)`, (r) => r.sold_in_period, 'num'],
                ['Lifetime', (r) => r.lifetime_sold, 'num'],
                ['Stock', (r) => r.stock, 'num'],
              ]}
            />
            <Table
              title="Slow movers"
              hint="In stock, selling least. Value is at current price."
              rows={data.slowMovers}
              columns={[
                ['Product', (r) => <Link className="link" to={`/products/${r.slug}`}>{r.product}</Link>],
                ['Stock', (r) => r.stock, 'num'],
                ['Value', (r) => rupees(r.stock_value_cents), 'num'],
                ['Lifetime', (r) => r.lifetime_sold, 'num'],
              ]}
            />
          </div>
          <Table
            title="By category"
            rows={data.categories}
            columns={[
              ['Category', (r) => r.category],
              ['Products', (r) => r.products, 'num'],
              ['Units', (r) => r.stock, 'num'],
              ['Value', (r) => rupees(r.stock_value_cents), 'num'],
              ['Sold out', (r) => r.sold_out_variants, 'num'],
              [`Sold (${days}d)`, (r) => r.sold_in_period, 'num'],
            ]}
          />
        </>
      )}
    </div>
  )
}

function Overview({ o }) {
  const tiles = [
    ['Units in stock', o.units_in_stock.toLocaleString('en-IN')],
    ['Stock value', rupees(o.stock_value_cents)],
    ['Sold-out variants', o.sold_out_variants, o.sold_out_variants ? 'bad' : ''],
    [`Low stock (≤${o.low_stock_threshold})`, o.low_stock_variants, o.low_stock_variants ? 'warn' : ''],
    [`Orders (${o.period_days}d)`, o.orders_in_period],
    [`Revenue (${o.period_days}d)`, rupees(o.revenue_in_period_cents)],
    ['Waiting for restock', o.shoppers_waiting_for_restock],
  ]
  return (
    <dl className={styles.tiles}>
      {tiles.map(([label, value, tone]) => (
        <div key={label} className={styles.tile}>
          <dt>{label}</dt>
          <dd className={tone ? styles[tone] : undefined}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

// The analyst chat keeps its own transcript (separate from the shop assistant),
// in sessionStorage like the admin token: kept across refreshes, gone with the tab.
const ANALYST_KEY = 'lth:analyst:v1'
const ANALYST_SUGGESTIONS = [
  'Write this period’s inventory report',
  'Hoodie availability?',
  'What should I reorder first?',
  'Which items should I mark down?',
]
const loadAnalystChat = () => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(ANALYST_KEY))
    return Array.isArray(saved) ? saved : []
  } catch {
    return []
  }
}

function Analyst({ token, days }) {
  const [transcript, setTranscript] = useState(loadAnalystChat)
  const [draft, setDraft] = useState('')
  const [ask, { error, isLoading, reset }] = useAskAnalystMutation()
  const listRef = useRef(null)
  const notConfigured = error?.status === 503 && /GROQ_API_KEY/.test(errorMessage(error))

  useEffect(() => {
    try {
      sessionStorage.setItem(ANALYST_KEY, JSON.stringify(transcript))
    } catch {
      // storage blocked: the chat still works for this visit
    }
  }, [transcript])

  // Keep the newest message in view, inside the panel (not the whole page).
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [transcript, isLoading])

  async function send(text) {
    const content = text.trim().slice(0, 1500)
    if (!content || isLoading) return
    reset()
    const next = [...transcript, { role: 'user', content }]
    setTranscript(next)
    setDraft('')
    try {
      const data = await ask({ token, messages: recentForApi(next), days }).unwrap()
      setTranscript((t) => [...t, { role: 'assistant', content: data.reply, days: data.days, usage: data.usage }])
    } catch {
      // Drop the unanswered question (the API needs user/assistant pairs) and
      // put it back in the box so one click retries it.
      setTranscript((t) => t.slice(0, -1))
      setDraft(content)
    }
  }

  return (
    <section className={styles.analyst} aria-labelledby="analyst-title">
      <div className={styles.analystHead}>
        <div>
          <h2 id="analyst-title" className={styles.sectionTitle}>
            AI inventory analyst
          </h2>
          <p className={styles.muted}>
            Chat about stock and sales for the period selected above: ask for the report, then follow up. It recommends; you
            decide. Product links are checked against the catalogue.
          </p>
        </div>
        {transcript.length > 0 && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTranscript([])} disabled={isLoading}>
            Clear chat
          </button>
        )}
      </div>

      <div className={styles.chat} ref={listRef} aria-live="polite">
        {transcript.length === 0 && !isLoading && (
          <div className={styles.suggestions}>
            {ANALYST_SUGGESTIONS.map((s) => (
              <button key={s} type="button" className={styles.chip} onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {transcript.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className={styles.userMsg}>
              {m.content}
            </div>
          ) : (
            <div key={i} className={styles.botMsg}>
              <Markdown text={m.content} />
              {m.usage && (
                <p className={styles.meta}>
                  Last {m.days} days · {m.usage.inputTokens.toLocaleString('en-IN')} tokens in,{' '}
                  {m.usage.outputTokens.toLocaleString('en-IN')} out
                </p>
              )}
            </div>
          )
        )}
        {isLoading && (
          <div className={styles.botMsg}>
            <p className={styles.muted}>Reading stock and sales… usually 3–20 seconds.</p>
          </div>
        )}
        {error && (
          <p className="field-error" role="alert">
            {notConfigured ? 'AI is not configured on the API (GROQ_API_KEY is not set).' : errorMessage(error)}
          </p>
        )}
      </div>

      <form
        className={styles.askForm}
        onSubmit={(e) => {
          e.preventDefault()
          send(draft)
        }}
      >
        <label htmlFor="analyst-input" className="visually-hidden">
          Ask the analyst
        </label>
        <input
          id="analyst-input"
          className="input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={transcript.length ? 'Ask a follow-up…' : 'Ask about stock, e.g. “What should I reorder before Diwali?”'}
          maxLength={1500}
          autoComplete="off"
        />
        <button className="btn btn-accent" type="submit" disabled={isLoading || !draft.trim()}>
          {isLoading ? 'Thinking…' : 'Send'}
        </button>
      </form>
    </section>
  )
}

function Table({ title, hint, rows, columns }) {
  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      {hint && <p className={styles.muted}>{hint}</p>}
      {rows.length === 0 ? (
        <p className={styles.muted}>Nothing here.</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                {columns.map(([label, , align]) => (
                  <th key={label} className={align === 'num' ? styles.num : undefined} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={row.sku ?? row.slug ?? row.category ?? i}>
                  {columns.map(([label, render, align]) => (
                    <td key={label} className={align === 'num' ? styles.num : undefined}>
                      {render(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
