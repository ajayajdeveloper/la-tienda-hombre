// Opens Razorpay's pay window (UPI, cards, netbanking, wallets).
//
// Card numbers and UPI PINs are typed into Razorpay's own window, never into
// our page, so they never pass through our code or our server.
//
// The script is loaded only when someone actually pays, not on every page.
const SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js'
let loading = null

export function loadRazorpay() {
  if (typeof window !== 'undefined' && window.Razorpay) return Promise.resolve(window.Razorpay)
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT
    script.async = true
    script.onload = () => resolve(window.Razorpay)
    script.onerror = () => {
      loading = null // allow a retry
      reject(new Error('The payment window could not load. Check your connection and try again.'))
    }
    document.body.appendChild(script)
  })
  return loading
}

/**
 * Resolves with { outcome: 'paid', response } when Razorpay reports success
 * (the response still has to be verified by our server), or
 * { outcome: 'closed' } when the shopper closes the window.
 * Failed attempts stay inside the window, which lets the shopper retry.
 */
export async function openRazorpay(checkout, { description }) {
  const Razorpay = await loadRazorpay()
  return new Promise((resolve) => {
    const rzp = new Razorpay({
      key: checkout.keyId,
      order_id: checkout.providerOrderId,
      amount: checkout.amountCents,
      currency: checkout.currency,
      name: 'La Tienda Hombre',
      description,
      prefill: checkout.prefill,
      timeout: checkout.timeoutSeconds, // closes itself when our stock hold runs out
      theme: { color: '#3f5233' },
      handler: (response) => resolve({ outcome: 'paid', response }),
      modal: { ondismiss: () => resolve({ outcome: 'closed' }), confirm_close: true },
    })
    rzp.open()
  })
}
