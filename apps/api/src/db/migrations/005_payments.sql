-- Online payments (Razorpay). docs/DECISIONS.md section J.
--
-- An online order starts as 'pending_payment' with the stock already held
-- for it. It becomes 'confirmed' only when the server has checked Razorpay's
-- signature; if nobody pays within 15 minutes it becomes 'expired' and the
-- held stock, coupon use and sold count are given back.

ALTER TABLE orders DROP CONSTRAINT orders_status_valid;
ALTER TABLE orders ADD CONSTRAINT orders_status_valid
  CHECK (status IN ('pending_payment', 'expired', 'pending', 'confirmed', 'shipped', 'delivered', 'cancelled'));

ALTER TABLE orders DROP CONSTRAINT orders_payment_valid;
ALTER TABLE orders ADD CONSTRAINT orders_payment_valid CHECK (payment_method IN ('cod', 'online'));

-- When an unpaid online order gives its stock back. NULL for COD orders.
ALTER TABLE orders ADD COLUMN payment_expires_at TIMESTAMPTZ;
CREATE INDEX orders_awaiting_payment ON orders (payment_expires_at) WHERE status = 'pending_payment';

-- One row per Razorpay order we created. We store only Razorpay's ids, the
-- amount and the method name ("upi", "card"): never card numbers, UPI ids or
-- bank details. Those stay with Razorpay, which is what keeps this shop out of
-- card-security (PCI DSS) scope.
CREATE TABLE payments (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  provider TEXT NOT NULL DEFAULT 'razorpay',
  provider_order_id TEXT NOT NULL UNIQUE,
  -- UNIQUE: the same Razorpay payment can never confirm two orders, and a
  -- replayed webhook can't be counted twice.
  provider_payment_id TEXT UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'refunded')),
  method TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  refunded_at TIMESTAMPTZ
);
CREATE INDEX payments_order ON payments (order_id);
