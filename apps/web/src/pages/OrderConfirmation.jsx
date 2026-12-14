import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { errorMessage, useGetOrderQuery, useStartPaymentMutation, useVerifyPaymentMutation } from '../store/apiSlice.js'
import { openRazorpay } from '../lib/razorpay.js'
import { formatDeliveryDate, formatLongDate, formatPrice } from '../lib/format.js'
import { useDocumentTitle } from '../lib/hooks.js'
import OrderSummary from '../components/checkout/OrderSummary.jsx'
import Icon from '../components/ui/Icon.jsx'
import { EmptyState, ErrorMessage, Skeleton } from '../components/ui/Feedback.jsx'
import styles from './OrderConfirmation.module.css'

/**
 * v1 read the order from navigation state, so a refresh lost it. v2 loads it
 * from GET /api/orders/:publicId: refresh, bookmark, or open it from an email.
 */
export default function OrderConfirmation() {
  const { publicId } = useParams()
  const { state } = useLocation()
  const [polling, setPolling] = useState(0)
  // While waiting for payment, check every 10 s: the webhook may confirm the
  // order (or the hold may expire) without this page doing anything.
  const { data: order, error, isLoading, refetch } = useGetOrderQuery(publicId, { pollingInterval: polling })
  const awaiting = order?.status === 'pending_payment'
  useEffect(() => setPolling(awaiting ? 10_000 : 0), [awaiting])
  useDocumentTitle(awaiting ? 'Complete your payment' : order?.status === 'expired' ? 'Order expired' : 'Order confirmed')

  if (isLoading) {
    return (
      <div className={`container page ${styles.page}`}>
        <Skeleton height="10rem" />
      </div>
    )
  }
  if (error?.status === 404 || error?.status === 400) {
    return (
      <div className="container page">
        <EmptyState icon="search" title="Order not found" action={<Link to="/" className="btn btn-primary">Go to the homepage</Link>}>
          Check the link in your confirmation email.
        </EmptyState>
      </div>
    )
  }
  if (error) {
    return (
      <div className="container page">
        <ErrorMessage onRetry={refetch}>{errorMessage(error)}</ErrorMessage>
      </div>
    )
  }

  const totals = {
    subtotalCents: order.subtotal_cents,
    discountCents: order.discount_cents,
    shippingCents: order.shipping_cents,
    totalCents: order.total_cents,
    couponCode: order.coupon_code,
  }
  const reference = order.public_id.slice(0, 8).toUpperCase()

  return (
    <div className={`container page ${styles.page}`}>
      {order.status === 'pending_payment' ? (
        <PayPanel order={order} reference={reference} initialCheckout={state?.checkout} onPaid={refetch} />
      ) : order.status === 'expired' ? (
        <header className={styles.hero}>
          <h1 className={styles.title}>This order expired</h1>
          <p className={styles.sub}>
            Order <strong>#{reference}</strong> wasn’t paid within 15 minutes, so nothing was charged and the items went back on
            sale.
          </p>
          <Link to="/shop" className="btn btn-primary">Shop again</Link>
        </header>
      ) : (
        <header className={styles.hero}>
          <span className={styles.check}>
            <Icon name="check" size={28} strokeWidth={2.4} />
          </span>
          <h1 className={styles.title}>
            {state?.justPlaced || state?.justPaid ? 'Thank you! Your order is confirmed.' : 'Your order'}
          </h1>
          <p className={styles.sub}>
            Order <strong>#{reference}</strong> · placed {formatLongDate(order.created_at)}
          </p>
          <p className={styles.eta}>
            <Icon name="truck" size={18} /> Estimated delivery <strong>{formatDeliveryDate(order.estimated_delivery_date)}</strong>
          </p>
        </header>
      )}

      <div className={styles.layout}>
        <section className={styles.details}>
          <h2 className={styles.h2}>Items</h2>
          <ul className={styles.items}>
            {order.items.map((item) => (
              <li key={`${item.variant_id}`}>
                {item.image && <img src={item.image} alt="" />}
                <span className={styles.itemInfo}>
                  {item.slug ? <Link to={`/products/${item.slug}`}>{item.product_name}</Link> : item.product_name}
                  <span>
                    {item.color} / {item.size} · Qty {item.quantity}
                  </span>
                </span>
                <span className="tabular">{formatPrice(item.unit_price_cents * item.quantity)}</span>
              </li>
            ))}
          </ul>

          <div className={styles.columns}>
            <div>
              <h2 className={styles.h2}>Delivering to</h2>
              <p>{order.customer_name}</p>
              <p className={styles.muted}>{order.shipping_address} – {order.pincode}</p>
              <p className={styles.muted}>{order.customer_phone}</p>
            </div>
            <div>
              <h2 className={styles.h2}>Payment</h2>
              <PaymentStatus order={order} />
            </div>
          </div>
          <p className={styles.muted}>
            A real store would email this to {order.customer_email}. This demo doesn't send email, so bookmark this page to see your order again.
          </p>
        </section>

        <div className={styles.side}>
          <OrderSummary totals={totals} title="Payment summary" />
          <Link to="/shop" className="btn btn-primary btn-block">Continue shopping</Link>
        </div>
      </div>
    </div>
  )
}

const METHOD_LABEL = { upi: 'UPI', card: 'card', netbanking: 'netbanking', wallet: 'wallet', emi: 'EMI', paylater: 'pay later' }

function PaymentStatus({ order }) {
  if (order.payment_method === 'cod') {
    return (
      <>
        <p>Cash on delivery</p>
        <p className={styles.muted}>Pay {formatPrice(order.total_cents)} when it arrives.</p>
      </>
    )
  }
  const p = order.payment
  if (p?.status === 'paid') {
    return (
      <>
        <p>Paid online{p.method ? ` by ${METHOD_LABEL[p.method] ?? p.method}` : ''}</p>
        <p className={styles.muted}>{formatPrice(order.total_cents)} · {formatLongDate(p.paid_at)}</p>
      </>
    )
  }
  if (p?.status === 'refunded') {
    return (
      <>
        <p>Refunded</p>
        <p className={styles.muted}>The payment arrived after the order expired, so it was refunded in full.</p>
      </>
    )
  }
  return <p className={styles.muted}>{order.status === 'expired' ? 'Not paid. Nothing was charged.' : 'Waiting for payment.'}</p>
}

/**
 * The "complete your payment" state. Opens the pay window by itself right
 * after checkout (once), and offers "Pay now" if it was closed. Success is
 * shown only after OUR server has verified Razorpay's signature.
 */
function PayPanel({ order, reference, initialCheckout, onPaid }) {
  const [startPayment] = useStartPaymentMutation()
  const [verifyPayment] = useVerifyPaymentMutation()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const autoOpened = useRef(false)
  const navigate = useNavigate()
  const minutesLeft = useMinutesLeft(order.payment_expires_at)

  async function pay(checkout) {
    setBusy(true)
    setMessage(null)
    try {
      const details = checkout ?? (await startPayment(order.public_id).unwrap())
      const result = await openRazorpay(details, { description: `Order #${reference}` })
      if (result.outcome === 'closed') {
        setMessage('Payment window closed. Your items are held until the timer runs out.')
        return
      }
      setMessage('Confirming your payment…')
      const verified = await verifyPayment({ publicId: order.public_id, ...result.response }).unwrap()
      if (verified.status === 'refunded') setMessage('This order expired before the payment arrived, so it was refunded in full.')
      else navigate(`/orders/${order.public_id}`, { replace: true, state: { justPaid: true } })
      onPaid()
    } catch (err) {
      setMessage(err?.message ?? errorMessage(err, 'The payment could not be completed. Please try again.'))
      onPaid() // refresh: the order may have expired meanwhile
    } finally {
      setBusy(false)
    }
  }

  // Straight from checkout: open the pay window once. Then forget the
  // checkout details, so a refresh doesn't pop the window open again.
  useEffect(() => {
    if (!initialCheckout || autoOpened.current) return
    autoOpened.current = true
    navigate('.', { replace: true, state: { justPlaced: true } })
    pay(initialCheckout)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCheckout])

  return (
    <header className={styles.hero}>
      <h1 className={styles.title}>Complete your payment</h1>
      <p className={styles.sub}>
        Order <strong>#{reference}</strong> · {formatPrice(order.total_cents)}
      </p>
      <p className={styles.eta}>
        We’re holding your items for {minutesLeft} more {minutesLeft === 1 ? 'minute' : 'minutes'}. Nothing is charged until you pay.
      </p>
      <button className="btn btn-primary" onClick={() => pay()} disabled={busy}>
        {busy ? 'Opening payment…' : `Pay ${formatPrice(order.total_cents)} now`}
      </button>
      {message && <p className={styles.muted} role="status">{message}</p>}
    </header>
  )
}

function useMinutesLeft(expiresAt) {
  const calc = () => Math.max(0, Math.ceil((new Date(expiresAt) - Date.now()) / 60_000))
  const [left, setLeft] = useState(calc)
  useEffect(() => {
    const timer = setInterval(() => setLeft(calc()), 15_000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expiresAt])
  return left
}

