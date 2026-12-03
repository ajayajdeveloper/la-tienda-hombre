import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { errorMessage, useAskAssistantMutation, useGetAssistantStatusQuery } from '../../store/apiSlice.js'
import { useEscapeKey } from '../../lib/hooks.js'
import Icon from '../ui/Icon.jsx'
import Markdown from './Markdown.jsx'
import { recentForApi } from '../../lib/assistant.js'
import styles from './AssistantWidget.module.css'

// The transcript lives in sessionStorage: it survives page navigation and a
// refresh, and is forgotten when the tab closes. Nothing is stored on the server.
const STORAGE_KEY = 'lth:assistant:v1'
const SUGGESTIONS = ['Linen shirts under ₹2,000', 'What are today’s offers?', 'Delivery time to 560038?', 'What goes with olive chinos?']
const GREETING = 'Hi! I can find products, check sizes and stock, delivery dates and offers. What are you looking for?'

function loadTranscript() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY))
    return Array.isArray(saved) ? saved : []
  } catch {
    return []
  }
}

export default function AssistantWidget() {
  const { data: status } = useGetAssistantStatusQuery()
  const location = useLocation()
  const [open, setOpen] = useState(false)
  const [transcript, setTranscript] = useState(loadTranscript)
  const [draft, setDraft] = useState('')
  const [ask, { isLoading, error, reset }] = useAskAssistantMutation()
  const listRef = useRef(null)
  const inputRef = useRef(null)

  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(transcript))
    } catch {
      // storage full or blocked: the chat still works, it just won't survive a refresh
    }
  }, [transcript])

  // Keep the newest message in view.
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [transcript, isLoading, open])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  const close = useCallback(() => setOpen(false), [])
  useEscapeKey(open, close)

  async function send(text) {
    const content = text.trim().slice(0, 1500)
    if (!content || isLoading) return
    reset()
    const next = [...transcript, { role: 'user', content }]
    setTranscript(next)
    setDraft('')
    try {
      const { reply } = await ask(recentForApi(next)).unwrap()
      setTranscript((t) => [...t, { role: 'assistant', content: reply }])
    } catch {
      // Keep the unanswered question out of the history (the API needs
      // user/assistant pairs); the error is shown below with a retry.
      setTranscript((t) => t.slice(0, -1))
      setDraft(content)
    }
  }

  // Hidden when AI isn't configured, and on checkout and admin, where a chat
  // bubble would only distract.
  if (!status?.enabled || location.pathname.startsWith('/checkout') || location.pathname.startsWith('/admin')) return null

  const onProductPage = location.pathname.startsWith('/products/')

  return (
    <>
      {!open && (
        <button
          type="button"
          className={styles.launcher}
          data-raised={onProductPage || undefined}
          onClick={() => setOpen(true)}
          aria-label="Ask the shopping assistant"
        >
          <Icon name="chat" size={20} />
          <span>Ask us</span>
        </button>
      )}

      {open && (
        <section className={styles.panel} role="dialog" aria-label="Shopping assistant">
          <header className={styles.header}>
            <div>
              <p className={styles.title}>Shopping assistant</p>
              <p className={styles.subtitle}>AI answers from our live catalogue. It can make mistakes.</p>
            </div>
            <div className={styles.headerActions}>
              {transcript.length > 0 && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTranscript([])}>
                  Clear
                </button>
              )}
              <button type="button" className={styles.iconButton} onClick={close} aria-label="Close assistant">
                <Icon name="close" />
              </button>
            </div>
          </header>

          <div className={styles.messages} ref={listRef} aria-live="polite">
            <div className={styles.bot}>
              <p>{GREETING}</p>
            </div>
            {transcript.map((m, i) =>
              m.role === 'user' ? (
                <div key={i} className={styles.user}>
                  {m.content}
                </div>
              ) : (
                <div key={i} className={styles.bot}>
                  {/* Following a product link closes the panel so the page is visible. */}
                  <Markdown text={m.content} onNavigate={close} />
                </div>
              )
            )}
            {isLoading && (
              <div className={styles.bot} aria-label="Assistant is typing">
                <span className={styles.typing}>
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            )}
            {error && (
              <p className={styles.error} role="alert">
                {errorMessage(error, 'The assistant could not answer.')}
              </p>
            )}
            {transcript.length === 0 && !isLoading && (
              <div className={styles.suggestions}>
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className={styles.chip} onClick={() => send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form
            className={styles.composer}
            onSubmit={(e) => {
              e.preventDefault()
              send(draft)
            }}
          >
            <label htmlFor="assistant-input" className="visually-hidden">
              Your question
            </label>
            <input
              id="assistant-input"
              ref={inputRef}
              className="input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Ask about products, sizes, delivery…"
              maxLength={1500}
              autoComplete="off"
            />
            <button type="submit" className={styles.send} disabled={!draft.trim() || isLoading} aria-label="Send">
              <Icon name="send" size={18} />
            </button>
          </form>
        </section>
      )}
    </>
  )
}
