import { useState } from 'react'
import { useDispatch } from 'react-redux'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import {
  API_BASE,
  errorMessage,
  useDeleteAccountMutation,
  useGetMeQuery,
  useGetMyOrdersQuery,
  useLogoutMutation,
  useUpdateProfileMutation,
} from '../store/apiSlice.js'
import { replaceWishlist } from '../store/wishlistSlice.js'
import { showToast } from '../store/uiSlice.js'
import { useDocumentTitle } from '../lib/hooks.js'
import { formatLongDate, formatPrice, pluralize } from '../lib/format.js'
import { ErrorMessage, Skeleton } from '../components/ui/Feedback.jsx'
import styles from './Account.module.css'

const STATUS_LABEL = { pending_payment: 'awaiting payment', expired: 'expired, not paid' }

/** Signing out or deleting: also forget this device's copy of the account's wishlist. */
function useForgetDevice() {
  const dispatch = useDispatch()
  return () => dispatch(replaceWishlist([]))
}

export default function Account() {
  useDocumentTitle('Your account')
  const { data: me, isLoading, error } = useGetMeQuery()

  if (isLoading) {
    return (
      <div className={`container page ${styles.page}`}>
        <Skeleton width="40%" height="2.5rem" />
        <Skeleton height="10rem" />
      </div>
    )
  }
  if (error) return <div className="container page"><ErrorMessage>{errorMessage(error)}</ErrorMessage></div>
  if (!me?.user) return <Navigate to="/sign-in?next=/account" replace />

  return (
    <div className={`container page ${styles.page}`}>
      <header className={styles.head}>
        <div>
          <p className="eyebrow">Your account</p>
          <h1 className="page-title">{me.user.name ? `Hi, ${me.user.name.split(' ')[0]}` : 'Your account'}</h1>
          <p className={styles.muted}>Signed in as {me.user.email}</p>
        </div>
        <SignOutButton />
      </header>

      <div className={styles.grid}>
        <Orders />
        <div className={styles.side}>
          <Profile user={me.user} />
          <YourData user={me.user} />
        </div>
      </div>
    </div>
  )
}

function SignOutButton() {
  const [logout, { isLoading }] = useLogoutMutation()
  const forget = useForgetDevice()
  const navigate = useNavigate()
  return (
    <button
      className="btn btn-outline btn-sm"
      disabled={isLoading}
      onClick={async () => {
        await logout()
        forget()
        navigate('/')
      }}
    >
      Sign out
    </button>
  )
}

function Orders() {
  const { data: orders, isLoading, error, refetch } = useGetMyOrdersQuery()
  return (
    <section className={styles.card} aria-labelledby="orders-title">
      <h2 id="orders-title" className={styles.cardTitle}>Your orders</h2>
      {isLoading && <Skeleton height="6rem" />}
      {error && <ErrorMessage onRetry={refetch}>{errorMessage(error)}</ErrorMessage>}
      {orders?.length === 0 && (
        <p className={styles.muted}>
          No orders yet. Orders you place while signed in, and earlier guest orders with this email, show up here.{' '}
          <Link to="/shop" className="link">Start shopping</Link>
        </p>
      )}
      {orders?.length > 0 && (
        <ul className={styles.orders}>
          {orders.map((o) => (
            <li key={o.public_id}>
              <Link to={`/orders/${o.public_id}`} className={styles.order}>
                <span className={styles.orderMain}>
                  <strong>{o.first_item ?? 'Order'}</strong>
                  {o.items > 1 && <span className={styles.muted}> and {pluralize(o.items - 1, 'more item')}</span>}
                  <span className={styles.orderMeta}>{formatLongDate(o.created_at)} · {STATUS_LABEL[o.status] ?? o.status}</span>
                </span>
                <span className={styles.orderTotal}>{formatPrice(o.total_cents)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Profile({ user }) {
  const [name, setName] = useState(user.name)
  const [phone, setPhone] = useState(user.phone)
  const [save, { isLoading, error }] = useUpdateProfileMutation()
  const dispatch = useDispatch()
  const changed = name !== user.name || phone !== user.phone

  return (
    <section className={styles.card} aria-labelledby="details-title">
      <h2 id="details-title" className={styles.cardTitle}>Your details</h2>
      <p className={styles.muted}>Optional. Used only to fill in checkout for you. We don’t save addresses.</p>
      <form
        className={styles.form}
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            await save({ name: name.trim(), phone: phone.trim() }).unwrap()
            dispatch(showToast('Details saved'))
          } catch {
            // shown below
          }
        }}
      >
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" />
        </label>
        <label className="field">
          <span>Mobile number</span>
          <input
            className="input"
            value={phone}
            onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
            inputMode="numeric"
            autoComplete="tel-national"
            placeholder="10 digits"
          />
        </label>
        {error && <p className="field-error" role="alert">{error.data?.details?.[0]?.message ?? errorMessage(error)}</p>}
        <button className="btn btn-primary btn-sm" type="submit" disabled={!changed || isLoading}>
          {isLoading ? 'Saving…' : 'Save details'}
        </button>
      </form>
    </section>
  )
}

function YourData({ user }) {
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const [remove, { isLoading, error }] = useDeleteAccountMutation()
  const forget = useForgetDevice()
  const dispatch = useDispatch()
  const navigate = useNavigate()

  return (
    <section className={styles.card} aria-labelledby="data-title">
      <h2 id="data-title" className={styles.cardTitle}>Your data</h2>
      <p className={styles.muted}>
        You can see everything we hold about you, or delete it. <Link to="/privacy" className="link">Privacy notice</Link>
      </p>
      {/* A plain link: the browser sends the session cookie and saves the JSON file. */}
      <a className="btn btn-outline btn-sm" href={`${API_BASE}/account/export`} download>
        Download my data
      </a>

      {!confirming ? (
        <button className={`btn btn-ghost btn-sm ${styles.danger}`} onClick={() => setConfirming(true)}>
          Delete my account
        </button>
      ) : (
        <form
          className={styles.deleteBox}
          onSubmit={async (e) => {
            e.preventDefault()
            try {
              await remove(typed).unwrap()
              forget()
              dispatch(showToast('Your account was deleted'))
              navigate('/')
            } catch {
              // shown below
            }
          }}
        >
          <p>
            This signs you out and deletes your account, wishlist and back-in-stock requests. Your name, email, phone and
            address are erased from past orders; only an anonymous record of what was bought is kept. This can’t be undone.
          </p>
          <label className="field">
            <span>Type {user.email} to confirm</span>
            <input id="delete-confirm" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </label>
          {error && <p className="field-error" role="alert">{errorMessage(error)}</p>}
          <div className={styles.row}>
            <button className={`btn btn-primary btn-sm ${styles.dangerFill}`} type="submit" disabled={isLoading || typed.trim().toLowerCase() !== user.email}>
              {isLoading ? 'Deleting…' : 'Delete for good'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirming(false)}>
              Keep my account
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
