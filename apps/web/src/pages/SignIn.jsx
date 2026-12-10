import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { errorMessage, useGetMeQuery, useRequestCodeMutation, useVerifyCodeMutation } from '../store/apiSlice.js'
import { useDocumentTitle } from '../lib/hooks.js'
import { safeNext } from '../lib/safeNext.js'
import { Skeleton } from '../components/ui/Feedback.jsx'
import styles from './Account.module.css'


// The API answers 400 "validation failed" with per-field details; show the first.
const firstProblem = (error) => error?.data?.details?.[0]?.message ?? errorMessage(error)

export default function SignIn() {
  useDocumentTitle('Sign in')
  const [params] = useSearchParams()
  const next = safeNext(params.get('next'))
  const { data: me, isLoading } = useGetMeQuery()

  const [step, setStep] = useState('email')
  const [email, setEmail] = useState('')
  const [consent, setConsent] = useState(false)
  const [code, setCode] = useState('')
  const [sentNote, setSentNote] = useState('')
  const [requestCode, request] = useRequestCodeMutation()
  const [verifyCode, verify] = useVerifyCodeMutation()
  const navigate = useNavigate()
  const codeRef = useRef(null)

  useEffect(() => {
    if (step === 'code') codeRef.current?.focus()
  }, [step])

  if (isLoading) {
    return (
      <div className={`container page ${styles.narrow}`}>
        <Skeleton height="12rem" />
      </div>
    )
  }
  if (me?.user) return <Navigate to={next} replace />

  async function sendCode(e) {
    e?.preventDefault()
    try {
      await requestCode(email.trim()).unwrap()
      setStep('code')
      setCode('')
      setSentNote(`We sent a 6-digit code to ${email.trim()}. It works for 10 minutes.`)
    } catch {
      // shown from request.error below
    }
  }

  async function submitCode(e) {
    e.preventDefault()
    try {
      await verifyCode({ email: email.trim(), code: code.trim(), consent }).unwrap()
      navigate(next, { replace: true })
    } catch {
      setCode('')
    }
  }

  return (
    <div className={`container page ${styles.narrow}`}>
      <p className="eyebrow">Your account</p>
      <h1 className="page-title">Sign in</h1>
      <p className={styles.muted}>
        No password to remember. We email you a one-time code; new here? The same code creates your account.
      </p>

      {me && !me.signInEnabled ? (
        <p className={styles.notice} role="status">
          Sign-in is switched off right now. You can still shop and check out as a guest.
        </p>
      ) : step === 'email' ? (
        <form className={styles.form} onSubmit={sendCode}>
          <label className="field">
            <span>Email</span>
            <input
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
              maxLength={120}
            />
          </label>
          <label className={styles.consent}>
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required />
            <span>
              I agree to the <Link to="/privacy" className="link" target="_blank">privacy notice</Link>: my email is
              used only to sign me in and to show my orders, and I can download or delete my data at any time.
            </span>
          </label>
          {request.error && (
            <p className="field-error" role="alert">
              {firstProblem(request.error)}
            </p>
          )}
          <button className="btn btn-primary" type="submit" disabled={request.isLoading || !consent}>
            {request.isLoading ? 'Sending…' : 'Email me a code'}
          </button>
        </form>
      ) : (
        <form className={styles.form} onSubmit={submitCode}>
          <p className={styles.notice} role="status">
            {sentNote} Check spam if it isn’t there in a minute.
          </p>
          <label className="field">
            <span>6-digit code</span>
            <input
              ref={codeRef}
              className={`input ${styles.codeInput}`}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              required
            />
          </label>
          {verify.error && (
            <p className="field-error" role="alert">
              {firstProblem(verify.error)}
            </p>
          )}
          <button className="btn btn-primary" type="submit" disabled={verify.isLoading || code.length !== 6}>
            {verify.isLoading ? 'Checking…' : 'Sign in'}
          </button>
          <div className={styles.row}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStep('email')}>
              Use a different email
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={sendCode} disabled={request.isLoading}>
              Send a new code
            </button>
          </div>
        </form>
      )}

      <p className={styles.small}>
        Prefer not to have an account? That’s fine: guest checkout works exactly the same.
      </p>
    </div>
  )
}
