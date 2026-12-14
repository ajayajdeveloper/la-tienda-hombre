import { Link } from 'react-router-dom'
import { useDocumentTitle } from '../lib/hooks.js'
import styles from './Account.module.css'

// Plain-language notice, written to match what the code actually does
// (docs/DECISIONS.md section I). If the code changes what is collected, this
// page must change in the same commit.
const UPDATED = '14 December 2026'

export default function Privacy() {
  useDocumentTitle('Privacy notice')
  return (
    <div className={`container page ${styles.prose}`}>
      <p className="eyebrow">Last updated {UPDATED}</p>
      <h1 className="page-title">Privacy notice</h1>
      <p>
        La Tienda Hombre is a learning project, not a real store: nothing is shipped and no payment is taken. We still
        treat your data as a real shop must under India’s Digital Personal Data Protection Act, 2023. In short: we collect
        the least we can, use it only to serve you, and you can see or delete it at any time.
      </p>

      <h2>What we collect, and why</h2>
      <table className={styles.table}>
        <thead>
          <tr><th>Data</th><th>Why</th><th>Kept for</th></tr>
        </thead>
        <tbody>
          <tr><td>Email (account)</td><td>To sign you in with a one-time code and show your orders</td><td>Until you delete your account</td></tr>
          <tr><td>Name and mobile (account, optional)</td><td>To fill in checkout for you</td><td>Until you remove them or delete your account</td></tr>
          <tr><td>Name, email, mobile, address (each order)</td><td>To deliver that order and contact you about it</td><td>With the order; erased if you delete your account</td></tr>
          <tr><td>Email (back-in-stock request)</td><td>To tell you when a size returns</td><td>Until you delete your account</td></tr>
          <tr><td>Online payments</td><td>Razorpay processes them. We keep only Razorpay’s payment reference, the amount and the method (e.g. “UPI”)</td><td>With the order</td></tr>
          <tr><td>Wishlist</td><td>To show it on all your devices</td><td>Until you delete your account</td></tr>
          <tr><td>Sign-in codes</td><td>To check it’s you (stored scrambled, never readable)</td><td>About a day</td></tr>
        </tbody>
      </table>
      <p>
        We don’t store passwords (there are none) or your address on your account. Card numbers, UPI IDs and bank details are entered in Razorpay’s own window and never reach us. We
        don’t use advertising or analytics trackers, and we never sell or share your data.
      </p>

      <h2>Cookies and storage</h2>
      <p>
        One cookie, <code>lth_session</code>, keeps you signed in for up to 30 days. It can’t be read by page scripts and is
        never sent to other sites. Your cart, wishlist and recently viewed items are saved in your own browser.
      </p>

      <h2>The shopping assistant</h2>
      <p>
        The “Ask us” chat sends your messages to our AI provider (Groq) to write an answer. It can only see the public
        catalogue, never your account or orders, and we don’t store the conversation. Please don’t type personal details into it.
      </p>

      <h2>Your rights</h2>
      <ul>
        <li><strong>See your data:</strong> “Download my data” on <Link to="/account" className="link">your account</Link> gives you everything linked to it.</li>
        <li><strong>Correct it:</strong> edit your name and mobile on your account.</li>
        <li><strong>Delete it:</strong> “Delete my account” erases your account, wishlist and requests, and removes your personal details from past orders. An anonymous record of what was bought is kept for stock and accounts.</li>
        <li><strong>Withdraw consent:</strong> deleting your account withdraws it. You can always check out as a guest.</li>
      </ul>

      <h2>Contact</h2>
      <p>
        This demo store has no support inbox yet. A real store must name a contact for data questions and complaints here
        (an email, and a grievance officer), answer within the time the law sets, and tell you that you can approach the
        Data Protection Board of India if it doesn’t resolve your complaint.
      </p>
    </div>
  )
}
